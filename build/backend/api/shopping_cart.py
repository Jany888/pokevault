from fastapi import APIRouter, Depends, Query, Request, Response

from api.auth import get_current_user, get_optional_user
from database import get_db
from models import Card
from services import shopping_cart as cart
from services.catalogue_ordering import order_cards_by_release
from services.request_limits import limiter
from services import cart_purchases as purchases
from pydantic import BaseModel, Field, ValidationError
from decimal import Decimal
from typing import Literal

router = APIRouter()


class SelectionCard(BaseModel):
    card_id: str = Field(min_length=1, max_length=255)
    variant_key: str | None = Field(None, max_length=100)
    kind: Literal['raw', 'graded'] = 'raw'
    company: Literal['PSA', 'CGC', 'ACE', 'BGS', 'SGC', 'TAG'] = 'PSA'
    grade: Decimal = Field(Decimal('10'), ge=1, le=10, multiple_of=Decimal('0.5'))
    special: Literal['standard', 'pristine', 'black'] = 'standard'


class SelectionCards(BaseModel):
    items: list[SelectionCard] = Field(min_length=1, max_length=200)


@router.post('/resolve-selection')
def resolve_selection(body: SelectionCards, db=Depends(get_db)):
    from fastapi import HTTPException
    from sqlalchemy.orm import joinedload, selectinload
    from services.checklists import confirmed_variant_definitions
    cards = {card.id: card for card in cart.public_cards(db).options(joinedload(Card.set_ref), selectinload(Card.checklist_variants)).filter(
        Card.id.in_({item.card_id for item in body.items})).all()}
    if len(cards) != len({item.card_id for item in body.items}):
        raise HTTPException(404, 'A selected card is unavailable in the public catalogue')
    # Resolve identities only: variant_options also computes prices, which can
    # trigger exchange-rate work and is unnecessary before the cart quote.
    options = {}
    for key, card in cards.items():
        stored = {variant.normalized_name for variant in card.checklist_variants}
        keys = [row['key'] for row in confirmed_variant_definitions(card) if row['key'] not in stored] if not card.official_variants_locked else []
        keys.extend(variant.normalized_name for variant in card.checklist_variants if not variant.is_custom)
        options[key] = keys
    result = []
    for item in body.items:
        variants = options[item.card_id]
        variant = item.variant_key if item.variant_key in variants else None
        if not item.variant_key:
            variant = next(iter(variants), None)
        if not variant:
            raise HTTPException(422, 'A selected card has no matching confirmed official variant')
        try:
            result.append(cart.CartItem(**{**item.model_dump(), 'variant_key': variant, 'quantity': 1}).model_dump(mode='json'))
        except ValidationError:
            raise HTTPException(422, 'Invalid grading condition') from None
    return {'items': result}


@router.get("/purchases")
def purchase_history(response: Response, page: int = Query(1, ge=1), page_size: int = Query(20, ge=1, le=50), db=Depends(get_db), user=Depends(get_current_user)):
    response.headers["Cache-Control"] = "no-store"
    return purchases.listing(db, user.id, page=page, page_size=page_size)


@router.post("/purchases")
def record_purchase(body: purchases.PurchaseRequest, db=Depends(get_db), user=Depends(get_current_user)):
    return purchases.create(db, user.id, body)


@router.get("/purchases/{purchase_id}")
def purchase_detail(purchase_id: str, response: Response, db=Depends(get_db), user=Depends(get_current_user)):
    response.headers["Cache-Control"] = "no-store"
    return purchases.detail(db, user.id, purchase_id)


@router.patch("/purchases/{purchase_id}/price")
def edit_purchase_price(purchase_id: str, body: purchases.PurchasePriceEdit, db=Depends(get_db), user=Depends(get_current_user)):
    return purchases.edit_price(db, user.id, purchase_id, body)


@router.patch("/purchases/{purchase_id}/items")
def edit_purchase_quantity(purchase_id: str, body: purchases.PurchaseQuantityEdit, db=Depends(get_db), user=Depends(get_current_user)):
    return purchases.edit_quantity(db, user.id, purchase_id, body)


@router.delete("/purchases/{purchase_id}/items")
def remove_purchase_card(purchase_id: str, body: purchases.PurchaseLineChange, db=Depends(get_db), user=Depends(get_current_user)):
    return purchases.delete_line(db, user.id, purchase_id, body)


@router.delete("/purchases/{purchase_id}")
def remove_purchase(purchase_id: str, revision: int = Query(..., ge=0), db=Depends(get_db), user=Depends(get_current_user)):
    return purchases.delete_purchase(db, user.id, purchase_id, revision)


@router.get("")
def get_cart(response: Response, db=Depends(get_db), user=Depends(get_current_user)):
    response.headers["Cache-Control"] = "no-store"
    return cart.admin_cart(db, user.id)


@router.put("")
def save_cart(body: cart.CartSave, db=Depends(get_db), user=Depends(get_current_user)):
    return cart.save_admin(db, user.id, body)


