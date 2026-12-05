from fastapi import APIRouter, Depends, Response
from sqlalchemy.orm import Session, joinedload

from api.auth import get_admin
from database import get_db
from models import CollectionItem
from services.card_values import effective_market_price

router = APIRouter()

CARD_FIELDS = (
    "id", "name", "number", "rarity", "lang", "set_id", "supertype",
    "types", "hp", "artist", "images_small", "images_large", "is_custom",
    "price_market", "price_low", "price_trend", "price_avg1", "price_avg7", "price_avg30",
    "price_market_holo", "price_low_holo", "price_trend_holo",
    "price_avg1_holo", "price_avg7_holo", "price_avg30_holo",
)


@router.get("/collection")
def get_guest_collection(response: Response, db: Session = Depends(get_db)):
    admin = get_admin(db)
    entries = db.query(CollectionItem).options(
        joinedload(CollectionItem.card),
    ).filter(
        CollectionItem.user_id == admin.id,
        CollectionItem.quantity > 0,
    ).order_by(CollectionItem.id).all()
    items = []
    total_value = 0
    for entry in entries:
        card = entry.card
        if card is None:
            continue
        payload = {field: getattr(card, field, None) for field in CARD_FIELDS}
        if card.set_ref:
            payload["set_ref"] = {"id": card.set_ref.id, "name": card.set_ref.name}
        items.append({
            "id": len(items),
            "quantity": entry.quantity,
            "variant": entry.variant,
            "lang": entry.lang,
            "card": payload,
        })
        total_value += float(effective_market_price(card, entry.variant, "price_trend") or 0) * entry.quantity
    response.headers["Cache-Control"] = "no-store"
    return {
        "items": items,
        "total_cards": sum(item["quantity"] for item in items),
        "unique_cards": len({item["card"]["id"] for item in items}),
        "total_value": round(total_value, 2),
    }