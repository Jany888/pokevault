import unicodedata
import json
from datetime import datetime

from fastapi import HTTPException
from sqlalchemy import String, cast, insert, literal, or_
from sqlalchemy.orm import joinedload, selectinload

from models import Binder, BinderCard, Card, CardVariant, ChecklistEntry, Set, Setting
from services.card_values import effective_market_price, normalize_price_field
from services.card_numbers import natural_card_number_key
from services.card_visibility import visible_any_card_filter, visible_set_filter, visible_custom_card_filter, configured_display_languages
from services.tcgdex_languages import normalize_tcgdex_language
from services.tcgdex_variants import TYPE_LABELS, detailed_variant_price, parse_detailed_variants
from services.catalogue_prices import PricingContext
from services.catalogue_membership import collection_variant_filter, collection_variant_matches, set_card_filter
from services.collection_hidden_cards import is_hidden
from services.trade_binders import is_trade_binder
from services.checklist_quantities import required_quantity as entry_required_quantity, save_binder_targets


OFFICIAL_VARIANT_FIELDS = (
    ("Normal", "variants_normal"),
    ("Reverse Holo", "variants_reverse"),
    ("Holo", "variants_holo"),
    ("First Edition", "variants_first_edition"),
)
LIST_TYPES = {"binder", "deck", "collection", "graded"}


def normalize_variant_name(value: str) -> str:
    return " ".join(unicodedata.normalize("NFKC", value).split()).casefold()


def confirmed_variant_definitions(card):
    source = getattr(card, "data_source_lang", None)
    if source and normalize_tcgdex_language(source) != normalize_tcgdex_language(card.lang):
        return []
    detailed = parse_detailed_variants(getattr(card, "variants_detailed", None))
    if detailed:
        return detailed
    flags = getattr(card, "variants_flags", None)
    if isinstance(flags, dict):
        definitions = []
        for flag, available in flags.items():
            if available is not True:
                continue
            flag_type = flag.lower()
            name = TYPE_LABELS.get(flag_type, flag.replace("_", " ").replace("-", " ").title())
            definitions.append({
                "key": normalize_variant_name(name), "name": name,
                "source_variant_id": None,
                "definition": None if flag_type in {"normal", "reverse", "holo"} else {"type": flag_type},
                "pricing": None,
            })
        return definitions
    return [{
        "key": normalize_variant_name(name), "name": name, "source_variant_id": None,
        "definition": None, "pricing": None,
    } for name, field in OFFICIAL_VARIANT_FIELDS if getattr(card, field, None) is True]


def confirmed_variant_names(card) -> list[str]:
    return [definition["name"] for definition in confirmed_variant_definitions(card)]


def freeze_official_variants(card) -> None:
    if card.is_custom:
        return
    definitions = confirmed_variant_definitions(card)
    if not definitions:
        return
    existing = {variant.normalized_name: variant for variant in card.checklist_variants}
    for definition in definitions:
        key = definition["key"]
        stored = existing.get(key)
        if stored and not stored.is_custom:
            if stored.source_details is not None and definition["definition"] and "thirdParty" in definition["definition"]:
                stored.source_details = {**stored.source_details, "thirdParty": definition["definition"]["thirdParty"]}
            if stored.source_details is not None and definition["pricing"] is not None:
                stored.source_pricing = definition["pricing"]
        elif not card.official_variants_locked and key not in existing:
            card.checklist_variants.append(CardVariant(
                name=definition["name"],
                normalized_name=key,
                is_custom=False,
                source_variant_id=definition["source_variant_id"],
                source_details=definition["definition"],
                source_pricing=definition["pricing"],
            ))
    card.official_variants_locked = True


def inclusion_status(available_keys, included_keys) -> str:
    available = set(available_keys)
    included = set(included_keys)
    if not included:
        return "none"
    return "complete" if available and available <= included else "partial"


def variant_price(variant, price_field="price_trend", pricing=None):
    if pricing is not None:
        quote = pricing.variant(variant, price_field)
        return quote["amount"] if quote else None
    if variant.is_custom:
        return variant.price_override
    if variant.source_details is not None:
        return detailed_variant_price(variant.source_details, variant.source_pricing, normalize_price_field(price_field))
    price = effective_market_price(variant.card, variant.name, normalize_price_field(price_field))
    return float(price) if price is not None and price > 0 else None


