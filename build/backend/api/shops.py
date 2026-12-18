"""External Cardmarket shops management, offer browsing, and refresh triggers."""

import datetime as dt
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import case, func, or_
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, joinedload

from api.auth import get_current_user, get_optional_user
from database import get_db
from models import Card, Shop, ShopOffer, User
from services.cardmarket_http import parse_cardmarket_offers_url
from services.shop_queries import (
    is_offer_new,
    query_all_shop_offers,
    query_shop_offers,
    shop_new_cutoff,
    shop_offer_facets,
    user_card_ownership_map,
)
from services.shop_sync import (
    ALLOWED_SHOP_ICONS,
    ensure_default_shops,
    normalize_shop_icon,
    rematch_shop_offers,
    unique_shop_slug,
)

router = APIRouter()


class ShopCreateBody(BaseModel):
    model_config = ConfigDict(extra='forbid')
    url: str = Field(..., min_length=1, max_length=500)
    name: str | None = Field(None, max_length=120)
    icon: str | None = Field('store', max_length=40)
    description: str | None = Field(None, max_length=1000)
    is_hidden: bool = False
    is_public: bool = False
    is_favorite: bool = False


class ShopUpdateBody(BaseModel):
    model_config = ConfigDict(extra='forbid')
    url: str | None = Field(None, min_length=1, max_length=500)
    name: str | None = Field(None, min_length=1, max_length=120)
    icon: str | None = Field(None, max_length=40)
    description: str | None = Field(None, max_length=1000)
    is_hidden: bool | None = None
    is_public: bool | None = None
    is_favorite: bool | None = None


def _offer_counts_map(db: Session, shops: list[Shop]) -> dict[int, dict]:
    shop_ids = [shop.id for shop in shops]
    if not shop_ids:
        return {}
    rows = (
        db.query(
            ShopOffer.shop_id,
            func.count(ShopOffer.id).label('total'),
            func.sum(case((ShopOffer.category == 'singles', 1), else_=0)).label('singles'),
            func.sum(case((ShopOffer.category != 'singles', 1), else_=0)).label('other'),
            func.sum(case((ShopOffer.card_id.isnot(None), 1), else_=0)).label('matched'),
            func.coalesce(func.sum(ShopOffer.quantity), 0).label('total_quantity'),
        )
        .filter(ShopOffer.shop_id.in_(shop_ids), ShopOffer.is_active.is_(True))
        .group_by(ShopOffer.shop_id)
        .all()
    )
    counts = {
        row.shop_id: {
            'total': int(row.total or 0),
            'singles': int(row.singles or 0),
            'other': int(row.other or 0),
            'matched': int(row.matched or 0),
            'new': 0,
            'total_quantity': int(row.total_quantity or 0),
        }
        for row in rows
    }
    for shop in shops:
        cutoff = shop_new_cutoff(shop)
        if cutoff is not None and shop.id in counts:
            counts[shop.id]['new'] = int(
                db.query(func.count(ShopOffer.id))
                .filter(
                    ShopOffer.shop_id == shop.id,
                    ShopOffer.is_active.is_(True),
                    ShopOffer.first_seen_at >= cutoff,
                )
                .scalar() or 0
            )
    return counts


def _iso(value: dt.datetime | None) -> str | None:
    if value is None:
        return None
    if value.tzinfo is None:
        return value.replace(tzinfo=dt.timezone.utc).isoformat()
    return value.astimezone(dt.timezone.utc).isoformat()


def serialize_shop(shop: Shop, counts: dict | None = None, *, is_admin: bool = False) -> dict:
    payload = {
        'id': shop.id,
        'name': shop.name,
        'slug': shop.slug,
        'provider': shop.provider,
        'url': shop.url,
        'seller_username': shop.seller_username,
        'icon': shop.icon or 'store',
        'description': shop.description or '',
        'is_hidden': bool(shop.is_hidden),
        'is_public': bool(shop.is_public),
        'is_favorite': bool(shop.is_favorite),
        'last_synced_at': _iso(shop.last_synced_at),
        'last_checked_at': _iso(shop.last_checked_at),
        'last_sync_status': shop.last_sync_status,
        'offer_counts': counts or {'total': 0, 'singles': 0, 'other': 0, 'matched': 0, 'new': 0, 'total_quantity': 0},
        'created_at': _iso(shop.created_at),
        'updated_at': _iso(shop.updated_at),
    }
    if is_admin:
        payload['last_sync_error'] = shop.last_sync_error
        payload['last_sync_counts'] = shop.last_sync_counts
    return payload


