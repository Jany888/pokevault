"""Shopping lists and share snapshots in existing Settings records; no inventory writes."""

import datetime as dt
import json
import logging
import secrets
from decimal import Decimal
from typing import Literal

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, StrictBool, model_validator
from sqlalchemy import case, func, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import joinedload, selectinload

from models import Card, Setting
from services.card_image_overrides import annotate_image_overrides
from services.card_visibility import get_configured_display_languages
from services.digital_sets import digital_sets_enabled
from services.catalogue_prices import PricingContext
from services.checklists import card_payload, variant_options
from services import pricecharting_prices as pc

MAX_ITEMS = 200
SHARE_PREFIX = "shopping_cart_share:"
EXPIRY_PREFIX = "shopping_cart_expiry:"
ADMIN_PREFIX = "shopping_cart_admin:"
GUEST_SHARE_DAYS = 7


class CartItem(BaseModel):
    model_config = ConfigDict(extra="forbid")
    card_id: str = Field(min_length=1, max_length=255)
    variant_key: str = Field(min_length=1, max_length=100)
    quantity: int = Field(1, ge=1, le=99, strict=True)
    kind: Literal["raw", "graded"] = "raw"
    company: Literal["PSA", "CGC", "ACE", "BGS", "SGC", "TAG"] = "PSA"
    grade: Decimal = Field(Decimal("10"), ge=1, le=10, multiple_of=Decimal("0.5"))
    special: Literal["standard", "pristine", "black"] = "standard"
    available: bool = False
    available_quantity: int | None = Field(None, ge=0, le=99, strict=True)
    buy_price: Decimal | None = Field(None, ge=0, le=Decimal("999999999.9999"), max_digits=13, decimal_places=4)
    buy_currency: str | None = Field(None, pattern=r"^[A-Z]{3}$")

    @model_validator(mode="after")
    def validate_condition(self):
        if self.available_quantity is None:
            self.available_quantity = self.quantity if self.available else 0
        if self.available_quantity > self.quantity:
            raise ValueError('Available copies cannot exceed the requested quantity')
        self.available = self.available_quantity > 0
        if self.buy_price is None:
            self.buy_currency = None
        elif self.buy_currency is None:
            raise ValueError("Choose the currency for the cart buy price")
        if self.kind == "raw":
            self.company, self.grade, self.special = "PSA", Decimal("10"), "standard"
        elif self.special != "standard" and (self.grade != 10 or self.company != {"pristine": "CGC", "black": "BGS"}[self.special]):
            raise ValueError("Pristine is CGC 10 only; Black Label is BGS 10 only")
        return self


class CartBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    items: list[CartItem] = Field(default_factory=list, max_length=MAX_ITEMS)
    buy_percent: Literal[70, 75, 80, 85, 90, 95, 100] = 100


class CartSave(CartBody):
    revision: int = Field(ge=0, strict=True)


class CartShare(CartBody):
    editable: StrictBool = False
    availability_mode: Literal['device', 'shared'] = 'device'


def key(item):
    item = item if isinstance(item, CartItem) else CartItem.model_validate(item)
    return json.dumps([item.card_id, item.variant_key, item.kind, item.company,
                       format(item.grade.normalize(), "f"), item.special], ensure_ascii=False, separators=(",", ":"))


def normalized(items):
    result = {}
    for item in items:
        identity = key(item)
        data = item.model_dump(mode="json")
        data["grade"] = format(item.grade.normalize(), "f")
        if identity in result:
            data["quantity"] += result[identity]["quantity"]
            data["available_quantity"] += result[identity]["available_quantity"]
            data["available"] |= result[identity]["available"]
            if data["buy_price"] is None:
                data["buy_price"] = result[identity]["buy_price"]
                data["buy_currency"] = result[identity]["buy_currency"]
            if data["quantity"] > 99:
                raise HTTPException(422, "A cart line can contain at most 99 copies")
        result[identity] = data
    return list(result.values())