def card_payload(card, pricing=None, *, include_details=False):
    fields = (
        "id", "name", "set_id", "number", "rarity", "lang", "supertype", "types",
        "hp", "artist", "images_small", "images_large", "is_custom", "image_source_lang",
    )
    result = {field: getattr(card, field, None) for field in fields}
    if include_details:
        result.update({field: getattr(card, field, None) for field in (
            "tcg_card_id", "subtypes", "stage", "evolve_from", "suffix", "trainer_type", "energy_type",
            "card_effect", "regulation_mark", "attacks", "abilities", "weaknesses", "resistances",
            "dex_ids", "pokedex_entry_ids", "retreat", "data_source_lang", "last_price_sync_success_at",
        )})
    result["has_custom_image_fallback"] = bool(card.custom_image_url and not card.images_large)
    if card.set_ref:
        result["set_ref"] = {"id": card.set_ref.id, "name": card.set_ref.name, "release_date": card.set_ref.release_date,
                             "printed_total": card.set_ref.printed_total}
        if include_details:
            result["set_ref"].update(series=card.set_ref.series, abbreviation=card.set_ref.abbreviation, total=card.set_ref.total)
        result["set_release_date"] = card.set_ref.release_date
    return pricing.attach(result, card) if pricing else result


def variant_options(card, entries=(), price_field="price_trend", pricing=None, *, collection_set=None):
    by_key = {variant.normalized_name: variant for variant in card.checklist_variants}
    options = []
    if not card.official_variants_locked:
        for definition in confirmed_variant_definitions(card):
            key = definition["key"]
            if key not in by_key:
                quote = pricing.definition(card, definition, price_field) if pricing else None
                if pricing:
                    price = quote["amount"] if quote else None
                elif definition["definition"] is not None:
                    price = detailed_variant_price(definition["definition"], definition["pricing"], normalize_price_field(price_field))
                else:
                    price = effective_market_price(card, definition["name"], normalize_price_field(price_field))
                options.append({"key": key, "name": definition["name"], "is_custom": False,
                                "source_variant_id": definition["source_variant_id"], "details": definition["definition"],
                                "price_quote": quote, "currency": pricing.currency if pricing else "EUR",
                                "price": float(price) if price and price > 0 else None})
    for variant in card.checklist_variants:
        options.append({
            "key": variant.normalized_name,
            "variant_id": variant.id,
            "name": variant.name,
            "is_custom": variant.is_custom,
            "source_variant_id": variant.source_variant_id,
            "details": variant.source_details,
            "price": variant_price(variant, price_field, pricing),
            "price_quote": pricing.variant(variant, price_field) if pricing else None,
            "currency": pricing.currency if pricing else "EUR",
        })
    included = {entry.variant.normalized_name: entry for entry in entries if entry.variant.card_id == card.id}
    for option in options:
        entry = included.get(option["key"])
        option.update({
            "included": entry is not None,
            "entry_id": entry.id if entry else None,
            "is_hidden": is_hidden(entry) if entry else False,
            "required_quantity": completion_required_quantity(entry) if entry else 1,
            "owned_quantity": entry.owned_quantity if entry else 0,
        })
    if collection_set is not None:
        options = [option for option in options if collection_variant_matches(collection_set, option['name'], primary_set_id=card.set_id, custom=option['is_custom'])]
    return options


def completion_required_quantity(entry):
    """An official Collection needs one copy of each variant for completion."""
    return entry_required_quantity(entry)


def serialize_entry(entry, price_field="price_trend", pricing=None):
    price = variant_price(entry.variant, price_field, pricing)
    quote = pricing.variant(entry.variant, price_field) if pricing else None
    required = completion_required_quantity(entry)
    hidden = is_hidden(entry)
    missing = 0 if hidden else max(0, required - entry.owned_quantity)
    result = {
        "id": entry.id,
        "card": card_payload(entry.variant.card, pricing),
        "variant": entry.variant.name,
        "variant_id": entry.variant_id,
        "variant_key": entry.variant.normalized_name,
        "is_custom_variant": entry.variant.is_custom,
        "source_variant_id": entry.variant.source_variant_id,
        "variant_details": entry.variant.source_details,
        "required_quantity": required,
        "is_hidden": hidden,
        "owned_quantity": entry.owned_quantity,
        "missing_quantity": missing,
        "owned": entry.owned_quantity >= required,
        "price": price,
        "price_quote": quote,
        "currency": pricing.currency if pricing else "EUR",
        "owned_value_quote": pricing.total([(quote, entry.owned_quantity)]) if pricing else None,
        "missing_value_quote": pricing.total([(quote, missing)]) if pricing else None,
        "owned_value": round((price or 0) * entry.owned_quantity, 2),
        "missing_value": round((price or 0) * missing, 2),
    }
    if pricing:
        result["owned_value"] = result["owned_value_quote"]["amount"]
        result["missing_value"] = result["missing_value_quote"]["amount"]
    return result


