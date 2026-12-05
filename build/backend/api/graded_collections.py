from decimal import Decimal, InvalidOperation
from typing import Literal

from fastapi import APIRouter, BackgroundTasks, Depends, File, HTTPException, Response, UploadFile
from pydantic import BaseModel, ConfigDict, Field, model_validator

from api.auth import get_admin, get_current_user, get_optional_user
from database import get_db
from models import BinderCard, CardVariant, ImageCache, User
from services import graded_collections as graded, pricecharting_prices as pc
from services.catalogue_prices import PricingContext
from services.checklists import freeze_official_variants, get_card, get_list

router = APIRouter()


class GradedCard(BaseModel):
    model_config = ConfigDict(extra="forbid")
    card_id: str = Field(min_length=1, max_length=255)
    variant_key: str = Field(min_length=1, max_length=100)
    company: Literal["PSA", "CGC", "ACE", "BGS", "SGC", "TAG"] = "PSA"
    grade: Decimal = Field(Decimal("10"), ge=1, le=10, multiple_of=Decimal("0.5"))
    special: Literal["standard", "pristine", "black"] = "standard"
    quantity: int = Field(1, ge=1, le=99)
    certificate: str = Field("", max_length=255)
    notes: str = Field("", max_length=2000)
    purchase_cost: Decimal | None = Field(None, ge=0, le=Decimal('999999999.9999'), max_digits=13, decimal_places=4)
    purchase_currency: str | None = Field(None, pattern=r'^[A-Z]{3}$')
    manual_price: Decimal | None = Field(None, ge=0, le=Decimal('999999999.9999'), max_digits=13, decimal_places=4)
    manual_currency: str | None = Field(None, pattern=r'^[A-Z]{3}$')

    @model_validator(mode="after")
    def valid_special(self):
        if self.purchase_cost is not None and self.purchase_currency is None:
            raise ValueError('Choose the purchase cost currency')
        if self.manual_price is not None and self.manual_currency is None:
            raise ValueError('Choose the currency for this graded card price')
        if self.special != "standard" and (self.grade != 10 or self.company != {"pristine": "CGC", "black": "BGS"}[self.special]):
            raise ValueError("Pristine is CGC 10 only; Black Label is BGS 10 only")
        if self.certificate.strip() and self.quantity != 1:
            raise ValueError("A certificate identifies one slab; use quantity 1")
        return self


class GradedBulkRemove(BaseModel):
    entry_ids: list[int] = Field(min_length=1, max_length=5000)


class ManualGradedPrice(BaseModel):
    model_config = ConfigDict(extra='forbid')
    amount: Decimal | None = Field(..., ge=0, le=Decimal('999999999.9999'), max_digits=13, decimal_places=4)
    currency: str | None = Field(None, pattern=r'^[A-Z]{3}$')

    @model_validator(mode='after')
    def valid_currency(self):
        if self.amount is not None and self.currency is None:
            raise ValueError('Choose the currency for this graded card price')
        return self


def _list(db, user, list_id):
    binder = get_list(db, user.id, list_id, lock=True)
    if binder.binder_type != "graded":
        raise HTTPException(422, "Choose a Graded Collection")
    return binder


def _save(db, binder, body, existing=None):
    card = get_card(db, binder.user_id, body.card_id, lock=True)
    freeze_official_variants(card)
    db.flush()
    variant = next((item for item in card.checklist_variants if item.normalized_name == body.variant_key), None)
    if not variant:
        raise HTTPException(422, "Choose a confirmed variant for this printing")
    entry = existing or BinderCard(binder_id=binder.id)
    entry.card_id, entry.required_quantity = card.id, body.quantity
    db.add(entry)
    db.flush()
    previous = graded.metadata(db, entry) if existing else {}
    data = body.model_dump(mode="json")
    data.pop('manual_price', None)
    data.pop('manual_currency', None)
    # Older clients editing a record must not erase its newer purchase fields.
    if existing and 'purchase_cost' not in body.model_fields_set:
        data.update({key: previous[key] for key in ('purchase_cost', 'purchase_currency') if key in previous})
    identity = ('card_id', 'variant_key', 'company', 'special')
    try:
        same_grade = Decimal(str(previous.get('grade'))) == body.grade
    except InvalidOperation:
        same_grade = False
    if 'manual_price' in body.model_fields_set:
        if body.manual_price is not None:
            data.update(manual_price=str(body.manual_price), manual_currency=body.manual_currency)
    elif previous and same_grade and all(str(previous.get(key)) == str(data.get(key)) for key in identity):
        data.update({key: previous[key] for key in ('manual_price', 'manual_currency') if key in previous})
    data.update(variant_id=variant.id, variant=variant.name)
    pc.write(db, graded.PREFIX + str(entry.id), data)
    db.commit()
    return graded.serialize(db, entry, PricingContext(db))


def _queue(db, background_tasks, card_id):
    from services.sync_jobs import enqueue, kick
    try:
        enqueue(db, "pricecharting_details", start=False, card_ids=[card_id], details=True, graded_only=True, replace=False)
        background_tasks.add_task(kick, db.get_bind())
    except ValueError:
        pass  # The slab is saved even when the sync queue is full.


@router.post("/lists/{list_id}/cards")
def add_slab(list_id: int, body: GradedCard, background_tasks: BackgroundTasks, db=Depends(get_db), user: User = Depends(get_current_user)):
    result = _save(db, _list(db, user, list_id), body)
    if not result['price_is_manual']:
        _queue(db, background_tasks, body.card_id)
    return result


