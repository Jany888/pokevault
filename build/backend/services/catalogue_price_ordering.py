"""Order the entire matching catalogue by displayed variant price, before paging.

Only lightweight price/identity projections are scanned. Artwork and card details
are loaded for the returned page only. The disposable in-process snapshot is
invalidated by SQLite file/WAL changes and expires after 30 seconds.
"""
from collections import OrderedDict, defaultdict
from decimal import Decimal
import json
from pathlib import Path
from threading import RLock
from time import monotonic
from types import SimpleNamespace
from sqlalchemy import String, case, func, literal, or_, true

from models import Card, CardVariant, Set, Setting
from services.catalogue_prices import PricingContext, collector_variant_source, _number, manual_price_key, manual_variant_identity
from services.checklists import confirmed_variant_definitions
from services.catalogue_membership import collection_variant_matches

_cache = OrderedDict()
_lock = RLock()
_fields = ['id', 'tcg_card_id', 'name', 'lang', 'set_id', 'artist', 'hp', 'regulation_mark', 'is_custom',
           'data_source_lang', 'price_source_lang', 'variants_detailed', 'variants_flags', 'official_variants_locked',
           'variants_normal', 'variants_holo', 'variants_reverse', 'variants_first_edition']
_fields += [column.name for column in Card.__table__.columns if column.name.startswith('price_') and column.name != 'price_source_lang']


def _stamp(db):
    path = db.get_bind().url.database
    if not path or path == ':memory:':
        return None
    path = Path(path).resolve()
    files = []
    for candidate in (path, Path(str(path) + '-wal')):
        try:
            info = candidate.stat()
            files.append((info.st_size, info.st_mtime_ns))
        except FileNotFoundError:
            files.append(None)
    return str(path), tuple(files)


def _load(db, condition):
    sets = {(source or key, lang): SimpleNamespace(name=name) for key, source, lang, name in db.query(Set.id, Set.tcg_set_id, Set.lang, Set.name)}
    cards = {}
    for row in db.query(*(getattr(Card, key) for key in _fields)).filter(condition):
        card = SimpleNamespace(**dict(zip(_fields, row)), checklist_variants=[])
        card.set_ref = sets.get((card.set_id, card.lang))
        cards[card.id] = card
    for row in db.query(CardVariant.id, CardVariant.card_id, CardVariant.name, CardVariant.normalized_name,
                        CardVariant.is_custom, CardVariant.price_override, CardVariant.source_variant_id,
                        CardVariant.source_details, CardVariant.source_pricing).join(Card).filter(condition):
        card = cards.get(row.card_id)
        if card:
            card.checklist_variants.append(SimpleNamespace(**row._asdict(), card=card))
    source, names = defaultdict(list), defaultdict(list)
    for card in cards.values():
        if card.lang == 'en' and not card.is_custom and card.data_source_lang is None:
            if card.tcg_card_id:
                source[card.tcg_card_id].append(card)
            if card.name and card.artist and card.hp:
                names[(card.name.lower(), card.artist.lower(), str(card.hp))].append(card)
    return {'cards': cards, 'source': source, 'names': names, 'native': {}, 'pc': None}


def _usd_price(document):
    from sqlalchemy import Float
    values = []
    for field in ('marketPrice', 'midPrice', 'lowPrice'):
        path = '$.tcgplayer.' + field
        amount = func.json_extract(document, path).cast(Float)
        values.append(case((func.json_type(document, path).in_(['integer', 'real', 'text']) & (amount > 0) & (amount < 1.7976931348623157e308), amount)))
    return case((func.json_extract(document, '$.tcgplayer.unit') == 'USD', func.coalesce(*values)))