def collection_complete_value(entries, pricing):
    """One of each currently visible variant, independent of owned quantities."""
    quotes = [entry.get('price_quote') for entry in entries if not entry.get('is_hidden')]
    value = pricing.total([(quote, 1) for quote in quotes])
    unpriced = sum(not quote or quote.get('amount') is None for quote in quotes)
    if quotes and unpriced == len(quotes):
        value.update(amount=None, bank_buy=None, bank_sell=None)
    euro = value.get('eur_quote')
    if euro and quotes and not any(quote and quote.get('eur_quote', {}).get('amount') is not None for quote in quotes):
        euro.update(amount=None, bank_buy=None, bank_sell=None)
    return {'complete_value_quote': value, 'complete_value': value['amount'], 'unpriced_complete_variants': unpriced}


def list_summary(binder, price_field="price_trend", pricing=None):
    from sqlalchemy.orm import object_session
    from services.list_covers import metadata
    cover = metadata(object_session(binder), binder.id)
    if binder.binder_type == "graded":
        from services.graded_collections import summary
        db = object_session(binder)
        return {**summary(db, binder, pricing or PricingContext(db)), **cover}
    displayed = configured_display_languages(object_session(binder))
    entries = [entry for entry in binder.checklist_entries if displayed is None or entry.variant.card.lang in displayed]
    hidden_flags = [is_hidden(entry) for entry in entries]
    required_quantities = [0 if hidden else completion_required_quantity(entry) for entry, hidden in zip(entries, hidden_flags)]
    missing_quantities = [max(0, required - entry.owned_quantity) for entry, required in zip(entries, required_quantities)]
    result = {
        "id": binder.id,
        "name": binder.name,
        "description": binder.description,
        "color": binder.color,
        "type": binder.binder_type,
        "created_at": binder.created_at.isoformat() if binder.created_at else None,
        "is_public": bool(binder.is_public),
        "is_trade_binder": is_trade_binder(binder),
        "set_id": binder.catalogue_set_id,
        "format": binder.format,
        "target_size": binder.target_size,
        "entry_count": len(entries),
        "hidden_count": sum(hidden_flags),
        "required_quantity": sum(required_quantities),
        "collected_quantity": sum(min(entry.owned_quantity, required) for entry, required in zip(entries, required_quantities)),
        "owned_quantity": sum(entry.owned_quantity for entry in entries),
        "owned_value": round(sum((variant_price(entry.variant, price_field, pricing) or 0) * entry.owned_quantity for entry in entries), 2),
        "missing_value": round(sum((variant_price(entry.variant, price_field, pricing) or 0) * missing for entry, missing in zip(entries, missing_quantities)), 2),
        "unpriced_owned_quantity": sum(entry.owned_quantity for entry in entries if variant_price(entry.variant, price_field, pricing) is None),
        "currency": pricing.currency if pricing else "EUR",
        "owned_value_quote": pricing.total([(pricing.variant(entry.variant, price_field), entry.owned_quantity) for entry in entries]) if pricing else None,
        "missing_value_quote": pricing.total([(pricing.variant(entry.variant, price_field), missing) for entry, missing in zip(entries, missing_quantities)]) if pricing else None,
    }
    if pricing:
        result["owned_value"] = result["owned_value_quote"]["amount"]
        result["missing_value"] = result["missing_value_quote"]["amount"]
    result.update(cover)
    return result


def entry_load_options():
    return selectinload(Binder.checklist_entries).joinedload(ChecklistEntry.variant).joinedload(CardVariant.card).options(
        joinedload(Card.set_ref), selectinload(Card.checklist_variants),
    )