@router.get("/catalogue")
def catalogue(response: Response, q: str = Query("", max_length=255), lang: str = "en", set_id: str | None = None,
              page: int = Query(1, ge=1), sort: str = "release_desc", page_size: int = Query(24, ge=1, le=100),
              db=Depends(get_db), current_user=Depends(get_optional_user)):
    from sqlalchemy import or_
    from sqlalchemy.orm import joinedload, selectinload
    from models import Set
    query = cart.public_cards(db)
    collection_set = None
    if lang != "all":
        query = query.filter(Card.lang == lang)
    if q.strip():
        term = '%' + q.strip() + '%'
        query = query.filter(or_(Card.name.ilike(term), Card.number.ilike(term), Card.id.ilike(term)))
    if set_id:
        from services.catalogue_membership import set_card_filter
        collection_set = db.get(Set, set_id)
        query = query.filter(set_card_filter(db, collection_set)) if collection_set else query.filter(False)
    total = query.count()
    if sort.startswith('price_'):
        from services.catalogue_price_ordering import price_sorted_page
        from services.catalogue_prices import PricingContext
        ids = price_sorted_page(db, query, PricingContext(db), page=page, page_size=page_size, descending=sort == 'price_desc', public=True, collection_set=collection_set)
        cards = query.filter(Card.id.in_(ids)).options(selectinload(Card.checklist_variants), joinedload(Card.set_ref)).all() if ids else []
        positions = {key: index for index, key in enumerate(ids)}
        cards.sort(key=lambda card: positions[card.id])
    elif sort.startswith("number_"):
        from services.catalogue_ordering import card_number_order
        query = query.order_by(card_number_order(db, descending=sort == "number_desc"), Card.id)
    else:
        query = order_cards_by_release(query, db, descending=sort != "release_asc")
    if not sort.startswith('price_'):
        cards = query.options(selectinload(Card.checklist_variants), joinedload(Card.set_ref)).offset((page - 1) * page_size).limit(page_size).all()
    from api.auth import get_admin
    from services.card_availability import annotate_availability
    payloads = [cart.card_options(db, card, collection_set=collection_set) for card in cards]
    is_admin = current_user is not None and current_user.role == "admin"
    annotate_availability(db, payloads, get_admin(db).id, public=not is_admin)
    response.headers["Cache-Control"] = "no-store"
    return {"cards": payloads, "total": total, "page": page, "page_size": page_size}


@router.get("/cards/{card_id}")
def card_details(card_id: str, response: Response, variant_hint: str | None = Query(None, max_length=100),
                 db=Depends(get_db), current_user=Depends(get_optional_user)):
    response.headers["Cache-Control"] = "no-store"
    card = cart.get_card(db, card_id)
    payload = cart.card_options(db, card, include_details=True)
    from api.auth import get_admin
    from services.card_availability import annotate_availability
    is_admin = current_user is not None and current_user.role == "admin"
    annotate_availability(db, [payload], get_admin(db).id, public=not is_admin)
    if variant_hint:
        from services.pricecharting_prices import resolve_name
        name = resolve_name(card, variant_hint)
        matches = [option for option in payload['variants'] if option['key'] == variant_hint or option['name'].casefold() == name.casefold()]
        if len(matches) == 1:
            payload['selected_variant_key'] = matches[0]['key']
    return payload


@router.post("/quote")
def price_quote(body: cart.CartBody, response: Response, db=Depends(get_db)):
    response.headers["Cache-Control"] = "no-store"
    return cart.quote(db, body.items, buy_percent=body.buy_percent)


@router.post("/shares")
@limiter.limit("10/minute")
def share_cart(request: Request, body: cart.CartShare, db=Depends(get_db), user=Depends(get_optional_user)):
    return cart.share(db, body, permanent=user is not None, creator=user)


@router.get("/shares/{token}")
def get_shared_cart(token: str, response: Response, db=Depends(get_db)):
    response.headers["Cache-Control"] = "no-store"
    return cart.shared_cart(db, token)


@router.put('/shares/{token}')
@limiter.limit('120/minute')
def update_shared_cart(token: str, request: Request, response: Response, body: cart.CartSave, db=Depends(get_db)):
    response.headers['Cache-Control'] = 'no-store'
    return cart.save_shared(db, token, body)


@router.get('/shared-history')
def shared_history(response: Response, page: int = Query(1, ge=1), page_size: int = Query(20, ge=1, le=50),
                   sort: Literal['newest', 'oldest', 'creator_asc', 'creator_desc'] = 'newest',
                   creator: Literal['all', 'admin', 'guest'] = 'all', db=Depends(get_db), user=Depends(get_current_user)):
    response.headers['Cache-Control'] = 'no-store'
    return cart.share_history(db, page=page, page_size=page_size, sort=sort, creator=creator)


@router.get('/shared-history/{token}')
def shared_history_detail(token: str, response: Response, db=Depends(get_db), user=Depends(get_current_user)):
    response.headers['Cache-Control'] = 'no-store'
    return cart.share_detail(db, token)


@router.delete('/shared-history/{token}')
def delete_shared_history(token: str, db=Depends(get_db), user=Depends(get_current_user)):
    return cart.delete_share(db, token)
