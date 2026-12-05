"""Language-specific Pokédex goals stored in existing per-user settings."""

import json

from fastapi import HTTPException
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import joinedload, selectinload

from models import Card, UserSetting
from services.card_visibility import visible_card_filter
from services.tcgdex_languages import is_supported_tcgdex_language, normalize_tcgdex_language

PREFIX = "pokedex:"


def preference_key(language, mode, entry_id):
    return f"{PREFIX}{language}:{mode}:{entry_id}"


def _decode(value):
    try:
        result = json.loads(value)
        return result if isinstance(result, dict) else {}
    except (TypeError, ValueError):
        return {}


def load_preferences(db, user_id, language, mode):
    prefix = preference_key(language, mode, "")
    return {
        row.key[len(prefix):]: _decode(row.value)
        for row in db.query(UserSetting).filter(UserSetting.user_id == user_id, UserSetting.key.startswith(prefix))
    }


def card_matches_entry(card, entry_id, mode):
    from services.pokedex import card_dex_ids, card_pokedex_entry_ids
    from services.pokedex_forms import get_entry
    entry = get_entry(entry_id)
    if not entry:
        return False
    if mode == "grouped":
        return entry["form"] == "base" and entry["dex_id"] in card_dex_ids(
            name=card.name, dex_ids=card.dex_ids, stored_entry_ids=card.pokedex_entry_ids, supertype=card.supertype,
        )
    return entry_id in card_pokedex_entry_ids(
        name=card.name, dex_ids=card.dex_ids, stored_entry_ids=card.pokedex_entry_ids,
        supertype=card.supertype, tcg_card_id=card.tcg_card_id,
    )


def preferred_cards(db, user_id, language, preferences, *, with_variants=False):
    ids = {value.get("preferred_card_id") for value in preferences.values() if isinstance(value.get("preferred_card_id"), str)}
    if not ids:
        return {}
    options = [joinedload(Card.set_ref)]
    if with_variants:
        options.append(selectinload(Card.checklist_variants))
    return {card.id: card for card in db.query(Card).options(*options).filter(
        Card.id.in_(ids), Card.lang == language, Card.is_custom.is_(False), visible_card_filter(db, user_id, language),
    )}


def serialize_preferred_card(card):
    from services.catalogue_prices import pricing_for_session
    from sqlalchemy.orm import object_session
    result = {
        "id": card.id, "name": card.name, "number": card.number, "lang": card.lang,
        "set_id": card.set_id, "images_small": card.images_small, "images_large": card.images_large,
        "set_release_date": card.set_ref.release_date if card.set_ref else None,
        "set_ref": {"id": card.set_ref.id, "name": card.set_ref.name, "release_date": card.set_ref.release_date} if card.set_ref else None,
    }
    db = object_session(card)
    return pricing_for_session(db).attach(result, card) if db is not None else result


def owned_preferred_cards(db, user_id):
    """One visible printing per explicitly owned preferred card across dex modes."""
    preferences = []
    for row in db.query(UserSetting).filter(UserSetting.user_id == user_id, UserSetting.key.startswith(PREFIX)):
        parts = row.key.split(':', 3)
        value = _decode(row.value)
        if len(parts) == 4 and parts[2] in {'grouped', 'forms'} and value.get('owned') is True and isinstance(value.get('preferred_card_id'), str):
            preferences.append((parts[1], parts[2], parts[3], value['preferred_card_id']))
    ids = {card_id for _language, _mode, _entry, card_id in preferences}
    if not ids:
        return {}
    cards = {}
    ordered = sorted(ids)
    visible = visible_card_filter(db, user_id, 'all')
    for start in range(0, len(ordered), 800):
        cards.update({card.id: card for card in db.query(Card).options(joinedload(Card.set_ref), selectinload(Card.checklist_variants)).filter(
            Card.id.in_(ordered[start:start + 800]), Card.is_custom.is_(False), visible)})
    return {card_id: cards[card_id] for language, mode, entry, card_id in preferences
            if card_id in cards and cards[card_id].lang == language and card_matches_entry(cards[card_id], entry, mode)}


def update_preference(db, user_id, entry_id, language, mode, updates):
    from services.pokedex_forms import get_entry
    language = normalize_tcgdex_language(language)
    if not is_supported_tcgdex_language(language):
        raise HTTPException(status_code=422, detail="Choose one card language for this Pokédex collection")
    entry = get_entry(entry_id)
    if not entry or (mode == "grouped" and entry["form"] != "base"):
        raise HTTPException(status_code=404, detail="Pokémon not found in this completion mode")
    key = preference_key(language, mode, entry["entry_id"])
    row = db.query(UserSetting).filter(UserSetting.user_id == user_id, UserSetting.key == key).with_for_update().first()
    current = _decode(row.value) if row else {}
    card_id = updates.get("preferred_card_id", current.get("preferred_card_id"))
    owned = current.get("owned") if card_id == current.get("preferred_card_id") else None
    if "owned" in updates:
        owned = updates["owned"]
    if card_id:
        card = db.query(Card).filter(
            Card.id == card_id, Card.lang == language, Card.is_custom.is_(False), visible_card_filter(db, user_id, language),
        ).first()
        if not card or not card_matches_entry(card, entry["entry_id"], mode):
            raise HTTPException(status_code=422, detail="Choose a card of this Pokémon in the selected language")
    elif owned is not None:
        raise HTTPException(status_code=422, detail="Choose a preferred card before marking ownership")
    value = json.dumps({"preferred_card_id": card_id, "owned": owned}, separators=(",", ":"))
    if row:
        row.value = value
    else:
        db.add(UserSetting(user_id=user_id, key=key, value=value))
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(status_code=409, detail="This Pokédex entry changed; refresh and try again") from None
    return language