def public_cards(db):
    # Carts expose catalogue data, never private/custom cards or inventory.
    return db.query(Card).filter(Card.is_custom.is_(False), Card.lang.in_(get_configured_display_languages(db)), True if digital_sets_enabled(db) else Card.is_digital.is_not(True))


def get_card(db, card_id):
    card = public_cards(db).options(selectinload(Card.checklist_variants), joinedload(Card.set_ref)).filter(Card.id == card_id).first()
    if not card:
        raise HTTPException(404, "Card is not available in the public catalogue")
    return card


def card_options(db, card, *, include_details=False, collection_set=None):
    pricing = PricingContext(db)
    payload = card_payload(card, pricing, include_details=include_details)
    payload["variants"] = [option for option in variant_options(card, pricing=pricing, collection_set=collection_set) if not option["is_custom"]]
    return annotate_image_overrides(db, [payload])[0]


def quote(db, items, *, strict=False, buy_percent=100):
    pricing = PricingContext(db)
    requested = normalized(items)
    ids = [item["card_id"] for item in requested]
    cards = {card.id: card for card in public_cards(db).options(selectinload(Card.checklist_variants), joinedload(Card.set_ref)).filter(Card.id.in_(ids)).all()}
    rows = []
    for data in requested:
        buy_quote = pricing.quote((Decimal(data["buy_price"]), data["buy_currency"], "Cart buy price")) if data["buy_price"] is not None else None
        buy_values = {"buy_price_quote": buy_quote, "buy_total_quote": _buy_total(pricing, [{**data, "buy_price_quote": buy_quote}])}
        card = cards.get(data["card_id"])
        options = [option for option in variant_options(card, pricing=pricing) if not option["is_custom"]] if card else []
        option = next((option for option in options if option["key"] == data["variant_key"]), None)
        if not option:
            if strict:
                raise HTTPException(422, "Choose an available catalogue card and confirmed official variant")
            rows.append({**data, **buy_values, "key": key(data), "card": None, "price_quote": None, "error": "Card or variant is no longer available"})
            continue
        value = pricing.definition(card, {'name': option['name'], 'definition': option.get('details'), 'pricing': None}) if data["kind"] == "raw" else pricing.graded(card, option["name"], data["company"], data["grade"], data["special"])
        rows.append({**data, **buy_values, "key": key(data), "card": card_payload(card, pricing), "variant": option["name"],
                     "variant_id": option.get("variant_id"), "price_quote": value,
                     "purchase_price_quote": buy_quote if data["buy_price"] is not None else pricing.total([(value, 1)], percentage=buy_percent) if value and value["amount"] is not None else None,
                     "total_value_quote": pricing.total([(value, data["quantity"])])})
    annotate_image_overrides(db, [row for row in rows if row.get("card")])
    available_rows = [{**row, 'quantity': row['available_quantity']} for row in rows if row['available_quantity'] > 0]
    return {"items": rows, "currency": pricing.currency,
            "buy_percent": buy_percent,
            "buy_at_quote": pricing.total([(row["price_quote"], row["quantity"]) for row in rows], percentage=buy_percent),
            "available_buy_at_quote": pricing.total([(row["price_quote"], row["quantity"]) for row in available_rows], percentage=buy_percent),
            "total_quote": pricing.total([(row["price_quote"], row["quantity"]) for row in rows]),
            "available_quote": pricing.total([(row["price_quote"], row["quantity"]) for row in available_rows]),
            "buy_total_quote": _buy_total(pricing, rows),
            "available_buy_quote": _buy_total(pricing, available_rows),
            "purchase_total_quote": purchase_total(pricing, rows, buy_percent),
            "available_purchase_quote": purchase_total(pricing, available_rows, buy_percent),
            "purchase_unpriced_quantity": sum(row["quantity"] for row in rows if not (row["buy_price_quote"] if row["buy_price"] is not None else row.get("price_quote")) or (row["buy_price_quote"] if row["buy_price"] is not None else row["price_quote"])["amount"] is None),
            "buy_unset_quantity": sum(row["quantity"] for row in rows if row["buy_price"] is None),
            "buy_unconverted_quantity": sum(row["quantity"] for row in rows if row["buy_price"] is not None and row["buy_price_quote"]["amount"] is None),
            "unpriced_quantity": sum(row["quantity"] for row in rows if not row.get("price_quote") or row["price_quote"].get("amount") is None)}


