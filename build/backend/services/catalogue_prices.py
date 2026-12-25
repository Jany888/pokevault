"""Source-aware catalogue valuations. Raw USD quotes stay intact in storage."""

from decimal import Decimal, ROUND_HALF_UP, localcontext
import datetime as dt
import math

from sqlalchemy import func
from sqlalchemy.orm import sessionmaker

from models import Card, Setting, User, UserSetting
from services.card_values import effective_market_price, normalize_price_field
from services.exchange_rates import ExchangeRateUnavailable, normalize_currency_code
from services.slsp_rates import conversion_rates, get_snapshot, RATE_TYPES
from services.tcgdex_variants import detailed_variant_price
from types import SimpleNamespace

DISPLAY_CURRENCY_KEY = "display_currency"


def manual_price_key(card_id, name):
    import hashlib
    return 'manual_variant_price:' + hashlib.sha256((card_id + '\0' + name.casefold()).encode()).hexdigest()


def manual_variant_identity(card, name):
    return next((variant.normalized_name for variant in card.checklist_variants if not variant.is_custom and variant.name.casefold() == name.casefold()), name)


def public_pricing_settings(db):
    tool_keys = [
        "public_shops_enabled",
        "public_proxies_enabled",
        "public_scanner_enabled",
        "public_binder_planner_enabled",
        "public_trade_calculator_enabled",
        "public_logo_generator_enabled",
    ]
    values = {row.key: row.value for row in db.query(Setting).filter(Setting.key.in_([DISPLAY_CURRENCY_KEY, "currency", "fx_rate_type", "cross_language_price_fallback", "preferred_price_source", *tool_keys])).all()}
    owner = db.query(User.id).filter(User.role == "admin", User.is_active.is_(True)).order_by(User.id).first()
    preferences = dict(db.query(UserSetting.key, UserSetting.value).filter(UserSetting.user_id == owner[0], UserSetting.key.in_(["currency", "price_primary"])).all()) if owner else {}
    try:
        currency = normalize_currency_code(values.get(DISPLAY_CURRENCY_KEY) or preferences.get("currency") or values.get("currency") or "EUR")
    except ValueError:
        currency = "EUR"
    primary = preferences.get("price_primary", "trend")
    if primary not in {"trend", "market", "avg", "avg1", "avg7", "avg30", "low"}:
        primary = "trend"
    from services.scanner_availability import is_public_enabled
    def _bool_default_true(key):
        return "false" if str(values.get(key, "true")).strip().lower() in {"false", "0", "no", "off"} else "true"
    return {"currency": currency, "price_primary": primary,
            "preferred_price_source": values.get('preferred_price_source') if values.get('preferred_price_source') in {'pricecharting', 'tcgcollector'} else 'pricecharting',
            "fx_rate_type": values.get("fx_rate_type") if values.get("fx_rate_type") in RATE_TYPES else "exchangeRate",
            "cross_language_price_fallback": "true" if str(values.get("cross_language_price_fallback", "true")).lower() in {"true", "1", "yes", "on"} else "false",
            "public_shops_enabled": _bool_default_true("public_shops_enabled"),
            "public_proxies_enabled": _bool_default_true("public_proxies_enabled"),
            "public_scanner_enabled": "true" if is_public_enabled(db) else "false",
            "public_binder_planner_enabled": _bool_default_true("public_binder_planner_enabled"),
            "public_trade_calculator_enabled": _bool_default_true("public_trade_calculator_enabled"),
            "public_logo_generator_enabled": _bool_default_true("public_logo_generator_enabled")}


def _number(value, *, zero=False):
    if value is None or isinstance(value, bool):
        return None
    try:
        result = Decimal(str(value))
        return result if result.is_finite() and math.isfinite(float(result)) and (result >= 0 if zero else result > 0) else None
    except (ValueError, ArithmeticError):
        return None


def money(value):
    number = Decimal(str(value))
    if not number.is_finite():
        raise ExchangeRateUnavailable("Conversion exceeds the supported numeric range")
    with localcontext() as context:
        context.prec = max(28, number.adjusted() + 4)
        rounded = float(number.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP))
    if not math.isfinite(rounded):
        raise ExchangeRateUnavailable("Conversion exceeds the supported numeric range")
    return rounded or 0.0