def _serialize_offer(
    offer: ShopOffer,
    *,
    new_cutoff: dt.datetime | None = None,
    ownership: dict | None = None,
    include_shop: bool = False,
) -> dict:
    card = offer.card
    card_data = None
    if card is not None:
        card_data = {
            'id': card.id,
            'name': card.name,
            'number': card.number,
            'set_id': card.set_id,
            'set_name': card.set_ref.name if card.set_ref else card.set_id,
            'rarity': card.rarity,
            'lang': card.lang,
            'images_small': card.images_small,
            'images_large': card.images_large,
        }
    payload = {
        'id': offer.id,
        'shop_id': offer.shop_id,
        'external_offer_key': offer.external_offer_key,
        'category': offer.category,
        'category_label': offer.category_label or ('Singles' if offer.category == 'singles' else 'Other'),
        'product_name': offer.product_name,
        'set_name': offer.set_name,
        'card_number': offer.card_number,
        'cardmarket_product_id': offer.cardmarket_product_id,
        'product_url': offer.product_url,
        'language': offer.language,
        'condition': offer.condition,
        'is_reverse_holo': bool(offer.is_reverse_holo),
        'is_foil': bool(offer.is_foil),
        'is_first_edition': bool(offer.is_first_edition),
        'is_signed': bool(offer.is_signed),
        'is_altered': bool(offer.is_altered),
        'comment': offer.comment,
        'price': offer.price,
        'currency': offer.currency,
        'quantity': offer.quantity,
        'card_id': offer.card_id,
        'variant_key': offer.variant_key,
        'match_confidence': offer.match_confidence,
        'is_active': bool(offer.is_active),
        'is_new': is_offer_new(offer, new_cutoff),
        'first_seen_at': _iso(offer.first_seen_at),
        'last_seen_at': _iso(offer.last_seen_at),
        'card': card_data,
        'ownership': ownership,
    }
    if include_shop and offer.shop is not None:
        payload['shop'] = {
            'id': offer.shop.id,
            'name': offer.shop.name,
            'icon': offer.shop.icon or 'store',
            'url': offer.shop.url,
            'seller_username': offer.shop.seller_username,
            'is_favorite': bool(offer.shop.is_favorite),
        }
    return payload


def _is_admin_user(user: User | None) -> bool:
    return user is not None and user.role == 'admin'


def _get_visible_shop(db: Session, shop_id: int, user: User | None) -> Shop:
    shop = db.get(Shop, shop_id)
    if shop is None:
        raise HTTPException(404, 'Shop not found')
    if not _is_admin_user(user) and not shop.is_public:
        raise HTTPException(404, 'Shop not found')
    return shop


@router.get('')
def list_shops(
    response: Response,
    active_only: bool = Query(False),
    db: Session = Depends(get_db),
    user: User | None = Depends(get_optional_user),
):
    response.headers['Cache-Control'] = 'no-store'
    ensure_default_shops(db)
    is_admin = user is not None and user.role == 'admin'
    query = db.query(Shop)
    if not is_admin:
        query = query.filter(Shop.is_public.is_(True))
    if active_only:
        query = query.filter(Shop.is_hidden.is_(False))
    shops = query.order_by(Shop.is_favorite.desc(), Shop.is_hidden.asc(), Shop.name.asc(), Shop.id.asc()).all()
    counts = _offer_counts_map(db, shops)
    payload = {
        'shops': [serialize_shop(shop, counts.get(shop.id), is_admin=is_admin) for shop in shops],
        'available_icons': sorted(ALLOWED_SHOP_ICONS),
    }
    if is_admin:
        from services.fetch_schedules import describe
        schedules = describe(db).get('schedules', [])
        payload['schedule'] = next((row for row in schedules if row['id'] == 'shop_offers'), None)
    return payload