def purchase_total(pricing, rows, percentage):
    if not rows:
        return None
    manual = pricing.total([(row["buy_price_quote"], row["quantity"]) for row in rows if row["buy_price"] is not None])
    automatic = pricing.total([(row.get("price_quote"), row["quantity"]) for row in rows if row["buy_price"] is None], percentage=percentage)
    total = pricing.total([(manual, 1), (automatic, 1)])
    sources = [row["buy_price_quote"] if row["buy_price"] is not None else row.get("price_quote") for row in rows]
    for value, quotes in [(total, sources), (total.get("eur_quote"), [quote.get("eur_quote") if quote else None for quote in sources])]:
        if value is not None and not any(quote and quote["amount"] is not None for quote in quotes):
            value.update(amount=None, bank_buy=None, bank_sell=None, unavailable_reason="Enter a buy price for cards without a usable estimate")
    return total


def _buy_total(pricing, rows):
    if not any(row["buy_price"] is not None for row in rows):
        return None
    quotes = [(row["buy_price_quote"], row["quantity"]) for row in rows]
    total = pricing.total(quotes)
    # A failed conversion must not look like a free purchase. EUR can still work.
    for value, source in [(total, [quote for quote, quantity in quotes]),
                          (total.get("eur_quote"), [quote.get("eur_quote") if quote else None for quote, quantity in quotes])]:
        if value is not None and not any(quote and quote["amount"] is not None for quote in source):
            value.update(amount=None, bank_buy=None, bank_sell=None, unavailable_reason="SLSP conversion unavailable")
    return total


def persistent_items(items):
    """Found-at-shop marks are device-local, including for older clients."""
    values = [CartItem.model_validate(item) if isinstance(item, dict) else item for item in items]
    return [{**item, 'available': False, 'available_quantity': 0} for item in normalized(values)]


def admin_cart(db, user_id):
    value = pc.read(db, ADMIN_PREFIX + str(user_id), {"items": [], "revision": 0})
    return {**value, 'items': persistent_items(value.get('items', [])), 'buy_percent': value.get('buy_percent', 100)}


def save_admin(db, user_id, body):
    # Compare-and-swap prevents stale tabs overwriting a newer saved cart.
    cart_key = ADMIN_PREFIX + str(user_id)
    stored = db.get(Setting, cart_key)
    current = json.loads(stored.value) if stored else {"items": [], "revision": 0}
    if current["revision"] != body.revision:
        raise HTTPException(409, "The saved cart changed in another window; reload and try again")
    buy_percent = body.buy_percent if 'buy_percent' in body.model_fields_set else current.get('buy_percent', 100)
    quote(db, body.items, strict=True, buy_percent=buy_percent)
    result = {"items": persistent_items(body.items), "revision": body.revision + 1, "buy_percent": buy_percent}
    encoded = json.dumps(result)
    try:
        if stored:
            changed = db.execute(update(Setting).where(Setting.key == cart_key, Setting.value == stored.value).values(value=encoded).execution_options(synchronize_session=False)).rowcount
            if changed != 1:
                db.rollback()
                raise HTTPException(409, "The saved cart changed in another window; reload and try again")
        else:
            db.add(Setting(key=cart_key, value=encoded))
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(409, "The saved cart changed in another window; reload and try again") from None
    return result