def detailed_source(definition, pricing, price_field="price_trend"):
    eur = detailed_variant_price(definition, pricing, normalize_price_field(price_field))
    if eur is not None:
        return Decimal(str(eur)), "EUR", "Cardmarket"
    usd = (pricing or {}).get("tcgplayer") or {}
    if usd.get("unit") != "USD":
        return None
    fields = ["lowPrice", "marketPrice", "midPrice"] if normalize_price_field(price_field) == "price_low" else ["marketPrice", "midPrice", "lowPrice"]
    for field in fields:
        value = _number(usd.get(field))
        if value is not None:
            return value, "USD", {"marketPrice": "TCGplayer market price", "midPrice": "TCGplayer mid price", "lowPrice": "TCGplayer low price"}[field]
    return None


def legacy_source(card, name, price_field):
    value = _number(effective_market_price(card, name, price_field))
    if value is not None:
        return value, "EUR", "Cardmarket"
    finish = {"Normal": "normal", "Holo": "holo", "Reverse Holo": "reverse"}.get(name)
    if finish:
        fields = ["low", "market", "mid"] if normalize_price_field(price_field) == "price_low" else ["market", "mid", "low"]
        for field in fields:
            value = _number(getattr(card, f"price_tcg_{finish}_{field}", None))
            if value is not None:
                return value, "USD", f"TCGplayer {field}"
    return None


def collector_variant_source(card, name, *, definitions=None):
    from services.checklists import confirmed_variant_definitions
    from services.variant_artwork import finish
    from services.pricecharting_prices import resolve_name
    definitions = confirmed_variant_definitions(card) if definitions is None else definitions
    name = resolve_name(card, name, definitions=definitions)
    stored = next((item for item in card.checklist_variants if not item.is_custom and item.name.casefold() == name.casefold()), None)
    definition = next((item for item in definitions if item['name'].casefold() == name.casefold()), None)
    pricing = (definition or {}).get('pricing') or (stored.source_pricing if stored else None) or {}
    source = pricing.get('tcgplayer') or {}
    value, label = None, 'market'
    native = card.data_source_lang in {None, card.lang} and card.price_source_lang in {None, card.lang}
    if native and source.get('unit') == 'USD':
        for field, field_label in [('marketPrice', 'market'), ('midPrice', 'mid'), ('lowPrice', 'low')]:
            value = _number(source.get(field))
            if value is not None:
                label = field_label
                break
    if native and value is None and not card.variants_detailed and not pricing:
        kind = finish(SimpleNamespace(name=name, is_custom=False), card.set_ref.name if card.set_ref else '')
        if kind in {'normal', 'holo', 'reverse'}:
            for field in ['market', 'mid', 'low']:
                value = _number(getattr(card, f'price_tcg_{kind}_{field}', None))
                if value is not None:
                    label = field
                    break
    return name, value, label, definition, stored