def _collector_load(db, condition):
    """Let SQLite project small price scalars instead of decoding 250k JSON blobs."""
    sets = {(source or key, lang): SimpleNamespace(name=name) for key, source, lang, name in db.query(Set.id, Set.tcg_set_id, Set.lang, Set.name)}
    collector = func.json_extract(Card.variants_detailed, '$[0].variantId').like('tcgc:%')
    detailed = case((collector, literal('collector')), else_=Card.variants_detailed.cast(String))
    columns = [detailed if key == 'variants_detailed' else getattr(Card, key) for key in _fields]
    cards = {}
    for row in db.query(*columns).filter(condition):
        values = dict(zip(_fields, row))
        compact = values['variants_detailed'] == 'collector'
        values['variants_detailed'] = [True] if compact else json.loads(values['variants_detailed'] or 'null')
        card = SimpleNamespace(**values, checklist_variants=[])
        card.set_ref = sets.get((card.set_id, card.lang))
        if compact:
            card._price_definitions = []
        cards[card.id] = card
    definitions = func.json_each(Card.variants_detailed).table_valued('key', 'value').alias('definition')
    document = definitions.c.value
    pricing = func.json_extract(document, '$.pricing')
    rows = db.query(Card.id, func.json_extract(document, '$.variantId'), func.json_extract(document, '$.label'),
                    func.json_extract(document, '$.type'), (func.json_type(document, '$.pricing') == 'object') & (func.length(pricing) > 2), _usd_price(pricing)).join(definitions, true()).filter(collector, condition)
    unusual = set()
    for card_id, source_id, name, kind, has_pricing, value in rows:
        card = cards[card_id]
        if not isinstance(kind, str) or not kind.strip():
            continue
        if not isinstance(source_id, str) or not source_id.startswith('tcgc:') or not isinstance(name, str) or not name:
            unusual.add(card_id)
            continue
        card._price_definitions.append({'key': source_id, 'name': name, 'source_variant_id': source_id,
            'definition': {'type': kind}, 'pricing': {'tcgplayer': {'unit': 'USD', 'marketPrice': value}} if has_pricing else None})
    if unusual:
        for card_id, raw in db.query(Card.id, Card.variants_detailed).filter(Card.id.in_(unusual)):
            cards[card_id].variants_detailed = raw
            cards[card_id]._price_definitions = confirmed_variant_definitions(cards[card_id])
    rows = db.query(CardVariant.id, CardVariant.card_id, CardVariant.name, CardVariant.normalized_name,
        CardVariant.is_custom, CardVariant.price_override, CardVariant.source_variant_id,
        (func.json_type(CardVariant.source_pricing) == 'object') & (func.length(CardVariant.source_pricing.cast(String)) > 2), _usd_price(CardVariant.source_pricing)).join(Card).filter(condition)
    for key, card_id, name, normalized, custom, override, source_id, has_pricing, value in rows:
        card = cards.get(card_id)
        if card:
            card.checklist_variants.append(SimpleNamespace(id=key, card_id=card_id, card=card, name=name, normalized_name=normalized,
                is_custom=custom, price_override=override, source_variant_id=source_id, source_details=None,
                source_pricing={'tcgplayer': {'unit': 'USD', 'marketPrice': value}} if has_pricing else None))
    source, names = defaultdict(list), defaultdict(list)
    for card in cards.values():
        if card.lang == 'en' and not card.is_custom and card.data_source_lang is None:
            if card.tcg_card_id: source[card.tcg_card_id].append(card)
            if card.name and card.artist and card.hp: names[(card.name.lower(), card.artist.lower(), str(card.hp))].append(card)
    return {'cards': cards, 'source': source, 'names': names, 'native': {}, 'pc': None}


def _snapshot(db, collector=False, languages=(), selected=None):
    stamp = _stamp(db)
    condition = Card.id.in_(selected) if selected is not None else Card.lang.in_(languages)
    loader = _collector_load if collector and db.get_bind().dialect.name == 'sqlite' else _load
    if stamp is None or selected is not None or db.new or db.dirty or db.deleted:
        return loader(db, condition)
    stamp = stamp, collector, tuple(sorted(languages))
    with _lock:
        saved = _cache.get(stamp)
        if saved and monotonic() - saved[0] < 30:
            _cache.move_to_end(stamp)
            return saved[1]
        data = loader(db, condition)
        _cache[stamp] = (monotonic(), data)
        while len(_cache) > 2:
            _cache.popitem(last=False)
        return data