def share(db, body, *, permanent=False, creator=None):
    editable = bool(getattr(body, 'editable', False))
    availability_mode = getattr(body, 'availability_mode', 'device') if editable else 'device'
    if not body.items and not editable:
        raise HTTPException(422, "Add at least one card before creating a QR code")
    quote(db, body.items, strict=True, buy_percent=body.buy_percent)
    now = dt.datetime.now(dt.timezone.utc)
    expires = None if permanent else now + dt.timedelta(days=GUEST_SHARE_DAYS)
    purge_expired(db, now=now)
    token = secrets.token_urlsafe(24)
    value = {"items": persistent_items(body.items), "buy_percent": body.buy_percent, "created_at": now.isoformat(), "expires_at": expires.isoformat() if expires else None}
    value.update(editable=editable, availability_mode=availability_mode, revision=0, updated_at=now.isoformat())
    if editable and availability_mode == 'shared':
        value['items'] = normalized(body.items)
    value['creator'] = {'type': 'admin' if permanent else 'guest',
                        'name': creator.username if creator else ('Admin' if permanent else 'Guest'),
                        'user_id': creator.id if creator else None}
    pc.write(db, SHARE_PREFIX + token, value)
    if expires:
        db.add(Setting(key=EXPIRY_PREFIX + f"{int(expires.timestamp()):010d}:" + token, value=token))
    db.commit()
    logging.getLogger(__name__).debug('Shared cart created: creator=%s entries=%d permanent=%s', value['creator']['type'], len(body.items), permanent)
    return {'token': token, 'expires_at': value['expires_at'], 'created_at': value['created_at'], 'editable': editable,
            'availability_mode': availability_mode, 'creator_type': value['creator']['type']}


def shared_cart(db, token):
    value = pc.read(db, SHARE_PREFIX + token, {})
    if not value or value.get("expires_at") and pc.checked_time(value["expires_at"]) <= dt.datetime.now(dt.timezone.utc):
        raise HTTPException(404, "This cart link is unavailable or has expired")
    # Account identifiers and creator names belong only in the admin history.
    editable = value.get('editable') is True
    shared_availability = editable and value.get('availability_mode') == 'shared'
    return {'items': normalized([CartItem.model_validate(item) for item in value.get('items', [])]) if shared_availability else persistent_items(value.get('items', [])), 'buy_percent': value.get('buy_percent', 100),
            'created_at': value.get('created_at'), 'expires_at': value.get('expires_at'), 'updated_at': value.get('updated_at'),
            'editable': editable, 'availability_mode': 'shared' if shared_availability else 'device', 'revision': value.get('revision', 0),
            'creator_type': (value.get('creator') or {}).get('type') or ('guest' if value.get('expires_at') else 'admin')}


def save_shared(db, token, body):
    current = shared_cart(db, token)
    if not current['editable']:
        raise HTTPException(403, 'This cart is a read-only snapshot')
    if current['revision'] != body.revision:
        raise HTTPException(409, 'This shared cart changed in another window; reload and try again')
    stored = db.get(Setting, SHARE_PREFIX + token)
    encoded_before = stored.value
    value = json.loads(encoded_before)
    percent = body.buy_percent if 'buy_percent' in body.model_fields_set else current['buy_percent']
    quote(db, body.items, strict=True, buy_percent=percent)
    if value.get('expires_at') and pc.checked_time(value['expires_at']) <= dt.datetime.now(dt.timezone.utc):
        raise HTTPException(404, "Cart doesn't exist")
    value.update(items=normalized(body.items) if current['availability_mode'] == 'shared' else persistent_items(body.items),
                 buy_percent=percent, revision=body.revision + 1, updated_at=dt.datetime.now(dt.timezone.utc).isoformat())
    changed = db.execute(update(Setting).where(Setting.key == SHARE_PREFIX + token, Setting.value == encoded_before).values(
        value=json.dumps(value)).execution_options(synchronize_session=False)).rowcount
    if changed != 1:
        db.rollback()
        raise HTTPException(409, 'This shared cart changed in another window; reload and try again')
    db.commit()
    db.expire_all()
    logging.getLogger(__name__).debug('Editable cart updated: revision=%d entries=%d', value['revision'], len(value['items']))
    return shared_cart(db, token)