@router.get('/offers')
def search_all_shop_offers(
    response: Response,
    category: Literal['all', 'singles', 'other'] = Query('all'),
    q: str = Query('', max_length=200),
    condition: str = Query('', max_length=100),
    language: str = Query('', max_length=100),
    min_price: float | None = Query(None, ge=0),
    max_price: float | None = Query(None, ge=0),
    matched_only: bool = Query(False),
    new_only: bool = Query(False),
    ownership: Literal['all', 'unowned', 'needed', 'owned'] = Query('all'),
    sort: Literal[
        'singles_first',
        'name_asc',
        'name_desc',
        'price_asc',
        'price_desc',
        'condition_best',
        'condition_worst',
        'quantity_desc',
        'newest',
    ] = Query('price_asc'),
    page: int = Query(1, ge=1),
    page_size: int = Query(36, ge=1, le=100),
    db: Session = Depends(get_db),
    user: User | None = Depends(get_optional_user),
):
    response.headers['Cache-Control'] = 'no-store'
    is_admin = _is_admin_user(user)
    effective_ownership = ownership if is_admin else 'all'
    owner_user_id = user.id if is_admin else None
    try:
        rows, total, cutoffs = query_all_shop_offers(
            db,
            category=category,
            q=q,
            condition=condition,
            language=language,
            min_price=min_price,
            max_price=max_price,
            matched_only=matched_only,
            new_only=new_only,
            ownership=effective_ownership,
            user_id=owner_user_id,
            public=not is_admin,
            sort=sort,
            page=page,
            page_size=page_size,
        )
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from None

    ownership_map = user_card_ownership_map(db, owner_user_id, [r.card_id for r in rows if r.card_id]) if is_admin else {}
    return {
        'offers': [
            _serialize_offer(
                row,
                new_cutoff=cutoffs.get(row.shop_id),
                ownership=ownership_map.get(row.card_id) if row.card_id else None,
                include_shop=True,
            )
            for row in rows
        ],
        'total': total,
        'page': page,
        'page_size': page_size,
    }


@router.get('/{shop_id}')
def get_shop(
    shop_id: int,
    response: Response,
    db: Session = Depends(get_db),
    user: User | None = Depends(get_optional_user),
):
    response.headers['Cache-Control'] = 'no-store'
    shop = _get_visible_shop(db, shop_id, user)
    is_admin = user is not None and user.role == 'admin'
    counts = _offer_counts_map(db, [shop]).get(shop.id)
    return serialize_shop(shop, counts, is_admin=is_admin)