def owned_lists(db, user_id, list_type=None, *, public_only=False, q='', include_collections=True, collection_language=None):
    query = db.query(Binder).options(entry_load_options()).filter(
        Binder.user_id == user_id,
        Binder.binder_type.in_(LIST_TYPES),
    )
    if list_type:
        query = query.filter(Binder.binder_type == list_type)
    if not include_collections:
        query = query.filter(Binder.binder_type != 'collection')
    if collection_language and collection_language != 'all':
        query = query.filter(Binder.catalogue_set_id.in_(db.query(Set.id).filter(Set.lang == collection_language)))
    if public_only:
        query = query.filter(Binder.binder_type.in_(["binder", "graded"]), Binder.is_public.is_(True))
    if q.strip():
        from services.catalogue_search import list_search_filter
        query = query.filter(list_search_filter(db, q))
    return query.order_by(Binder.id).all()


def get_list(db, user_id, list_id, *, lock=False, public_only=False):
    query = db.query(Binder).filter(
        Binder.id == list_id,
        Binder.user_id == user_id,
        Binder.binder_type.in_(LIST_TYPES),
    )
    if public_only:
        query = query.filter(Binder.binder_type.in_(["binder", "graded"]), Binder.is_public.is_(True))
    if lock:
        query = query.with_for_update()
    binder = query.first()
    if not binder:
        raise HTTPException(status_code=404, detail="Checklist not found")
    return binder


def get_card(db, user_id, card_id, *, lock=False, include_hidden=False):
    visibility = or_(Card.is_custom.is_(False), visible_custom_card_filter(user_id)) if include_hidden else visible_any_card_filter(db, user_id, 'all')
    query = db.query(Card).filter(Card.id == card_id, visibility)
    if lock:
        query = query.with_for_update()
    card = query.first()
    if not card:
        raise HTTPException(status_code=404, detail="Card not found in the database")
    return card


def add_cards(db, binder, user_id, card_ids, choices=None, *, official_only=False):
    if choices is not None and len(card_ids) != 1:
        raise HTTPException(status_code=422, detail="Choose variants for one card at a time")
    added = 0
    skipped = 0
    pending_entries = []
    binder_quantities = {}
    trade = is_trade_binder(binder)
    requested_ids = sorted(set(card_ids))
    cards = db.query(Card).options(selectinload(Card.checklist_variants)).filter(
        Card.id.in_(requested_ids), visible_any_card_filter(db, user_id, "all"),
    ).order_by(Card.id).with_for_update().all()
    if len(cards) != len(requested_ids):
        raise HTTPException(status_code=404, detail="A selected card was not found in the database")
    # A normal list read must not rewrite frozen definitions or flush once per
    # card. New definitions need their IDs before entries are added.
    for card in cards:
        if not card.official_variants_locked:
            freeze_official_variants(card)
    db.flush()
    existing_ids = {variant_id for (variant_id,) in db.query(ChecklistEntry.variant_id).filter(ChecklistEntry.binder_id == binder.id)}
    set_row = db.get(Set, binder.catalogue_set_id) if binder.catalogue_set_id else None
    member_ids = {row[0] for row in db.query(Card.id).filter(Card.id.in_(requested_ids), set_card_filter(db, set_row))} if set_row else set()
    for card in cards:
        if binder.catalogue_set_id:
            if not set_row or card.is_custom or card.id not in member_ids:
                raise HTTPException(status_code=422, detail="The card does not belong to this official Collection")
        variants = {variant.normalized_name: variant for variant in card.checklist_variants
                    if set_row is None or collection_variant_matches(set_row, variant.name, primary_set_id=card.set_id, custom=variant.is_custom)}
        requested = choices if choices is not None else [
            {"key": key, "required_quantity": 1, "owned_quantity": 0}
            for key, variant in variants.items() if not official_only or not variant.is_custom
        ]
        requested_keys = [choice["key"] for choice in requested]
        if len(set(requested_keys)) != len(requested_keys):
            raise HTTPException(status_code=422, detail="A variant can be selected only once")
        for choice in requested:
            variant = variants.get(choice["key"])
            if not variant:
                raise HTTPException(status_code=422, detail="Variant is not confirmed; create it as a Custom variant first")
            required = choice.get("required_quantity", 1)
            owned = choice.get("owned_quantity", 0)
            if not 1 <= required <= 99 or not 0 <= owned <= 99:
                raise HTTPException(status_code=422, detail="Copies must be 1-99 and owned copies 0-99")
            target = required
            if trade:
                from services.trade_binders import stock_quantity
                required = owned = stock_quantity(required, owned)
            elif binder.binder_type == "collection":
                # Keep the existing owned <= required database constraint intact.
                # The API exposes the one-copy completion target separately.
                required = max(1, owned)
            elif binder.binder_type == 'binder':
                required = max(required, owned)
            if not 1 <= required <= 99 or not 0 <= owned <= required:
                raise HTTPException(status_code=422, detail="Owned quantity must be between zero and required quantity (1-99)")
            if variant.id in existing_ids:
                skipped += 1
                continue
            pending_entries.append({"binder_id": binder.id, "variant_id": variant.id,
                                    "required_quantity": required, "owned_quantity": owned})
            if binder.binder_type == 'binder' and not trade and owned > target:
                binder_quantities[variant.id] = (target, owned)
            existing_ids.add(variant.id)
            added += 1
    if pending_entries:
        db.execute(insert(ChecklistEntry), pending_entries)
    if binder_quantities:
        save_binder_targets(db, binder, binder_quantities)
    if added:
        binder.updated_at = datetime.utcnow()
    db.flush()
    db.expire(binder, ["checklist_entries"])
    return {"added": added, "skipped": skipped}


