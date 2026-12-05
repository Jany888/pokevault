"""Private purchase snapshots in Settings. Never writes inventory or card prices."""
import datetime as dt
import hashlib
import json
from decimal import Decimal, ROUND_HALF_UP

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, StrictBool, StrictInt
from sqlalchemy import func, update
from sqlalchemy.exc import IntegrityError

from models import Setting
from services import shopping_cart as cart
from services.catalogue_prices import PricingContext, money

PREFIX = "shopping_purchase:"


class PurchaseRequest(cart.CartBody):
    request_id: str = Field(pattern=r"^[a-f0-9]{32}$")
    available_only: StrictBool = False
    expected_total: Decimal | None = Field(None, ge=0, max_digits=20, decimal_places=2)
    expected_currency: str | None = Field(None, pattern=r"^[A-Z]{3}$")


class PurchasePriceEdit(BaseModel):
    model_config = ConfigDict(extra="forbid")
    revision: StrictInt = Field(ge=0)
    line_key: str = Field(min_length=1, max_length=1024)
    buy_price: Decimal = Field(ge=0, le=Decimal("999999999.9999"), max_digits=13, decimal_places=4)
    buy_currency: str = Field(pattern=r"^[A-Z]{3}$")


class PurchaseLineChange(BaseModel):
    model_config = ConfigDict(extra="forbid")
    revision: StrictInt = Field(ge=0)
    line_key: str = Field(min_length=1, max_length=1024)


class PurchaseQuantityEdit(PurchaseLineChange):
    quantity: StrictInt = Field(ge=1, le=99)


def _key(user_id, purchase_id):
    return f"{PREFIX}{user_id}:{purchase_id}"


def _read(db, user_id, purchase_id):
    row = db.get(Setting, _key(user_id, purchase_id))
    if row is None:
        raise HTTPException(404, "Purchase not found")
    value = json.loads(row.value)
    if value.get("deleted"):
        raise HTTPException(404, "Purchase not found")
    return row, value


def _precise(pricing, quote):
    if not quote or quote["amount"] is None:
        raise HTTPException(422, "Enter a buy price for every card without a usable estimate before saving the purchase")
    return Decimal(str(pricing.exact.get(id(quote), (None, quote))[1]["amount"]))


def _total(items, name):
    return str(money(sum((Decimal(item[name]) * item["quantity"] for item in items if item.get(name) is not None), Decimal(0))))


def _view(db, value, *, details=True, pricing=None):
    pricing = pricing or PricingContext(db)
    currency = value["currency"]
    result = {key: value[key] for key in ("id", "created_at", "updated_at", "revision", "currency", "buy_percent", "quantity", "total_amount", "market_amount", "available_only")}
    result["paid_quote"] = pricing.quote((Decimal(value["total_amount"]), currency, "Purchase cost"))
    result["market_quote"] = pricing.quote((Decimal(value["market_amount"]), currency, "Market value at purchase"))
    result["market_unpriced_quantity"] = value.get("market_unpriced_quantity", 0)
    if details:
        result["items"] = []
        for item in value["items"]:
            result["items"].append({**item,
                "buy_price": format(Decimal(item["paid_unit"]).quantize(Decimal('0.0001'), rounding=ROUND_HALF_UP).normalize(), 'f'), "buy_currency": currency,
                "buy_price_quote": pricing.quote((Decimal(item["paid_unit"]), currency, "Purchase cost per card")),
                "price_quote": pricing.quote((Decimal(item["market_unit"]), currency, "Market price at purchase")) if item["market_unit"] is not None else None})
    return result


def create(db, user_id, body):
    identity = _key(user_id, body.request_id)
    signature = hashlib.sha256(json.dumps(body.model_dump(mode="json", exclude={"request_id"}), sort_keys=True).encode()).hexdigest()
    existing = db.get(Setting, identity)
    if existing:
        saved = json.loads(existing.value)
        if saved.get("deleted"):
            raise HTTPException(409, "This purchase was deleted; start a new confirmation to record another purchase")
        if saved["request_signature"] != signature:
            raise HTTPException(409, "This purchase request was already used; reopen the confirmation")
        return _view(db, saved)
    selected = [item.model_copy(update={'quantity': item.available_quantity}) if body.available_only else item
                for item in body.items if not body.available_only or item.available_quantity > 0]
    if not selected:
        raise HTTPException(422, "Choose at least one card to record as purchased")
    quoted = cart.quote(db, selected, strict=True, buy_percent=body.buy_percent)
    pricing = PricingContext(db, currency=quoted["currency"])
    items = []
    for row in quoted["items"]:
        market = row.get("price_quote")
        market_native = pricing.quote((Decimal(str(market["source_amount"])), market["source_currency"], "Market at purchase")) if market else None
        market_unit = _precise(pricing, market_native) if market_native and market_native["amount"] is not None else None
        if row["buy_price"] is not None:
            paid_unit = _precise(pricing, pricing.quote((Decimal(row["buy_price"]), row["buy_currency"], "Purchase cost")))
        elif market_unit is not None:
            paid_unit = market_unit * Decimal(body.buy_percent) / 100
        else:
            raise HTTPException(422, "Enter a buy price for cards without a usable estimate")
        card = row["card"]
        items.append({"line_key": row["key"], "card": {key: card.get(key) for key in ("id", "name", "lang", "number", "set_ref", "images_small", "images_large")},
                      "variant": row["variant"], "variant_key": row["variant_key"], "variant_id": row.get("variant_id"),
                      "quantity": row["quantity"], "kind": row["kind"], "company": row["company"], "grade": row["grade"], "special": row["special"],
                      "market_unit": str(market_unit) if market_unit is not None else None,
                      "paid_unit": str(paid_unit), "estimated": row["buy_price"] is None})
    now = dt.datetime.now(dt.timezone.utc).isoformat()
    value = {"id": body.request_id, "request_signature": signature, "created_at": now, "updated_at": now, "revision": 0,
             "currency": pricing.currency, "buy_percent": body.buy_percent, "available_only": body.available_only,
             "items": items, "quantity": sum(item["quantity"] for item in items),
             "total_amount": _total(items, "paid_unit"), "market_amount": _total(items, "market_unit"),
             "market_unpriced_quantity": sum(item["quantity"] for item in items if item["market_unit"] is None)}
    if body.expected_total is not None and (body.expected_currency != value["currency"] or body.expected_total != Decimal(value["total_amount"])):
        raise HTTPException(409, "The estimate changed; review the updated total and confirm again")
    db.add(Setting(key=identity, value=json.dumps(value)))
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        return create(db, user_id, body)
    return _view(db, value)