def _definitions(card):
    if card.data_source_lang and card.data_source_lang != card.lang:
        return confirmed_variant_definitions(card)
    if not hasattr(card, '_price_definitions'):
        card._price_definitions = confirmed_variant_definitions(card)
    return card._price_definitions


def _english(card, data):
    if card.lang == 'en' or card.is_custom:
        return None
    matches = data['source'].get(card.tcg_card_id, [])
    if not matches and card.name and card.artist and card.hp:
        matches = data['names'].get((card.name.lower(), card.artist.lower(), str(card.hp)), [])
        if card.regulation_mark:
            matches = [row for row in matches if row.regulation_mark == card.regulation_mark]
    return matches[0] if len(matches) == 1 else None


class _LegacyPricing(PricingContext):
    def _english_card(self, card):
        return _english(card, self.projection) if self.settings['cross_language_price_fallback'] == 'true' else None


def price_sorted_page(db, query, pricing, *, page, page_size, descending=False, public=False, collection_set=None, price_field='price_trend', variant_rows=False, include_quotes=False):
    fallback = pricing.settings['cross_language_price_fallback'] == 'true'
    candidates = list(query.with_entities(Card.id, Card.lang))
    languages = {lang for _, lang in candidates}
    selected = {key for key, _ in candidates} if len(candidates) <= 1000 else None
    if fallback and languages - {'en'}:
        languages.add('en')
        if selected is not None:
            metadata = list(db.query(Card.tcg_card_id, Card.name).filter(Card.id.in_(selected)))
            english = db.query(Card.id).filter(Card.lang == 'en', Card.is_custom.is_not(True), Card.data_source_lang.is_(None), or_(
                Card.tcg_card_id.in_({source for source, _ in metadata if source}),
                func.lower(Card.name).in_({name.lower() for _, name in metadata if name})))
            selected.update(key for (key,) in english)
    data = _snapshot(db, pricing.collector, languages, selected)
    factors = {}
    def convert(value, currency):
        if value is None:
            return None
        if currency not in factors:
            quote = pricing.quote((Decimal(1), currency, 'Catalogue price sorting'))
            exact = pricing.exact.get(id(quote)) if quote else None
            factors[currency] = exact[1]['amount'] if exact else _number(quote.get('amount'), zero=True) if quote else None
        return value * factors[currency] if factors[currency] is not None else None

    fallback_variants = set()
    def collector_value(card, name, allow_fallback=True):
        key = card.id, name.casefold()
        if key not in data['native']:
            resolved, value, *_ = collector_variant_source(card, name, definitions=_definitions(card))
            data['native'][key] = resolved, value
        resolved, value = data['native'][key]
        if value is None and fallback and allow_fallback:
            english = _english(card, data)
            if english:
                value = collector_value(english, resolved, False)
                if value is not None:
                    fallback_variants.add(key)
        return value

    legacy = None
    if not pricing.collector and not pricing.pricecharting:
        legacy = _LegacyPricing(db, currency=pricing.currency)
        legacy.projection = data
    if (pricing.pricecharting or pricing.collector) and data['pc'] is None:
        data['pc'] = {}
        for key, value in db.query(Setting.key, Setting.value).filter(or_(Setting.key.like('pc_price_%'), Setting.key.startswith('manual_variant_price:'))):
            try:
                record = json.loads(value)
                if isinstance(record, dict): data['pc'][key] = record
            except (TypeError, ValueError):
                pass

    def pc_value(card, name, allow_fallback=True):
        requested = name
        name = pricing.pc.resolve_name(card, name, definitions=_definitions(card))
        mapping = data['pc'].get(pricing.pc.match_key(card.id, name), {})
        url = mapping.get('url') if mapping.get('status') == 'matched' or mapping.get('validated') else None
        record = data['pc'].get(pricing.pc.PRODUCT_PREFIX + pricing.pc.digest(url), {}) if url else {}
        value = _number(record.get('prices', {}).get('Ungraded'))
        if value is None and fallback and allow_fallback:
            english = _english(card, data)
            if english:
                target = pricing.pc.resolve_name(english, name, definitions=_definitions(english))
                matches = [row['name'] for row in _definitions(english) if row['name'].casefold() == target.casefold()]
                if len(matches) == 1:
                    value = pc_value(english, matches[0], False)
                    if value is not None:
                        fallback_variants.add((card.id, requested.casefold()))
        return value

    def raw_source(card, name, allow_fallback=True):
        resolved = pricing.pc.resolve_name(card, name, definitions=_definitions(card))
        manual = data['pc'].get(manual_price_key(card.id, manual_variant_identity(card, resolved)), {})
        value = _number(manual.get('amount'), zero=True)
        if value is not None:
            return value, manual.get('currency', 'EUR'), 'Manual price'
        providers = [(pc_value, 'PriceCharting RAW'), (collector_value, 'TCGCollector RAW')]
        if pricing.settings['preferred_price_source'] == 'tcgcollector':
            providers.reverse()
        for provider, label in providers:
            value = provider(card, resolved, False)
            if value is not None:
                return value, 'USD', label
        english = _english(card, data) if fallback and allow_fallback else None
        if english:
            result = raw_source(english, resolved, False)
            if result[0] is not None:
                fallback_variants.add((card.id, name.casefold()))
            return result
        return None, 'USD', 'Unpriced'

    projected = []
    def minimum(card):
        definitions = _definitions(card)
        stored_keys = {row.normalized_name for row in card.checklist_variants}
        options = [(row['name'], False, row) for row in definitions if not card.official_variants_locked and row['key'] not in stored_keys]
        options += [(row.name, row.is_custom, row) for row in card.checklist_variants if not public or not row.is_custom]
        values = []
        for name, custom, option in options:
            if collection_set and not collection_variant_matches(collection_set, name, primary_set_id=card.set_id, custom=custom):
                continue
            quote = None
            if custom:
                native, code, label = _number(option.price_override, zero=True), 'EUR', 'Manual price'
                value = convert(native, code)
            elif pricing.collector:
                native, code, label = raw_source(card, name)
                value = convert(native, code)
            elif pricing.pricecharting:
                native, code, label = pc_value(card, name), 'USD', 'PriceCharting RAW'
                value = convert(native, code)
            else:
                quote = legacy.definition(card, option, price_field) if isinstance(option, dict) else legacy.variant(option, price_field)
                value = _number(quote.get('amount'), zero=True) if quote else None
            if include_quotes and (custom or legacy is None) and native is not None:
                quote = pricing.quote((native, code, label))
                if (card.id, name.casefold()) in fallback_variants and quote is not None:
                    quote = {**quote, 'includes_fallback': True}
            if variant_rows:
                projected.append({'card_id': card.id, 'variant_key': option['key'] if isinstance(option, dict) else option.normalized_name,
                                  'variant': name, 'is_custom_variant': custom, 'price': float(value) if value is not None else None,
                                  **({'_summary_quote': quote} if include_quotes else {})})
            if value is not None:
                values.append(value)
        return min(values) if values else None

    rows = [(key, minimum(data['cards'][key])) for key, _ in candidates if key in data['cards']]
    if variant_rows:
        return projected
    rows.sort(key=lambda row: (row[1] is None, -row[1] if descending and row[1] is not None else row[1] or 0, row[0]))
    return [key for key, _ in rows[(page - 1) * page_size:page * page_size]]