def collection_cards(db, set_row):
    cards = db.query(Card).options(
        selectinload(Card.checklist_variants), joinedload(Card.set_ref),
    ).filter(
        set_card_filter(db, set_row),
        or_(Card.is_custom.is_(False), Card.is_custom.is_(None)),
    ).all()
    return sorted(cards, key=lambda card: (natural_card_number_key(card.number), card.id))


def ensure_official_collection(db, user_id, set_id):
    set_row = db.query(Set).filter(Set.id == set_id).with_for_update().first()
    displayed = configured_display_languages(db)
    if not set_row or displayed is not None and set_row.lang not in displayed:
        raise HTTPException(status_code=404, detail="Official set not found")
    binder = db.query(Binder).filter(Binder.user_id == user_id, Binder.catalogue_set_id == set_id).with_for_update().first()
    if not binder:
        binder = Binder(name=set_row.name, user_id=user_id, binder_type="collection", catalogue_set_id=set_id)
        db.add(binder)
        db.flush()
    included = db.query(ChecklistEntry.id).filter(
        ChecklistEntry.binder_id == binder.id, ChecklistEntry.variant_id == CardVariant.id,
    ).correlate(CardVariant).exists()
    missing_variant = db.query(CardVariant.id).filter(
        CardVariant.card_id == Card.id, CardVariant.is_custom.is_(False), collection_variant_filter(set_row), ~included,
    ).correlate(Card).exists()
    missing_cards = [card_id for (card_id,) in db.query(Card.id).filter(
        set_card_filter(db, set_row), or_(Card.is_custom.is_(False), Card.is_custom.is_(None)),
        or_(Card.official_variants_locked.is_not(True), missing_variant),
    )]
    if missing_cards:
        add_cards(db, binder, user_id, missing_cards, official_only=True)
    return binder


def _owned_variant_keys(db, lists):
    keys = {(entry.variant.card_id, entry.variant.normalized_name) for binder in lists for entry in binder.checklist_entries
            if entry.owned_quantity > 0}
    graded_ids = [binder.id for binder in lists if binder.binder_type == 'graded']
    if not graded_ids:
        return keys
    rows = db.query(BinderCard.id, BinderCard.card_id, Setting.value).outerjoin(
        Setting, Setting.key == literal('graded_card:') + cast(BinderCard.id, String),
    ).filter(BinderCard.binder_id.in_(graded_ids), BinderCard.required_quantity > 0).all()
    variants = db.query(CardVariant).filter(CardVariant.card_id.in_({card_id for _, card_id, _ in rows})).all() if rows else []
    by_id = {variant.id: variant for variant in variants}
    by_name = {(variant.card_id, normalize_variant_name(variant.name)): variant for variant in variants}
    for _entry_id, card_id, value in rows:
        try:
            record = json.loads(value) if value else {}
            record = record if isinstance(record, dict) else {}
        except (ValueError, TypeError):
            record = {}
        name = normalize_variant_name(str(record.get('variant') or 'Normal'))
        try:
            variant = by_id.get(int(record.get('variant_id')))
        except (ValueError, TypeError):
            variant = None
        variant = variant or by_name.get((card_id, name))
        keys.add((card_id, variant.normalized_name if variant and variant.card_id == card_id else name))
    return keys