@router.post('', status_code=201)
def create_shop(
    body: ShopCreateBody,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    try:
        parsed = parse_cardmarket_offers_url(body.url)
        icon = normalize_shop_icon(body.icon) or 'store'
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from None

    name = (body.name or '').strip() or parsed['seller_username']
    description = (body.description or '').strip() or None
    shop = Shop(
        name=name,
        slug=unique_shop_slug(db, name),
        provider='cardmarket',
        url=parsed['canonical_url'],
        seller_username=parsed['seller_username'],
        icon=icon,
        description=description,
        is_hidden=bool(body.is_hidden),
        is_public=bool(body.is_public),
        is_favorite=bool(body.is_favorite),
    )
    db.add(shop)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(409, 'A shop with this Cardmarket URL already exists') from None
    db.refresh(shop)
    return serialize_shop(shop, is_admin=True)


@router.patch('/{shop_id}')
def update_shop(
    shop_id: int,
    body: ShopUpdateBody,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    shop = db.get(Shop, shop_id)
    if shop is None:
        raise HTTPException(404, 'Shop not found')
    fields = body.model_fields_set
    if 'url' in fields and body.url is not None:
        try:
            parsed = parse_cardmarket_offers_url(body.url)
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from None
        shop.url = parsed['canonical_url']
        shop.seller_username = parsed['seller_username']
    if 'name' in fields and body.name is not None:
        cleaned = body.name.strip()
        if not cleaned:
            raise HTTPException(422, 'Shop name cannot be empty')
        shop.name = cleaned
        shop.slug = unique_shop_slug(db, cleaned, exclude_id=shop.id)
    if 'icon' in fields:
        try:
            shop.icon = normalize_shop_icon(body.icon) or 'store'
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from None
    if 'description' in fields:
        shop.description = (body.description or '').strip() or None
    if 'is_hidden' in fields and body.is_hidden is not None:
        shop.is_hidden = bool(body.is_hidden)
    if 'is_public' in fields and body.is_public is not None:
        shop.is_public = bool(body.is_public)
    if 'is_favorite' in fields and body.is_favorite is not None:
        shop.is_favorite = bool(body.is_favorite)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(409, 'A shop with this Cardmarket URL already exists') from None
    db.refresh(shop)
    counts = _offer_counts_map(db, [shop]).get(shop.id)
    return serialize_shop(shop, counts, is_admin=True)


@router.delete('/{shop_id}')
def delete_shop(
    shop_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    shop = db.get(Shop, shop_id)
    if shop is None:
        raise HTTPException(404, 'Shop not found')
    db.delete(shop)
    db.commit()
    return {'deleted': True, 'id': shop_id}


@router.get('/{shop_id}/offers')
def list_shop_offers(
    shop_id: int,
    response: Response,
    category: Literal['all', 'singles', 'other'] = Query('all'),
    q: str = Query('', max_length=200),
    set_name: str = Query('', max_length=200),
    rarity: str = Query('', max_length=120),
    condition: str = Query('', max_length=100),
    language: str = Query('', max_length=100),
    min_price: float | None = Query(None, ge=0),
    max_price: float | None = Query(None, ge=0),
    matched_only: bool = Query(False),
    new_only: bool = Query(False),
    ownership: Literal['all', 'unowned', 'needed', 'owned'] = Query('all'),
    include_inactive: bool = Query(False),
    sort: Literal[
        'singles_first',
        'name_asc',
        'name_desc',
        'price_asc',
        'price_desc',
        'condition_best',
        'condition_worst',
        'quantity_desc',
        'newest',
    ] = Query('singles_first'),
    page: int = Query(1, ge=1),
    page_size: int = Query(48, ge=1, le=100),
    db: Session = Depends(get_db),
    user: User | None = Depends(get_optional_user),
):
    response.headers['Cache-Control'] = 'no-store'
    shop = _get_visible_shop(db, shop_id, user)
    is_admin = _is_admin_user(user)
    show_inactive = bool(include_inactive and is_admin)
    effective_ownership = ownership if is_admin else 'all'
    owner_user_id = user.id if is_admin else None

    new_cutoff = shop_new_cutoff(shop)
    try:
        rows, total = query_shop_offers(
            db,
            shop.id,
            category=category,
            q=q,
            set_name=set_name,
            rarity=rarity,
            condition=condition,
            language=language,
            min_price=min_price,
            max_price=max_price,
            matched_only=matched_only,
            new_only=new_only,
            new_cutoff=new_cutoff,
            ownership=effective_ownership,
            user_id=owner_user_id,
            include_inactive=show_inactive,
            sort=sort,
            page=page,
            page_size=page_size,
        )
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from None

    ownership_map = user_card_ownership_map(db, owner_user_id, [r.card_id for r in rows if r.card_id]) if is_admin else {}
    counts = _offer_counts_map(db, [shop]).get(shop.id)
    filters = shop_offer_facets(db, shop.id, include_inactive=show_inactive)
    return {
        'shop': serialize_shop(shop, counts, is_admin=is_admin),
        'offers': [
            _serialize_offer(
                row,
                new_cutoff=new_cutoff,
                ownership=ownership_map.get(row.card_id) if row.card_id else None,
            )
            for row in rows
        ],
        'filters': filters,
        'total': total,
        'page': page,
        'page_size': page_size,
    }


@router.post('/{shop_id}/refresh')
def refresh_shop(
    shop_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    shop = db.get(Shop, shop_id)
    if shop is None:
        raise HTTPException(404, 'Shop not found')
    from services.sync_jobs import enqueue
    return enqueue(db, 'shop_offers', shop_id=shop.id, mode='full')


@router.post('/{shop_id}/check-new')
def check_new_shop_offers(
    shop_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    shop = db.get(Shop, shop_id)
    if shop is None:
        raise HTTPException(404, 'Shop not found')
    from services.sync_jobs import enqueue
    return enqueue(db, 'shop_offers', shop_id=shop.id, mode='check_new')


@router.post('/refresh-all')
def refresh_all_shops(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    from services.sync_jobs import enqueue
    return enqueue(db, 'shop_offers', mode='full')


@router.post('/{shop_id}/rematch')
def rematch_shop(
    shop_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    shop = db.get(Shop, shop_id)
    if shop is None:
        raise HTTPException(404, 'Shop not found')
    matched = rematch_shop_offers(db, shop.id)
    counts = _offer_counts_map(db, [shop]).get(shop.id)
    return {'shop_id': shop.id, 'matched': matched, 'offer_counts': counts}
