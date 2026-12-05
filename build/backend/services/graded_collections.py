"""Owned slab records reuse BinderCard rows; metadata lives in existing Settings."""

from sqlalchemy.orm import joinedload
from decimal import Decimal, InvalidOperation

from models import BinderCard, Card, CardVariant, ImageCache, Setting
from services import pricecharting_prices as pc
from services.card_image_overrides import annotate_image_overrides
from services.card_visibility import display_language_filter

PREFIX = "graded_card:"
PHOTO_PREFIX = 'uploaded-slab-photo:'


def photo_key(entry_id, side):
    return f'{PHOTO_PREFIX}{entry_id}:{side}'


def metadata(db, entry):
    return pc.read(db, PREFIX + str(entry.id), {})


def entries(db, binder):
    return db.query(BinderCard).join(Card, BinderCard.card_id == Card.id).options(joinedload(BinderCard.card).joinedload(Card.set_ref)).filter(BinderCard.binder_id == binder.id, display_language_filter(db, Card.lang)).order_by(BinderCard.added_at.desc(), BinderCard.id.desc()).all()


def manual_quote(data, pricing):
    try:
        value = Decimal(str(data.get('manual_price')))
        code = data.get('manual_currency')
        if not value.is_finite() or value < 0 or not isinstance(code, str):
            return None
    except (InvalidOperation, ValueError):
        return None
    return pricing.with_metadata(pricing.quote((value, code, 'Manual graded card price')), price_provider='Manual')


def serialize(db, entry, pricing, *, public=False):
    from services.checklists import card_payload
    data = metadata(db, entry)
    variant = db.get(CardVariant, data.get("variant_id")) if data.get("variant_id") else None
    name = variant.name if variant else data.get("variant", "Normal")
    manual = manual_quote(data, pricing)
    graded = manual if manual is not None else pricing.graded(entry.card, name, data.get("company", "PSA"), data.get("grade", "10"), data.get("special", "standard"))
    raw = pricing.definition(entry.card, {'name': name, 'definition': variant.source_details if variant else None, 'pricing': variant.source_pricing if variant else None})
    result = {"id": entry.id, "card": card_payload(entry.card, pricing), "variant_id": variant.id if variant else None,
              "variant": name, "variant_key": variant.normalized_name if variant else name.casefold(), "added_at": entry.added_at.isoformat(),
              "quantity": entry.required_quantity, "company": data.get("company"), "grade": data.get("grade"), "special": data.get("special", "standard"),
              "certificate": data.get("certificate", ""), "notes": "" if public else data.get("notes", ""), "price_quote": graded, "raw_price_quote": raw,
              "price": graded["amount"] if graded else None, "currency": pricing.currency,
              "price_is_manual": manual is not None, "manual_price": data.get('manual_price') if manual is not None else None,
              "manual_currency": data.get('manual_currency') if manual is not None else None,
              "total_value_quote": pricing.total([(graded, entry.required_quantity)])}
    if 'graded_photo_revisions' not in db.info:
        db.info['graded_photo_revisions'] = {key: version.strftime('%Y%m%d%H%M%S%f') for key, version in db.query(
            ImageCache.image_key, ImageCache.cached_at).filter(ImageCache.image_key.startswith(PHOTO_PREFIX, autoescape=True))}
    cache = db.info['graded_photo_revisions']
    result['slab_photos'] = {side: f'/api/graded/lists/{entry.binder_id}/cards/{entry.id}/photos/{side}?v={cache[photo_key(entry.id, side)]}'
                           for side in ('front', 'back') if photo_key(entry.id, side) in cache}
    if not public:
        result['fetched_price_quote'] = pricing.graded(entry.card, name, data.get("company", "PSA"), data.get("grade", "10"), data.get("special", "standard")) if manual is not None else graded
        result.update(purchase_cost=data.get('purchase_cost'), purchase_currency=data.get('purchase_currency'))
        result['purchase_cost_quote'] = pricing.quote((Decimal(data['purchase_cost']), data['purchase_currency'], 'Purchase cost per slab')) if data.get('purchase_cost') is not None else None
    return annotate_image_overrides(db, [result])[0]


def summary(db, binder, pricing):
    rows = [serialize(db, entry, pricing, public=True) for entry in entries(db, binder)]
    count = sum(row["quantity"] for row in rows)
    total = pricing.total([(row["price_quote"], row["quantity"]) for row in rows])
    return {"id": binder.id, "name": binder.name, "description": binder.description, "color": binder.color,
            "type": "graded", "is_public": bool(binder.is_public), "entry_count": len(rows), "required_quantity": count, "owned_quantity": count,
            "owned_value": total["amount"], "owned_value_quote": total, "missing_value": 0, "missing_value_quote": pricing.total([]),
            "unpriced_owned_quantity": sum(row["quantity"] for row in rows if row["price"] is None), "currency": pricing.currency,
            "created_at": binder.created_at.isoformat() if binder.created_at else None}


def delete_metadata(db, entry):
    db.query(ImageCache).filter(ImageCache.image_key.startswith(f'{PHOTO_PREFIX}{entry.id}:', autoescape=True)).delete(synchronize_session=False)
    db.query(Setting).filter(Setting.key == PREFIX + str(entry.id)).delete(synchronize_session=False)


def variant_in_use(db, variant_id):
    # These metadata references need an explicit guard when deleting a custom
    # variant, because adding a foreign-key column would break existing schemas.
    for row in db.query(Setting).filter(Setting.key.startswith(PREFIX)):
        import json
        try:
            if json.loads(row.value).get("variant_id") == variant_id:
                return True
        except (ValueError, AttributeError):
            pass
    return False