def checklist_values(db, user_id, price_field="price_trend", *, public_only=False):
    pricing = PricingContext(db)
    lists = owned_lists(db, user_id)
    if public_only:
        visible_sets = {set_id for (set_id,) in db.query(Set.id).filter(visible_set_filter(db, user_id)).all()}
        lists = [binder for binder in lists if (
            binder.binder_type == "collection" and binder.catalogue_set_id in visible_sets
        ) or (binder.binder_type in {"binder", "graded"} and binder.is_public)]
    pricing.prepare({entry.variant.card for binder in lists for entry in binder.checklist_entries})
    summaries = [list_summary(binder, price_field, pricing) for binder in lists]
    # The same printing/language/variant counts once across visible lists and
    # grades. Different variants of that printing count separately.
    unique_cards = _owned_variant_keys(db, lists)
    collections_value = sum(item["owned_value"] for item in summaries if item["type"] == "collection")
    binders_value = sum(item["owned_value"] for item in summaries if item["type"] == "binder")
    decks_value = sum(item["owned_value"] for item in summaries if item["type"] == "deck")
    graded_value = sum(item["owned_value"] for item in summaries if item["type"] == "graded")
    result = {
        "currency": pricing.currency,
        "total_value_quote": pricing.total([(item["owned_value_quote"], 1) for item in summaries]),
        "collections_value_quote": pricing.total([(item["owned_value_quote"], 1) for item in summaries if item["type"] == "collection"]),
        "binders_value_quote": pricing.total([(item["owned_value_quote"], 1) for item in summaries if item["type"] == "binder"]),
        "decks_value_quote": pricing.total([(item["owned_value_quote"], 1) for item in summaries if item["type"] == "deck"]),
        "graded_value_quote": pricing.total([(item["owned_value_quote"], 1) for item in summaries if item["type"] == "graded"]),
        "missing_value_quote": pricing.total([(item["missing_value_quote"], 1) for item in summaries]),
        "total_value": round(collections_value + binders_value + decks_value + graded_value, 2),
        "collections_value": round(collections_value, 2),
        "binders_value": round(binders_value, 2),
        "decks_value": round(decks_value, 2),
        "missing_value": round(sum(item["missing_value"] for item in summaries), 2),
        "unpriced_owned_quantity": sum(item["unpriced_owned_quantity"] for item in summaries),
        "total_cards": sum(item["owned_quantity"] for item in summaries),
        "unique_cards": len(unique_cards),
        "total_lists": len(summaries),
        "collections_count": sum(item["type"] == "collection" for item in summaries),
        "binders_count": sum(item["type"] == "binder" for item in summaries),
        "decks_count": sum(item["type"] == "deck" for item in summaries),
        "graded_count": sum(item["type"] == "graded" for item in summaries),
    }
    for name in ("total", "collections", "binders", "decks", "graded"):
        result[f"{name}_value"] = result[f"{name}_value_quote"]["amount"]
    result["missing_value"] = result["missing_value_quote"]["amount"]
    from services.pokedex_preferences import owned_preferred_cards
    from services.pokedex_visibility import is_public as pokedex_is_public
    dex_cards = owned_preferred_cards(db, user_id) if not public_only or pokedex_is_public(db) else {}
    pricing.prepare(dex_cards.values())
    dex_quotes = [pricing.card(card, price_field) for card in dex_cards.values()]
    result['pokedex_value_quote'] = pricing.total([(quote, 1) for quote in dex_quotes])
    if dex_quotes and not any(quote and quote.get('amount') is not None for quote in dex_quotes):
        result['pokedex_value_quote'].update(amount=None, bank_buy=None, bank_sell=None)
    euro = result['pokedex_value_quote'].get('eur_quote')
    if euro and dex_quotes and not any(quote and quote.get('eur_quote', {}).get('amount') is not None for quote in dex_quotes):
        euro.update(amount=None, bank_buy=None, bank_sell=None)
    result['pokedex_value'] = result['pokedex_value_quote']['amount']
    result['pokedex_owned_cards'] = len(dex_cards)
    result['pokedex_unpriced_owned_quantity'] = sum(quote is None or quote.get('amount') is None for quote in dex_quotes)
    # Aggregate original quotes so currency conversion and rounding happen once.
    result['total_value_quote'] = pricing.total([(item['owned_value_quote'], 1) for item in summaries] + [(quote, 1) for quote in dex_quotes])
    result['total_value'] = result['total_value_quote']['amount']
    result['unpriced_owned_quantity'] += result['pokedex_unpriced_owned_quantity']
    return result