@router.put("/lists/{list_id}/cards/{entry_id}")
def edit_slab(list_id: int, entry_id: int, body: GradedCard, background_tasks: BackgroundTasks, db=Depends(get_db), user: User = Depends(get_current_user)):
    binder = _list(db, user, list_id)
    entry = db.query(BinderCard).filter_by(id=entry_id, binder_id=binder.id).first()
    if not entry:
        raise HTTPException(404, "Graded card not found")
    result = _save(db, binder, body, entry)
    if not result['price_is_manual']:
        _queue(db, background_tasks, body.card_id)
    return result


@router.patch('/lists/{list_id}/cards/{entry_id}/price')
def set_manual_price(list_id: int, entry_id: int, body: ManualGradedPrice, db=Depends(get_db), user: User = Depends(get_current_user)):
    binder = _list(db, user, list_id)
    entry = db.query(BinderCard).filter_by(id=entry_id, binder_id=binder.id).first()
    if entry is None:
        raise HTTPException(404, 'Graded card not found')
    data = graded.metadata(db, entry)
    if body.amount is None:
        data.pop('manual_price', None)
        data.pop('manual_currency', None)
    else:
        data.update(manual_price=str(body.amount), manual_currency=body.currency)
    pc.write(db, graded.PREFIX + str(entry.id), data)
    db.commit()
    return graded.serialize(db, entry, PricingContext(db))


@router.delete("/lists/{list_id}/cards/{entry_id}")
def delete_slab(list_id: int, entry_id: int, db=Depends(get_db), user: User = Depends(get_current_user)):
    binder = _list(db, user, list_id)
    entry = db.query(BinderCard).filter_by(id=entry_id, binder_id=binder.id).first()
    if not entry:
        raise HTTPException(404, "Graded card not found")
    graded.delete_metadata(db, entry)
    db.delete(entry)
    db.commit()
    return {"deleted": True}


@router.post('/lists/{list_id}/cards/bulk-remove')
def delete_slabs(list_id: int, body: GradedBulkRemove, db=Depends(get_db), user: User = Depends(get_current_user)):
    binder = _list(db, user, list_id)
    ids = set(body.entry_ids)
    entries = db.query(BinderCard).filter(BinderCard.binder_id == binder.id, BinderCard.id.in_(ids)).all()
    if len(entries) != len(ids):
        raise HTTPException(404, 'One or more graded entries are outside this list')
    keys = [graded.PREFIX + str(entry.id) for entry in entries]
    from models import Setting
    db.query(Setting).filter(Setting.key.in_(keys)).delete(synchronize_session=False)
    keys = [graded.photo_key(entry_id, side) for entry_id in ids for side in ('front', 'back')]
    for start in range(0, len(keys), 500):
        db.query(ImageCache).filter(ImageCache.image_key.in_(keys[start:start + 500])).delete(synchronize_session=False)
    for entry in entries:
        db.delete(entry)
    db.commit()
    return {'deleted': len(entries)}


def _photo_entry(db, owner, list_id, entry_id, *, public=False, lock=False):
    binder = get_list(db, owner.id, list_id, public_only=public, lock=lock)
    if binder.binder_type != 'graded':
        raise HTTPException(404, 'Graded card not found')
    entry = db.query(BinderCard).filter_by(id=entry_id, binder_id=binder.id).first()
    if entry is None:
        raise HTTPException(404, 'Graded card not found')
    return entry


@router.get('/lists/{list_id}/cards/{entry_id}/photos/{side}')
def slab_photo(list_id: int, entry_id: int, side: Literal['front', 'back'], db=Depends(get_db), user=Depends(get_optional_user)):
    _photo_entry(db, user or get_admin(db), list_id, entry_id, public=user is None)
    photo = db.query(ImageCache).filter_by(image_key=graded.photo_key(entry_id, side)).first()
    if photo is None:
        raise HTTPException(404, 'Slab photo not found')
    return Response(content=photo.data, media_type=photo.content_type, headers={
        'Cache-Control': 'no-store', 'Vary': 'Authorization', 'X-Content-Type-Options': 'nosniff'})


@router.put('/lists/{list_id}/cards/{entry_id}/photos/{side}')
async def upload_slab_photo(list_id: int, entry_id: int, side: Literal['front', 'back'], file: UploadFile = File(...), db=Depends(get_db), user=Depends(get_current_user)):
    from services.collection_photos import MAX_UPLOAD_BYTES, InvalidPhoto, normalize_photo
    import datetime
    _photo_entry(db, user, list_id, entry_id)
    raw = await file.read(MAX_UPLOAD_BYTES + 1)
    if len(raw) > MAX_UPLOAD_BYTES:
        raise HTTPException(413, 'Image must be 12 MiB or smaller')
    try:
        data, content_type = normalize_photo(raw)
    except InvalidPhoto as error:
        raise HTTPException(422, str(error)) from None
    _photo_entry(db, user, list_id, entry_id, lock=True)
    photo = db.query(ImageCache).filter_by(image_key=graded.photo_key(entry_id, side)).first()
    if photo is None:
        photo = ImageCache(image_key=graded.photo_key(entry_id, side))
        db.add(photo)
    photo.data, photo.content_type, photo.cached_at = data, content_type, datetime.datetime.utcnow()
    db.commit()
    return {'saved': True}


@router.delete('/lists/{list_id}/cards/{entry_id}/photos/{side}')
def delete_slab_photo(list_id: int, entry_id: int, side: Literal['front', 'back'], db=Depends(get_db), user=Depends(get_current_user)):
    _photo_entry(db, user, list_id, entry_id, lock=True)
    db.query(ImageCache).filter(ImageCache.image_key == graded.photo_key(entry_id, side)).delete(synchronize_session=False)
    db.commit()
    return {'deleted': True}