def _share_summary(token, value, *, size=0):
    creator = value.get('creator') or {}
    role = creator.get('type') or ('guest' if value.get('expires_at') else 'admin')
    expires = pc.checked_time(value['expires_at']) if value.get('expires_at') else None
    items = value.get('items') or []
    return {'token': token, 'creator_type': role, 'creator_name': creator.get('name') or ('Guest' if role == 'guest' else 'Admin'),
            'created_at': value.get('created_at'), 'expires_at': value.get('expires_at'),
            'expired': bool(expires and expires <= dt.datetime.now(dt.timezone.utc)),
            'entry_count': len(items), 'quantity': sum(int(item.get('quantity', 1)) for item in items),
            'buy_percent': value.get('buy_percent', 100), 'storage_bytes': size,
            'creator_recorded': bool(creator), 'editable': value.get('editable') is True, 'updated_at': value.get('updated_at')}


def share_history(db, *, page=1, page_size=20, sort='newest', creator='all'):
    """Page stored snapshots without hydrating cards, images or pricing the catalogue."""
    document = case((func.json_valid(Setting.value) == 1, Setting.value), else_='{}')
    expires = func.json_extract(document, '$.expires_at')
    role = func.coalesce(func.json_extract(document, '$.creator.type'), case((expires.is_not(None), 'guest'), else_='admin'))
    name = func.lower(func.coalesce(func.json_extract(document, '$.creator.name'), case((role == 'guest', 'Guest'), else_='Admin')))
    created = func.coalesce(func.json_extract(document, '$.created_at'), '')
    query = db.query(Setting).filter(Setting.key.startswith(SHARE_PREFIX, autoescape=True), func.json_type(document) == 'object', func.json_type(document, '$.items') == 'array')
    if creator != 'all':
        query = query.filter(role == creator)
    total = query.count()
    ordering = {'newest': (created.desc(),), 'oldest': (created.asc(),),
                'creator_asc': (name.asc(), created.desc()), 'creator_desc': (name.desc(), created.desc())}[sort]
    rows = query.order_by(*ordering, Setting.key).offset((page - 1) * page_size).limit(page_size).all()
    logging.getLogger(__name__).debug('Shared cart history: page=%d creator=%s sort=%s total=%d', page, creator, sort, total)
    return {'carts': [_share_summary(row.key[len(SHARE_PREFIX):], json.loads(row.value), size=len(row.value.encode('utf-8'))) for row in rows],
            'total': total, 'page': page, 'page_size': page_size}


def share_detail(db, token):
    value = pc.read(db, SHARE_PREFIX + token, {})
    if not value:
        raise HTTPException(404, "Cart doesn't exist")
    items = [CartItem.model_validate(item) for item in persistent_items(value.get('items', []))]
    return {**_share_summary(token, value), **quote(db, items, buy_percent=value.get('buy_percent', 100))}


def delete_share(db, token):
    removed = db.query(Setting).filter(Setting.key == SHARE_PREFIX + token).delete(synchronize_session=False)
    if not removed:
        raise HTTPException(404, "Cart doesn't exist")
    db.query(Setting).filter(Setting.key.startswith(EXPIRY_PREFIX, autoescape=True), Setting.value == token).delete(synchronize_session=False)
    db.commit()
    logging.getLogger(__name__).debug('Shared cart deleted; snapshot and expiry index removed')
    return {'deleted': True}


def purge_expired(db, *, now=None):
    """Bounded expiry-index sweep; permanent admin records have no expiry key."""
    now = now or dt.datetime.now(dt.timezone.utc)
    cutoff = EXPIRY_PREFIX + f"{int(now.timestamp()):010d}:~"
    rows = db.query(Setting).filter(Setting.key.startswith(EXPIRY_PREFIX, autoescape=True), Setting.key <= cutoff).order_by(Setting.key).limit(200).all()
    for row in rows:
        db.query(Setting).filter(Setting.key == SHARE_PREFIX + row.value).delete(synchronize_session=False)
        db.delete(row)
    if rows:
        db.commit()
    return len(rows)
