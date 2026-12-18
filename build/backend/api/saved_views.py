from fastapi import APIRouter, Depends, Query, Request, Response
from pydantic import BaseModel, ConfigDict, Field, model_validator
from typing import Annotated, Literal

from api.auth import get_admin, get_current_user, get_optional_user
from database import get_db
from services import saved_views as views, shopping_cart as cart
from services.request_limits import limiter

router = APIRouter()


class ResolveBody(BaseModel):
    model_config = ConfigDict(extra='forbid')
    definition: views.Definition
    page: int = Field(1, ge=1)
    page_size: int = Field(36, ge=1, le=100)
    availability: Literal['all', 'available', 'unavailable'] = 'all'
    available_keys: list[Annotated[str, Field(max_length=1200)]] = Field(default_factory=list, max_length=20000)
    shop_id: int | None = Field(None, ge=1)
    filter_label: str | None = Field(None, max_length=80)

    @model_validator(mode='after')
    def valid_root(self):
        views.validate_root_definition(self.definition)
        return self


class ShareBody(views.ViewBody):
    view_id: str | None = Field(None, pattern=r'^[A-Za-z0-9_-]{16}$')


class SummaryBody(BaseModel):
    model_config = ConfigDict(extra='forbid')
    definition: views.Definition

    @model_validator(mode='after')
    def valid_root(self):
        views.validate_root_definition(self.definition)
        return self


@router.post('/summary')
@limiter.limit('60/minute')
def view_summary(request: Request, body: SummaryBody, response: Response, db=Depends(get_db), user=Depends(get_optional_user)):
    response.headers['Cache-Control'] = 'no-store'
    return views.summary(db, body.definition, user or get_admin(db), public=user is None)


@router.post('/resolve')
@limiter.limit('60/minute')
def resolve_view(request: Request, body: ResolveBody, response: Response, db=Depends(get_db), user=Depends(get_optional_user)):
    response.headers['Cache-Control'] = 'no-store'
    return views.resolve(
        db,
        body.definition,
        user or get_admin(db),
        public=user is None,
        page=body.page,
        page_size=body.page_size,
        availability=body.availability,
        available_keys=body.available_keys,
        shop_id=body.shop_id,
        filter_label=body.filter_label,
    )


@router.get('/rarities')
def list_rarities(response: Response, db=Depends(get_db)):
    from models import Card
    response.headers['Cache-Control'] = 'no-store'
    rows = db.query(Card.rarity).filter(Card.rarity.isnot(None), Card.rarity != '').distinct().all()
    values = sorted({str(r).strip() for (r,) in rows if str(r or '').strip()}, key=str.casefold)
    return {'rarities': values}


@router.get('')
def list_views(response: Response, db=Depends(get_db), user=Depends(get_optional_user)):
    response.headers['Cache-Control'] = 'no-store'
    response.headers['Vary'] = 'Authorization'
    return {'views': views.listing(db, user.id) if user else views.public_listing(db, get_admin(db))}


@router.post('')
def create_view(body: views.ViewBody, db=Depends(get_db), user=Depends(get_current_user)):
    return views.save(db, user.id, body)


@router.put('/{view_id}')
def edit_view(view_id: str, body: views.ViewBody, db=Depends(get_db), user=Depends(get_current_user)):
    return views.save(db, user.id, body, view_id)


@router.delete('/{view_id}')
def delete_view(view_id: str, revision: int = Query(..., ge=0), db=Depends(get_db), user=Depends(get_current_user)):
    views.remove(db, user.id, view_id, revision)
    return {'deleted': True}


@router.post('/shares')
@limiter.limit('20/hour')
def share_view(request: Request, body: ShareBody, db=Depends(get_db), user=Depends(get_optional_user)):
    return views.share(db, user or get_admin(db), body, user=user, view_id=body.view_id)


@router.get('/shares/{token}')
def shared_view(token: str, response: Response, db=Depends(get_db), user=Depends(get_optional_user)):
    response.headers['Cache-Control'] = 'no-store'
    return views.shared(db, get_admin(db), token, include_private=user is not None and user.role == 'admin')


@router.post('/shares/{token}/adopt')
def adopt_view(token: str, db=Depends(get_db), user=Depends(get_current_user)):
    from fastapi import HTTPException
    if user.role != 'admin':
        raise HTTPException(403, 'Admin access required')
    return views.adopt(db, user, token)


@router.post('/cart-snapshot')
@limiter.limit('20/hour')
def cart_snapshot(request: Request, body: ResolveBody, db=Depends(get_db), user=Depends(get_optional_user)):
    items = _cart_items(db, body.definition, user)
    return cart.share(db, cart.CartBody(items=items), permanent=user is not None, creator=user)


def _cart_items(db, definition, user):
    from fastapi import HTTPException
    owner = user or get_admin(db)
    result = views.resolve(db, definition, owner, public=user is None, snapshot=True)
    if any(row.get('is_custom_variant') or row['card'].get('is_custom') for row in result['items']):
        raise HTTPException(422, 'Carts support official catalogue variants. Narrow this view to official cards first.')
    if not result['items']:
        raise HTTPException(422, 'No matching cards to add to a cart')
    fields = ('card_id', 'variant_key', 'kind', 'company', 'grade', 'special')
    grouped: dict[str, dict] = {}
    for row in result['items']:
        bkey = row.get('base_key', row['key'])
        if bkey in grouped:
            grouped[bkey]['quantity'] = min(99, grouped[bkey]['quantity'] + 1)
        else:
            grouped[bkey] = {**{key: row[key] for key in fields}, 'quantity': 1}
    return [cart.CartItem(**item) for item in grouped.values()]


@router.post('/cart-items')
@limiter.limit('20/hour')
def view_cart_items(request: Request, body: SummaryBody, response: Response, db=Depends(get_db), user=Depends(get_optional_user)):
    response.headers['Cache-Control'] = 'no-store'
    return {'items': [item.model_dump(mode='json') for item in _cart_items(db, body.definition, user)]}