def listing(db, user_id, *, page=1, page_size=20):
    query = db.query(Setting).filter(Setting.key.startswith(f"{PREFIX}{user_id}:", autoescape=True), func.coalesce(func.json_extract(Setting.value, "$.deleted"), 0) == 0)
    total = query.count()
    records = query.order_by(func.json_extract(Setting.value, "$.created_at").desc(), Setting.key.desc()).offset((page - 1) * page_size).limit(page_size).all()
    pricing = PricingContext(db)
    return {"purchases": [_view(db, json.loads(row.value), details=False, pricing=pricing) for row in records], "total": total, "page": page, "page_size": page_size}


def detail(db, user_id, purchase_id):
    return _view(db, _read(db, user_id, purchase_id)[1])


def edit_price(db, user_id, purchase_id, body):
    row, value = _read(db, user_id, purchase_id)
    original = row.value
    if value["revision"] != body.revision:
        raise HTTPException(409, "The purchase changed in another window; reload and try again")
    item = next((item for item in value["items"] if item["line_key"] == body.line_key), None)
    if item is None:
        raise HTTPException(404, "Purchase card not found")
    pricing = PricingContext(db, currency=value["currency"])
    paid = _precise(pricing, pricing.quote((body.buy_price, body.buy_currency, "Edited purchase cost")))
    item.update(paid_unit=str(paid), estimated=False)
    _recalculate(value)
    _persist(db, row.key, original, value)
    return _view(db, value)


def _recalculate(value):
    value.update(total_amount=_total(value["items"], "paid_unit"), market_amount=_total(value["items"], "market_unit"),
                 quantity=sum(item["quantity"] for item in value["items"]),
                 market_unpriced_quantity=sum(item["quantity"] for item in value["items"] if item["market_unit"] is None),
                 revision=value["revision"] + 1, updated_at=dt.datetime.now(dt.timezone.utc).isoformat())


def _persist(db, record_key, original, value):
    changed = db.execute(update(Setting).where(Setting.key == record_key, Setting.value == original).values(value=json.dumps(value)).execution_options(synchronize_session=False)).rowcount
    if changed != 1:
        db.rollback()
        raise HTTPException(409, "The purchase changed in another window; reload and try again")
    db.commit()


def _editable(db, user_id, purchase_id, revision):
    row, value = _read(db, user_id, purchase_id)
    if value["revision"] != revision:
        raise HTTPException(409, "The purchase changed in another window; reload and review it again")
    return row.key, row.value, value


def _delete(db, record_key, original, value):
    # Retain only an idempotency receipt so a delayed Buy retry cannot resurrect it.
    receipt = {key: value[key] for key in ("id", "created_at", "request_signature")}
    receipt.update(deleted=True, revision=value["revision"] + 1, updated_at=dt.datetime.now(dt.timezone.utc).isoformat())
    _persist(db, record_key, original, receipt)
    return {"deleted": True, "id": value["id"]}


def delete_purchase(db, user_id, purchase_id, revision):
    return _delete(db, *_editable(db, user_id, purchase_id, revision))


def delete_line(db, user_id, purchase_id, body):
    record_key, original, value = _editable(db, user_id, purchase_id, body.revision)
    remaining = [item for item in value["items"] if item["line_key"] != body.line_key]
    if len(remaining) == len(value["items"]):
        raise HTTPException(404, "Purchase card not found")
    if not remaining:
        return _delete(db, record_key, original, value)
    value["items"] = remaining
    _recalculate(value)
    _persist(db, record_key, original, value)
    return {"deleted": False, "purchase": _view(db, value)}


def edit_quantity(db, user_id, purchase_id, body):
    record_key, original, value = _editable(db, user_id, purchase_id, body.revision)
    item = next((item for item in value["items"] if item["line_key"] == body.line_key), None)
    if item is None:
        raise HTTPException(404, "Purchase card not found")
    item["quantity"] = body.quantity
    _recalculate(value)
    _persist(db, record_key, original, value)
    return _view(db, value)
