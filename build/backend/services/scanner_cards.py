"""Attach current catalogue details/prices without asking AI to estimate value."""
from sqlalchemy.orm import joinedload, selectinload

from models import Card
from services.card_visibility import get_configured_display_languages
from services.catalogue_prices import pricing_for_session
from services.checklists import card_payload
from services.digital_sets import digital_sets_enabled


def enrich_scan_matches(db, matches):
    if not matches:
        return []
    ids = [match.get("id") for match in matches if isinstance(match, dict)]
    cards = {card.id: card for card in db.query(Card).options(joinedload(Card.set_ref), selectinload(Card.checklist_variants)).filter(Card.id.in_(ids), Card.is_custom.is_not(True)).all()}
    pricing = pricing_for_session(db)
    languages = get_configured_display_languages(db)
    digital = digital_sets_enabled(db)
    result = []
    for original in matches:
        if not isinstance(original, dict):
            result.append(original)
            continue
        match = dict(original)
        card = cards.get(match.get("id"))
        match.update(catalogue_card_id=card.id if card else None,
                     can_add_to_cart=bool(card and card.lang in languages and (digital or not card.is_digital)))
        if card:
            match.update(card_payload(card, pricing))
            if card.set_ref:
                match.update(set=card.set_ref.name, set_abbreviation=card.set_ref.abbreviation)
        else:
            match["price_quote"] = None
        result.append(match)
    return result