class PricingContext:
    def __init__(self, db, *, currency=None):
        self.db = db
        self.settings = public_pricing_settings(db)
        self.currency = currency or self.settings["currency"]
        self.snapshot = None
        self.rates_failed = False
        self.cache = {}
        self.exact = {}
        self.english_matches = {}
        from services import pricecharting_prices
        self.pc = pricecharting_prices
        self.pricecharting = pricecharting_prices.enabled(db)
        provider = db.get(Setting, "pricing_provider")
        self.collector = not self.pricecharting and (provider is None or provider.value != "legacy")
        self.pc_cache = {}
        self.pc_names = {}
        self.collector_quotes = {}
        self.collector_attempts = {}
        self.manual_prices = {}
        self.raw_quotes = {}
        self.pc_quotes = {}
        self.pc_max_ages = {}

    def prepare(self, cards):
        """Batch price timestamps, including missing records, for this response."""
        if not self.collector:
            return
        cards = list(cards)
        ids = {card.id for card in cards if card.id not in self.collector_attempts}
        keys = {'tcgc_price_attempt:' + card_id: card_id for card_id in ids}
        self.collector_attempts.update({card_id: {} for card_id in ids})
        selected = list(keys)
        import json
        for start in range(0, len(selected), 800):
            for key, value in self.db.query(Setting.key, Setting.value).filter(Setting.key.in_(selected[start:start + 800])):
                try:
                    record = json.loads(value)
                    self.collector_attempts[keys[key]] = record if isinstance(record, dict) else {}
                except (ValueError, TypeError):
                    pass
        from services.checklists import confirmed_variant_definitions
        names = [(card, item['name']) for card in cards if card.id in ids for item in confirmed_variant_definitions(card)]
        matches = {self.pc.match_key(card.id, name): (card.id, name.casefold()) for card, name in names}
        manual = {manual_price_key(card.id, manual_variant_identity(card, name)): (card.id, name.casefold()) for card, name in names}
        records = {}
        selected = list(matches.keys() | manual.keys())
        for start in range(0, len(selected), 800):
            for key, value in self.db.query(Setting.key, Setting.value).filter(Setting.key.in_(selected[start:start + 800])):
                try:
                    record = json.loads(value)
                    if isinstance(record, dict):
                        records[key] = record
                except (ValueError, TypeError):
                    pass
        product_keys = {self.pc.PRODUCT_PREFIX + self.pc.digest(record['url']) for key, record in records.items()
                        if key in matches and record.get('url') and (record.get('status') == 'matched' or record.get('validated'))}
        products = {}
        selected = list(product_keys)
        for start in range(0, len(selected), 800):
            for key, value in self.db.query(Setting.key, Setting.value).filter(Setting.key.in_(selected[start:start + 800])):
                try:
                    products[key] = json.loads(value)
                except (ValueError, TypeError):
                    pass
        for key, identity in matches.items():
            mapping = records.get(key, {})
            url = mapping.get('url') if mapping.get('status') == 'matched' or mapping.get('validated') else None
            self.pc_cache[identity] = (products.get(self.pc.PRODUCT_PREFIX + self.pc.digest(url), {}) if url else {}, mapping)
        self.manual_prices.update({identity: records.get(key, {}) for key, identity in manual.items()})

    def raw_quote(self, card, name, *, allow_fallback=True):
        key = (card.id, name.casefold(), allow_fallback)
        if key not in self.raw_quotes:
            self.raw_quotes[key] = self._raw_quote(card, name, allow_fallback=allow_fallback)
        return self.raw_quotes[key]

    def _raw_quote(self, card, name, *, allow_fallback=True):
        name = self.pc.resolve_name(card, name)
        identity = (card.id, name.casefold())
        if identity not in self.manual_prices:
            self.manual_prices[identity] = self.pc.read(self.db, manual_price_key(card.id, manual_variant_identity(card, name)), {})
        manual = self.manual_prices[identity]
        value = _number(manual.get('amount'), zero=True)
        if value is not None:
            result = self.quote((value, manual.get('currency', 'EUR'), 'Manual price'))
            return self.with_metadata(result, price_provider='Manual')
        providers = [self.pc_quote, self.collector_quote] if self.settings['preferred_price_source'] == 'pricecharting' else [self.collector_quote, self.pc_quote]
        for provider in providers:
            quote = provider(card, name, allow_fallback=False)
            if quote is not None:
                return quote
        english = self._english_card(card) if allow_fallback else None
        return self._mark_fallback(self.raw_quote(english, name, allow_fallback=False), english) if english else None

    def pc_record(self, card, name):
        key = (card.id, name.casefold())
        if key not in self.pc_cache:
            self.pc_cache[key] = self.pc.cached_variant(self.db, card, name)
        return self.pc_cache[key]

    def collector_quote(self, card, name, *, allow_fallback=True):
        key = (card.id, name.casefold(), allow_fallback)
        if key not in self.collector_quotes:
            self.collector_quotes[key] = self._collector_quote(card, name, allow_fallback=allow_fallback)
        return self.collector_quotes[key]

    def _collector_quote(self, card, name, *, allow_fallback=True):
        name, value, label, definition, stored = collector_variant_source(card, name)
        if value is not None:
            base = self.quote((value, 'USD', f'TCGCollector · TCGplayer {label}'))
            source_id = str(card.tcg_card_id or card.id).removeprefix('tcgc')
            if card.id not in self.collector_attempts:
                self.collector_attempts[card.id] = self.pc.read(self.db, 'tcgc_price_attempt:' + card.id, {})
            attempt = self.collector_attempts[card.id]
            metadata = {'price_provider': 'TCGCollector', 'price_condition': 'RAW (ungraded)', 'history_card_id': card.id,
                        'history_variant_key': (definition or {}).get('key') or (stored.normalized_name if stored else name.casefold()),
                        'price_checked_at': attempt.get('success_at'),
                        'source_url': f'https://www.tcgcollector.com/cards/{source_id}' if source_id.isdigit() else None}
            result = {**base, **metadata}
            if id(base) in self.exact:
                self.exact[id(result)] = (result, self.exact[id(base)][1])
            if 'eur_quote' in base:
                eur = base['eur_quote']
                result['eur_quote'] = {**eur, **metadata}
                if id(eur) in self.exact:
                    self.exact[id(result['eur_quote'])] = (result['eur_quote'], self.exact[id(eur)][1])
            return result
        english = self._english_card(card) if allow_fallback else None
        if english is not None:
            return self._mark_fallback(self.collector_quote(english, name, allow_fallback=False), english)
        return None

    def pc_quote(self, card, name, label="Ungraded", *, allow_fallback=True):
        key = (card.id, name.casefold(), label, allow_fallback)
        if key not in self.pc_quotes:
            self.pc_quotes[key] = self._pc_quote(card, name, label, allow_fallback=allow_fallback)
        return self.pc_quotes[key]

    def _pc_quote(self, card, name, label="Ungraded", *, allow_fallback=True):
        key = (card.id, name)
        if key not in self.pc_names:
            self.pc_names[key] = self.pc.resolve_name(card, name)
        name = self.pc_names[key]
        record, mapping = self.pc_record(card, name)
        value = _number(record.get("prices", {}).get(label))
        if value is not None:
            display = "RAW (ungraded)" if label == "Ungraded" else label
            base = self.quote((value, "USD", f"PriceCharting · {display}"))
            metadata = {"source_url": record.get("url") or mapping.get("url"), "price_condition": display,
                        "price_checked_at": record.get("checked_at") if label == "Ungraded" else record.get("full_checked_at", record.get("checked_at")),
                        "grade_estimate": label.startswith("Grade "), "price_provider": "PriceCharting",
                        "price_scope": "all_companies" if label.startswith("Grade ") else "company" if label != "Ungraded" else "raw",
                        "history_card_id": card.id, "history_condition": label}
            group = 'pricecharting_raw' if label == 'Ungraded' else 'graded_prices'
            if group not in self.pc_max_ages:
                from services.fetch_schedules import minutes
                self.pc_max_ages[group] = dt.timedelta(minutes=minutes(self.db, group))
            metadata["price_stale"] = dt.datetime.now(dt.timezone.utc) - self.pc.checked_time(metadata['price_checked_at']) > self.pc_max_ages[group]
            result = {**base, **metadata}
            if "eur_quote" in result:
                eur_base = result["eur_quote"]
                result["eur_quote"] = {**eur_base, **metadata}
                if id(eur_base) in self.exact:
                    self.exact[id(result["eur_quote"])] = (result["eur_quote"], self.exact[id(eur_base)][1])
            if id(base) in self.exact:
                self.exact[id(result)] = (result, self.exact[id(base)][1])
            return result
        english = self._english_card(card) if allow_fallback else None
        if english is not None:
            from services.checklists import confirmed_variant_definitions
            english_names = [item["name"] for item in confirmed_variant_definitions(english)]
            target = self.pc.resolve_name(english, name)
            matches = [value for value in english_names if value.casefold() == target.casefold()]
            if len(matches) == 1:
                return self._mark_fallback(self.pc_quote(english, matches[0], label, allow_fallback=False), english)
        return None

    def graded(self, card, name, company, grade, special="standard"):
        value = str(grade).rstrip("0").rstrip(".") if "." in str(grade) else str(grade)
        label = f"{company} 10" if value == "10" else f"Grade { {'7.5': '7', '8.5': '8'}.get(value, value) }"
        if special == "pristine":
            label = "CGC 10 Pristine"
        elif special == "black":
            label = "BGS 10 Black"
        return self.pc_quote(card, name, label)

    def quote(self, source):
        result = self._quote_in_currency(source, self.currency)
        if result is not None and self.currency != "EUR":
            result["eur_quote"] = self._quote_in_currency(source, "EUR")
        if result is not None and source and source[2].startswith("Manual"):
            return self.with_metadata(result, price_provider="Manual")
        return result

    def with_metadata(self, quote, **metadata):
        """Keep precise aggregates when attaching display-only source labels."""
        if quote is None:
            return None
        result = {**quote, **metadata}
        if id(quote) in self.exact:
            self.exact[id(result)] = (result, self.exact[id(quote)][1])
        if quote.get('eur_quote'):
            result['eur_quote'] = self.with_metadata(quote['eur_quote'], **metadata)
        return result

    def _quote_in_currency(self, source, currency):
        if source is None:
            return None
        amount, code, label = source
        key = (str(amount), code, label, currency)
        if key in self.cache:
            return self.cache[key]
        result = {"currency": currency, "source_currency": code, "source_amount": float(amount), "source": label,
                  "amount": None, "bank_buy": None, "bank_sell": None, "provider": "SLSP", "rate_label": RATE_TYPES[self.settings["fx_rate_type"]]}
        try:
            if code != currency and self.snapshot is None:
                if self.rates_failed:
                    raise ExchangeRateUnavailable("SLSP rate unavailable")
                try:
                    self.snapshot = get_snapshot(session_factory=sessionmaker(bind=self.db.get_bind()))
                except ExchangeRateUnavailable:
                    self.rates_failed = True
                    raise
            rates = conversion_rates(code, currency, snapshot=self.snapshot, rate_type=self.settings["fx_rate_type"])
            buy = amount * Decimal(str(rates["bank_buy_rate"]))
            sell = amount * Decimal(str(rates["bank_sell_rate"]))
            result.update(amount=money((buy + sell) / 2), bank_buy=money(buy), bank_sell=money(sell),
                          conversion_rate=rates["rate"], rate_synced_at=rates.get("synced_at"),
                          provider=rates["provider"], provider_date=rates["provider_date"], stale=rates["stale"], rate_label=rates["rate_label"])
            self.exact[id(result)] = (result, {"amount": (buy + sell) / 2, "bank_buy": buy, "bank_sell": sell})
        except ExchangeRateUnavailable:
            result["unavailable_reason"] = "SLSP conversion unavailable"
        self.cache[key] = result
        return result

    @staticmethod
    def _data(card):
        return card if isinstance(card, dict) else {column.name: getattr(card, column.name) for column in card.__table__.columns}

    def _english_card(self, card):
        data = self._data(card)
        if data.get("lang", "en") == "en" or data.get("is_custom") or self.settings["cross_language_price_fallback"] != "true":
            return None
        key = data.get("id") or (data.get("tcg_card_id"), data.get("name"), data.get("artist"), data.get("hp"))
        if key in self.english_matches:
            return self.english_matches[key]
        base = self.db.query(Card).filter(Card.lang == "en", Card.is_custom.is_not(True), Card.data_source_lang.is_(None))
        original_id = data.get("tcg_card_id")
        matches = base.filter(Card.tcg_card_id == original_id).all() if original_id else []
        # Collector IDs differ between Japan and international cards. Only use
        # an unambiguous counterpart with the same full name, artist and HP;
        # never substitute another printing merely because it depicts a species.
        if not matches and data.get("name") and data.get("artist") and data.get("hp"):
            query = base.filter(func.lower(Card.name) == data["name"].lower(),
                                func.lower(Card.artist) == data["artist"].lower(), Card.hp == str(data["hp"]))
            if data.get("regulation_mark"):
                query = query.filter(Card.regulation_mark == data["regulation_mark"])
            matches = query.all()
        match = matches[0] if len(matches) == 1 else None
        self.english_matches[key] = match
        return match

    def _mark_fallback(self, quote, english, *, stored=False):
        if quote is None:
            return None
        result = {**quote, "fallback_language": "en", "fallback_card_id": english.id if english else None,
                  "fallback_card_name": english.name if english else None,
                  "fallback_match": "stored" if stored else "counterpart"}
        if "eur_quote" in quote:
            result["eur_quote"] = self._mark_fallback(quote["eur_quote"], english, stored=stored)
        if id(quote) in self.exact:
            self.exact[id(result)] = (result, self.exact[id(quote)][1])
        return result

    def _fallback_variant(self, card, name, details, price_field):
        english = self._english_card(card)
        if english is None:
            return None
        detailed = english.variants_detailed or []
        if detailed:
            identity = (details or {}).get("variantId")
            matches = [item for item in detailed if identity and item.get("variantId") == identity]
            if not matches:
                matches = [item for item in detailed if str(item.get("label", "")).casefold() == name.casefold()]
            kind = (details or {}).get("type") or {"Normal": "normal", "Holo": "holo", "Reverse Holo": "reverse"}.get(name)
            finish = lambda value: {"holofoil": "holo", "reverse-holofoil": "reverse"}.get(value, value)
            specific = set(details or {}) - {"type", "size", "variantId", "thirdParty"}
            if not matches and not specific and finish(kind) in {"normal", "holo", "reverse"}:
                matches = [item for item in detailed if finish(item.get("type")) == finish(kind)]
            source = detailed_source(matches[0], matches[0].get("pricing"), price_field) if len(matches) == 1 else None
        else:
            source = legacy_source(english, name, price_field) if not english.price_source_lang else None
        return self._mark_fallback(self.quote(source), english)

    def variant(self, variant, price_field="price_trend"):
        if self.pricecharting and not variant.is_custom:
            return self.pc_quote(variant.card, variant.name)
        if self.collector and not variant.is_custom:
            return self.raw_quote(variant.card, variant.name)
        if variant.is_custom:
            value = _number(variant.price_override, zero=True)
            source = (value, "EUR", "Manual price") if value is not None else None
        elif variant.source_details is not None:
            source = detailed_source(variant.source_details, variant.source_pricing, price_field)
        elif not variant.card.price_source_lang:
            source = legacy_source(variant.card, variant.name, price_field)
        else:
            source = None
        if source is not None or variant.is_custom:
            return self.quote(source)
        fallback_details = {**(variant.source_details or {}), "variantId": variant.source_variant_id} if variant.source_variant_id else variant.source_details
        fallback = self._fallback_variant(variant.card, variant.name, fallback_details, price_field)
        if fallback is not None:
            return fallback
        if self.settings["cross_language_price_fallback"] == "true" and variant.card.price_source_lang == "en" and variant.source_details is None:
            return self._mark_fallback(self.quote(legacy_source(variant.card, variant.name, price_field)), None, stored=True)
        return None

    def definition(self, card, definition, price_field="price_trend"):
        if self.pricecharting:
            return self.pc_quote(card, definition["name"])
        if self.collector:
            return self.raw_quote(card, definition['name'])
        if definition["definition"] is not None:
            source = detailed_source(definition["definition"], definition["pricing"], price_field)
        else:
            source = legacy_source(card, definition["name"], price_field) if not card.price_source_lang else None
        if source is not None:
            return self.quote(source)
        details = {**(definition["definition"] or {}), "variantId": definition["source_variant_id"]} if definition.get("source_variant_id") else definition["definition"]
        fallback = self._fallback_variant(card, definition["name"], details, price_field)
        if fallback is not None:
            return fallback
        if self.settings["cross_language_price_fallback"] == "true" and card.price_source_lang == "en" and definition["definition"] is None:
            return self._mark_fallback(self.quote(legacy_source(card, definition["name"], price_field)), None, stored=True)
        return None

    def card(self, card, price_field="price_trend"):
        if self.collector:
            from services.checklists import confirmed_variant_definitions
            row = card if isinstance(card, Card) else self.db.get(Card, card.get('id'))
            if row is not None and row.is_custom:
                value = _number(row.price_trend if row.price_trend is not None else row.price_market, zero=True)
                return self.quote((value, 'EUR', 'Manual price')) if value is not None else None
            if row is not None and not row.is_custom:
                names = [item['name'] for item in confirmed_variant_definitions(row)] or [item.name for item in row.checklist_variants if not item.is_custom]
                values = [(0 if name.casefold() in {'normal', 'normal holo', 'holo'} else 1, quote)
                          for name in names if (quote := self.raw_quote(row, name)) is not None]
                return min(values, key=lambda pair: (pair[0], pair[1].get('amount') if pair[1].get('amount') is not None else float('inf')))[1] if values else None
        if self.pricecharting:
            from services.checklists import confirmed_variant_definitions
            row = card if isinstance(card, Card) else self.db.get(Card, card.get("id"))
            if row is None:
                return None
            if row.is_custom:
                value = _number(row.price_trend if row.price_trend is not None else row.price_market, zero=True)
                return self.quote((value, "EUR", "Manual price")) if value is not None else None
            names = [item["name"] for item in confirmed_variant_definitions(row)] or [variant.name for variant in row.checklist_variants if not variant.is_custom]
            values = [(0 if name.casefold() in {"normal", "normal holo", "holo"} else 1, quote)
                      for name in names if (quote := self.pc_quote(row, name)) is not None]
            return min(values, key=lambda pair: (pair[0], pair[1].get("source_amount", 0)))[1] if values else None
        data = self._data(card)
        source = self._card_source(data, price_field)
        if source is not None:
            return self.quote(source)
        english = self._english_card(data)
        if english is not None:
            source = self._card_source(self._data(english), price_field)
            if source is not None:
                return self._mark_fallback(self.quote(source), english)
        if self.settings["cross_language_price_fallback"] == "true" and data.get("price_source_lang") == "en":
            return self._mark_fallback(self.quote(self._card_source(data, price_field, borrowed=True)), None, stored=True)
        return None

    def attach(self, payload, card=None, price_field=None):
        """Attach display-only prices without changing any stored source fields."""
        price_field = price_field or normalize_price_field(self.settings["price_primary"])
        card = card or (self.db.get(Card, payload["id"]) if payload.get("id") else None)
        payload["price_quote"] = self.card(card or payload, price_field)
        payload["pricing_provider"] = (payload["price_quote"] or {}).get("price_provider") or ("PriceCharting" if self.pricecharting else "TCGCollector" if self.collector else "legacy")
        if self.pricecharting:
            payload["pricing_provider"] = "PriceCharting"
            payload["price_status"] = "available" if payload["price_quote"] is not None else "pending"
            if card is not None and payload["price_quote"] is None:
                from services.checklists import confirmed_variant_definitions
                states = [self.pc_record(card, item["name"])[1].get("status") for item in confirmed_variant_definitions(card)]
                if "review" in states:
                    payload["price_status"] = "review"
                elif "matched" in states:
                    payload["price_status"] = "unavailable"
        payload["stored_price_source_lang"] = (getattr(card, "price_source_lang", None) if card is not None else payload.get("price_source_lang"))
        payload["price_source_lang"] = (payload["price_quote"] or {}).get("fallback_language")
        if payload['price_quote'] is None or payload['price_source_lang']:
            import logging
            logging.getLogger(__name__).debug('Catalogue price card_id=%s provider=%s available=%s fallback_language=%s fallback_enabled=%s currency=%s', payload.get('id'), payload['pricing_provider'], payload['price_quote'] is not None, payload['price_source_lang'], self.settings['cross_language_price_fallback'], self.currency)
        if card is not None:
            from services.tcgdex_variants import parse_detailed_variants
            definitions = parse_detailed_variants(card.variants_detailed)
            if not definitions:
                definitions = [{"name": name, "definition": None, "pricing": None}
                               for name in ("Normal", "Holo", "Reverse Holo")]
            payload["variant_price_quotes"] = {definition["name"]: self.definition(card, definition, price_field)
                                               for definition in definitions}
            if card.variants_detailed:
                for label, kind in (("Normal", "normal"), ("Holo", "holo"), ("Reverse Holo", "reverse")):
                    matches = [definition for definition in definitions if (definition.get("definition") or {}).get("type") == kind]
                    payload["variant_price_quotes"].setdefault(label, self.pc_quote(card, label) if self.pricecharting else self.raw_quote(card, label) if self.collector else self.definition(card, matches[0], price_field) if len(matches) == 1 else None)
        return payload

    @staticmethod
    def _card_source(data, price_field, *, borrowed=False):
        candidates = []
        for variant in (data.get("variants_detailed") or []) if not data.get("data_source_lang") or borrowed else []:
            if not isinstance(variant, dict):
                continue
            source = detailed_source(variant, variant.get("pricing"), price_field)
            if source:
                candidates.append((variant.get("type") != "normal", source[0], source))
        if candidates:
            return min(candidates, key=lambda item: (item[0], item[1]))[2]
        if data.get("price_source_lang") and not borrowed:
            return None
        value = _number(effective_market_price(SimpleNamespace(**data), None, price_field))
        if value is not None:
            return value, "EUR", "Cardmarket"
        for finish in ("normal", "holo", "reverse"):
            metrics = ("low", "market", "mid") if normalize_price_field(price_field) == "price_low" else ("market", "mid", "low")
            for metric in metrics:
                value = _number(data.get(f"price_tcg_{finish}_{metric}"))
                if value is not None:
                    return value, "USD", f"TCGplayer {metric} price"
        return None

    def total(self, rows, *, percentage=100):
        rows = list(rows)
        result = self._total(rows, self.currency, percentage=percentage)
        if self.currency != "EUR":
            result["eur_quote"] = self._total([(quote.get("eur_quote") if quote else None, quantity) for quote, quantity in rows], "EUR", percentage=percentage)
        return result

    def _total(self, rows, currency, *, percentage=100):
        sums = {key: Decimal("0") for key in ("amount", "bank_buy", "bank_sell")}
        dates, labels, stale, incomplete, fallback = [], set(), False, False, False
        estimated = False
        for quote, quantity in rows:
            if not quantity:
                continue
            if not quote or quote["amount"] is None:
                incomplete = True
                continue
            incomplete |= quote.get("incomplete", False)
            fallback |= bool(quote.get("fallback_language") or quote.get("includes_fallback"))
            estimated |= bool(quote.get("grade_estimate") or quote.get("includes_grade_estimates"))
            if quote.get("rate_label"):
                labels.add(quote["rate_label"])
            precise = self.exact.get(id(quote), (None, quote))[1]
            for key in sums:
                sums[key] += Decimal(str(precise[key])) * quantity
            if quote.get("provider_date"):
                dates.append(quote["provider_date"])
            stale |= quote.get("stale", False)
        # Scale the precise aggregate, never individually rounded card prices.
        factor = Decimal(str(percentage)) / 100
        sums = {key: value * factor for key, value in sums.items()}
        result = {key: money(value) for key, value in sums.items()} | {"currency": currency, "provider": "SLSP", "provider_date": min(dates) if dates else None,
                "rate_label": " / ".join(sorted(labels)) or RATE_TYPES[self.settings["fx_rate_type"]], "stale": stale, "incomplete": incomplete,
                "includes_fallback": fallback}
        self.exact[id(result)] = (result, sums)
        if estimated:
            result["includes_grade_estimates"] = True
        return result


def pricing_for_session(db):
    """Reuse one valuation context while serializing nested ORM card responses."""
    cached = db.info.get("catalogue_pricing")
    if cached is None or cached[0] is not db.get_transaction():
        context = PricingContext(db)
        db.info["catalogue_pricing"] = (db.get_transaction(), context)
        return context
    return cached[1]


