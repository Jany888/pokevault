import math
from datetime import timedelta
from typing import Annotated, Literal

from fastapi import APIRouter, BackgroundTasks, Depends, File, HTTPException, Query, Response, UploadFile
from pydantic import BaseModel, Field, StrictBool
from sqlalchemy import func, or_
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import joinedload, object_session, selectinload

from api.auth import get_admin, get_current_user, get_optional_user
from database import get_db
from models import Binder, Card, CardVariant, ChecklistEntry, Set, User
from services.card_metadata import enrich_cards_metadata
from services.card_values import normalize_price_field
from services.card_image_overrides import annotate_image_overrides, remove_override, save_override
from services.collection_photos import InvalidPhoto, MAX_UPLOAD_BYTES, normalize_photo
from services.catalogue_prices import PricingContext
from services.card_numbers import natural_card_number_key
from services.catalogue_ordering import card_number_order, order_cards_by_release, release_date_order
from services.catalogue_membership import set_card_filter
from services.collection_hidden_cards import set_hidden, set_hidden_many
from services.trade_binders import is_trade_binder, set_trade_binder
from services.card_availability import annotate_availability
from services.checklist_quantities import clear_binder_targets, required_quantity as entry_required_quantity, save_binder_targets
from services.card_visibility import get_configured_display_languages, configured_display_languages, visible_any_card_filter, visible_set_filter
from services.tcgdex_languages import is_supported_tcgdex_language, normalize_tcgdex_language
from services.checklists import (
    add_cards, card_payload, checklist_values, collection_cards, collection_complete_value, ensure_official_collection,
    entry_load_options, freeze_official_variants, get_card, get_list, inclusion_status, list_summary,
    normalize_variant_name, owned_lists, serialize_entry, variant_options,
)

router = APIRouter()
VARIANT_DETAIL_RETRY_DELAY = timedelta(minutes=5)


class ListCreate(BaseModel):
    name: str = Field(..., min_length=1, max_length=255)
    type: Literal["binder", "deck", "graded"] = "binder"
    description: str = Field("", max_length=2000)
    color: str = Field("#e3000b", pattern=r"^#[0-9a-fA-F]{6}$")
    target_size: Literal[20, 40, 60] = 60
    format: Literal["Standard", "Expanded", "Unlimited", "Casual"] = "Casual"
    is_trade_binder: StrictBool = False


class ListUpdate(BaseModel):
    name: str | None = Field(None, min_length=1, max_length=255)
    description: str | None = Field(None, max_length=2000)
    target_size: Literal[20, 40, 60] | None = None
    format: Literal["Standard", "Expanded", "Unlimited", "Casual"] | None = None
    is_public: bool | None = None
    is_trade_binder: StrictBool | None = None


class VariantChoice(BaseModel):
    key: str = Field(..., min_length=1, max_length=100)
    required_quantity: int = Field(1, ge=1, le=99)
    owned_quantity: int = Field(0, ge=0, le=99)


class CardsAdd(BaseModel):
    card_ids: list[str] = Field(..., min_length=1, max_length=200)
    variants: list[VariantChoice] | None = None


class EntryUpdate(BaseModel):
    required_quantity: int | None = Field(None, ge=1, le=99)
    owned_quantity: int | None = Field(None, ge=0, le=99)
    is_hidden: StrictBool | None = None


class EntryBulkUpdate(BaseModel):
    entry_ids: list[int] = Field(..., min_length=1, max_length=5000)
    action: Literal['hide', 'restore', 'owned', 'missing', 'remove']


class CustomVariantCreate(BaseModel):
    card_id: str
    name: str = Field(..., min_length=1, max_length=100)
    price_override: float | None = Field(None, ge=0)


class CustomVariantUpdate(BaseModel):
    name: str | None = Field(None, min_length=1, max_length=100)
    price_override: float | None = Field(None, ge=0)


class VariantPriceUpdate(BaseModel):
    amount: float | None = Field(None, ge=0, le=999999999)
    currency: str = Field('EUR', pattern=r'^[A-Z]{3}$')


@router.put('/variants/{variant_id}/price')
def update_variant_price(variant_id: int, data: VariantPriceUpdate, db=Depends(get_db), current_user: User = Depends(get_current_user)):
    from models import Setting
    from services.catalogue_prices import manual_price_key
    from services import pricecharting_prices as storage
    from services.exchange_rates import normalize_currency_code
    if current_user.role != 'admin':
        raise HTTPException(403, 'Admin access required')
    variant = db.get(CardVariant, variant_id)
    if variant is None or variant.is_custom:
        raise HTTPException(404, 'Official card variant not found')
    get_card(db, current_user.id, variant.card_id)
    key = manual_price_key(variant.card_id, variant.normalized_name)
    if data.amount is None:
        db.query(Setting).filter(Setting.key == key).delete(synchronize_session=False)
    else:
        if not math.isfinite(data.amount):
            raise HTTPException(422, 'Enter a finite nonnegative price')
        try:
            code = normalize_currency_code(data.currency)
        except ValueError:
            raise HTTPException(422, 'Unsupported currency') from None
        storage.write(db, key, {'amount': data.amount, 'currency': code})
    _commit(db)
    return {'price_quote': PricingContext(db).variant(variant), 'manual': data.amount is not None}


def _commit(db):
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(status_code=409, detail="That list or variant already exists; refresh and try again") from None


def _detail(binder, price_field, *, public=False):
    db = object_session(binder)
    pricing = PricingContext(db)
    if binder.binder_type == "graded":
        from services.graded_collections import entries, serialize
        db = object_session(binder)
        return {"list": list_summary(binder, pricing=pricing), "entries": [serialize(db, entry, pricing, public=public) for entry in entries(db, binder)], "currency": pricing.currency}
    db.query(Binder).options(entry_load_options()).filter(Binder.id == binder.id).one()
    displayed = configured_display_languages(db)
    stored_entries = [entry for entry in binder.checklist_entries if displayed is None or entry.variant.card.lang in displayed]
    pricing.prepare({entry.variant.card for entry in stored_entries})
    if binder.binder_type == "collection":
        stored_entries = sorted(stored_entries, key=lambda entry: (
            natural_card_number_key(entry.variant.card.number), entry.variant.card_id, entry.id,
        ))
    entries = [serialize_entry(entry, price_field, pricing) for entry in stored_entries]
    annotate_availability(db, entries, binder.user_id, target=binder, target_entries=stored_entries, public=public)
    annotate_image_overrides(object_session(binder), entries)
    result = {"list": list_summary(binder, price_field, pricing), "entries": entries, "currency": pricing.currency}
    if binder.binder_type == 'collection':
        result['list'].update(collection_complete_value(entries, pricing))
    if binder.binder_type == "deck":
        composition = {"Pokemon": 0, "Trainer": 0, "Energy": 0, "Other": 0}
        for entry in binder.checklist_entries:
            category = entry.variant.card.supertype or "Other"
            if category == "Pokémon":
                category = "Pokemon"
            composition[category if category in composition else "Other"] += entry.required_quantity
        result["composition"] = composition
    return result


@router.get("/summary")
def get_summary(response: Response, db=Depends(get_db), current_user: User | None = Depends(get_optional_user), price_field: str = "price_trend"):
    owner = current_user or get_admin(db)
    response.headers["Cache-Control"] = "no-store"
    return checklist_values(db, owner.id, normalize_price_field(price_field), public_only=current_user is None)


@router.get("/lists")
def get_lists(response: Response, db=Depends(get_db), current_user: User | None = Depends(get_optional_user), price_field: str = "price_trend", q: Annotated[str, Query(max_length=255)] = ''):
    owner = current_user or get_admin(db)
    pricing = PricingContext(db)
    response.headers["Cache-Control"] = "no-store"
    binders = owned_lists(db, owner.id, public_only=current_user is None, q=q, include_collections=False)
    pricing.prepare({entry.variant.card for binder in binders for entry in binder.checklist_entries})
    return [list_summary(binder, normalize_price_field(price_field), pricing) for binder in binders]


@router.post("/lists")
def create_list(data: ListCreate, db=Depends(get_db), current_user: User = Depends(get_current_user)):
    if data.is_trade_binder and data.type != 'binder':
        raise HTTPException(422, 'Only binders can be marked Trade Binder')
    name = data.name.strip()
    if not name:
        raise HTTPException(status_code=422, detail="Enter a list name")
    binder = Binder(
        name=name, description=data.description, color=data.color,
        binder_type=data.type, user_id=current_user.id,
        format=data.format if data.type == "deck" else None,
        target_size=data.target_size if data.type == "deck" else None,
    )
    db.add(binder)
    if data.is_trade_binder:
        db.flush()
        set_trade_binder(db, binder, True)
    _commit(db)
    return list_summary(binder, pricing=PricingContext(db))


@router.get("/lists/{list_id}")
def get_list_detail(list_id: int, response: Response, db=Depends(get_db), current_user: User | None = Depends(get_optional_user), price_field: str = "price_trend"):
    owner = current_user or get_admin(db)
    binder = get_list(db, owner.id, list_id, public_only=current_user is None)
    response.headers["Cache-Control"] = "no-store"
    return _detail(binder, normalize_price_field(price_field), public=current_user is None)


@router.put("/lists/{list_id}")
def update_list(list_id: int, data: ListUpdate, db=Depends(get_db), current_user: User = Depends(get_current_user)):
    binder = get_list(db, current_user.id, list_id, lock=True)
    if binder.binder_type == "collection":
        raise HTTPException(status_code=409, detail="Official Collection names and definitions come from the set database")
    if data.is_public is not None and binder.binder_type not in {"binder", "graded"}:
        raise HTTPException(status_code=422, detail="Guest visibility is available only for Binders and Graded Collections")
    if data.is_trade_binder is not None and binder.binder_type != 'binder':
        raise HTTPException(422, 'Only binders can be marked Trade Binder')
    for key, value in data.dict(exclude_unset=True).items():
        if key == 'is_trade_binder':
            if value is not None:
                set_trade_binder(db, binder, value)
            continue
        if value is not None:
            if key == "name":
                value = value.strip()
                if not value:
                    raise HTTPException(status_code=422, detail="Enter a list name")
            setattr(binder, key, value)
    _commit(db)
    return list_summary(binder, pricing=PricingContext(db))


@router.delete("/lists/{list_id}")
def delete_list(list_id: int, db=Depends(get_db), current_user: User = Depends(get_current_user)):
    binder = get_list(db, current_user.id, list_id, lock=True)
    from services.list_covers import remove
    remove(db, binder.id)
    if binder.binder_type == 'binder':
        set_trade_binder(db, binder, False)
        clear_binder_targets(db, binder)
    if binder.binder_type == "graded":
        from services.graded_collections import delete_metadata
        for entry in binder.binder_cards:
            delete_metadata(db, entry)
    db.delete(binder)
    _commit(db)
    return {"deleted": True}


@router.get("/lists/{list_id}/image")
def list_image(list_id: int, db=Depends(get_db), current_user: User | None = Depends(get_optional_user)):
    from services.list_covers import get_image
    owner = current_user or get_admin(db)
    binder = get_list(db, owner.id, list_id, public_only=current_user is None)
    image = get_image(db, binder.id)
    if image is None:
        raise HTTPException(404, "Collection image not found")
    # Always recheck visibility, including after a public binder becomes private.
    return Response(content=image.data, media_type=image.content_type,
                    headers={"Cache-Control": "no-store", "Vary": "Authorization", "X-Content-Type-Options": "nosniff"})


@router.put("/lists/{list_id}/image")
async def upload_list_image(list_id: int, file: UploadFile = File(...), db=Depends(get_db), current_user: User = Depends(get_current_user)):
    from services.list_covers import save
    binder = get_list(db, current_user.id, list_id)
    if binder.binder_type not in {"binder", "deck", "graded"}:
        raise HTTPException(422, "Images can be set for binders, decks, and graded collections")
    data = await file.read(MAX_UPLOAD_BYTES + 1)
    if len(data) > MAX_UPLOAD_BYTES:
        raise HTTPException(413, "Image must be 12 MiB or smaller")
    try:
        data, content_type = normalize_photo(data)
    except InvalidPhoto as error:
        raise HTTPException(422, str(error)) from None
    # Decode before taking the write lock, then recheck the list still exists.
    binder = get_list(db, current_user.id, list_id, lock=True)
    save(db, binder.id, data, content_type)
    _commit(db)
    return {"saved": True}


@router.delete("/lists/{list_id}/image")
def delete_list_image(list_id: int, db=Depends(get_db), current_user: User = Depends(get_current_user)):
    from services.list_covers import remove
    binder = get_list(db, current_user.id, list_id, lock=True)
    if binder.binder_type not in {"binder", "deck", "graded"}:
        raise HTTPException(422, "Images can be set for binders, decks, and graded collections")
    remove(db, binder.id)
    _commit(db)
    return {"deleted": True}


@router.post("/lists/{list_id}/cards")
def add_list_cards(list_id: int, data: CardsAdd, db=Depends(get_db), current_user: User = Depends(get_current_user)):
    binder = get_list(db, current_user.id, list_id, lock=True)
    if binder.binder_type == "graded":
        raise HTTPException(422, "Use Add graded card to choose a grading company and grade")
    choices = [choice.dict() for choice in data.variants] if data.variants is not None else None
    result = add_cards(db, binder, current_user.id, data.card_ids, choices)
    _commit(db)
    return result


@router.put("/lists/{list_id}/entries/{entry_id}")
def update_entry(list_id: int, entry_id: int, data: EntryUpdate, db=Depends(get_db), current_user: User = Depends(get_current_user)):
    binder = get_list(db, current_user.id, list_id, lock=True)
    entry = db.query(ChecklistEntry).filter(ChecklistEntry.id == entry_id, ChecklistEntry.binder_id == binder.id).first()
    if not entry:
        raise HTTPException(status_code=404, detail="Entry not found")
    if data.is_hidden is not None and binder.binder_type != "collection":
        raise HTTPException(status_code=422, detail="Only collection cards can be hidden")
    required = data.required_quantity if data.required_quantity is not None else entry_required_quantity(entry)
    owned = data.owned_quantity if data.owned_quantity is not None else entry.owned_quantity
    trade = is_trade_binder(binder)
    if trade:
        quantity = data.owned_quantity if data.owned_quantity is not None else data.required_quantity if data.required_quantity is not None else entry.owned_quantity
        if not quantity or quantity < 1:
            raise HTTPException(422, 'Trade Binders contain owned copies only; remove the entry when no copies remain')
        from services.checklist_quantities import binder_target_quantity
        save_binder_targets(db, binder, {entry.variant_id: (binder_target_quantity(entry), quantity)}, preserve=True)
        required = owned = quantity
    if binder.binder_type == "collection":
        # Store extra copies without changing the existing database constraint;
        # collection completion still requires only one of each variant.
        required = max(1, owned)
    if binder.binder_type == 'binder' and not trade:
        if data.required_quantity is not None or data.owned_quantity is not None:
            save_binder_targets(db, binder, {entry.variant_id: (required, owned)})
        required = max(required, owned)
    if owned > required:
        raise HTTPException(status_code=422, detail="Owned quantity cannot exceed required quantity")
    entry.required_quantity = required
    entry.owned_quantity = owned
    if data.is_hidden is not None:
        set_hidden(db, entry, data.is_hidden)
    _commit(db)
    result = [serialize_entry(entry, pricing=PricingContext(db))]
    annotate_availability(db, result, current_user.id, target=binder, target_entries=[entry])
    return annotate_image_overrides(db, result)[0]


@router.delete("/lists/{list_id}/entries/{entry_id}")
def delete_entry(list_id: int, entry_id: int, db=Depends(get_db), current_user: User = Depends(get_current_user)):
    binder = get_list(db, current_user.id, list_id, lock=True)
    entry = db.query(ChecklistEntry).filter(ChecklistEntry.id == entry_id, ChecklistEntry.binder_id == binder.id).first()
    if not entry:
        raise HTTPException(status_code=404, detail="Entry not found")
    if binder.binder_type == "collection" and not entry.variant.is_custom:
        raise HTTPException(status_code=409, detail="Official variants stay in the Collection; hide them or mark them missing instead")
    if binder.binder_type == "collection":
        set_hidden(db, entry, False)
    elif binder.binder_type == 'binder':
        clear_binder_targets(db, binder, entry.variant_id)
    db.delete(entry)
    _commit(db)
    return {"deleted": True}


@router.post('/lists/{list_id}/entries/bulk')
def update_entries_bulk(list_id: int, body: EntryBulkUpdate, db=Depends(get_db), current_user: User = Depends(get_current_user)):
    binder = get_list(db, current_user.id, list_id, lock=True)
    if binder.binder_type == 'graded':
        raise HTTPException(422, 'Use the graded collection actions')
    ids = set(body.entry_ids)
    entries = db.query(ChecklistEntry).options(joinedload(ChecklistEntry.variant)).filter(
        ChecklistEntry.binder_id == binder.id, ChecklistEntry.id.in_(ids)).all()
    if len(entries) != len(ids):
        raise HTTPException(404, 'One or more entries are outside this list')
    if is_trade_binder(binder) and body.action in {'owned', 'missing'}:
        raise HTTPException(422, 'Trade Binder cards are already owned; edit copies or remove selected cards')
    if body.action in {'hide', 'restore'}:
        if binder.binder_type != 'collection':
            raise HTTPException(422, 'Only collection entries can be hidden')
        set_hidden_many(db, entries, body.action == 'hide')
    elif body.action == 'remove':
        if binder.binder_type == 'collection':
            raise HTTPException(409, 'Hide collection entries instead of deleting them')
        if binder.binder_type == 'binder':
            save_binder_targets(db, binder, {entry.variant_id: (1, 0) for entry in entries})
        for entry in entries:
            db.delete(entry)
    else:
        targets = {entry.variant_id: entry_required_quantity(entry) for entry in entries}
        quantities = {entry.variant_id: (targets[entry.variant_id], max(entry.owned_quantity, targets[entry.variant_id]) if body.action == 'owned' else 0) for entry in entries}
        if binder.binder_type == 'binder':
            save_binder_targets(db, binder, quantities)
        for entry in entries:
            required, owned = quantities[entry.variant_id]
            entry.required_quantity = max(required, owned) if binder.binder_type in {'collection', 'binder'} else required
            entry.owned_quantity = owned
    _commit(db)
    return {'updated': len(entries), 'action': body.action}


@router.get("/catalogue")
def get_catalogue(
    db=Depends(get_db), current_user: User = Depends(get_current_user),
    q: str = "", lang: str = "all", set_id: str | None = None,
    list_id: int | None = None, page: int = Query(1, ge=1),
    page_size: int = Query(24, ge=1, le=100), price_field: str = "price_trend",
    sort: Literal["release_desc", "release_asc", "number_asc", "number_desc", "price_asc", "price_desc"] = "release_desc",
    background_tasks: BackgroundTasks = None,
):
    pricing = PricingContext(db)
    binder = get_list(db, current_user.id, list_id) if list_id is not None else None
    collection_set = db.get(Set, binder.catalogue_set_id) if binder is not None and binder.catalogue_set_id else None
    language = normalize_tcgdex_language(lang)
    if language != "all" and not is_supported_tcgdex_language(language):
        raise HTTPException(status_code=422, detail="Unsupported card language")
    query = db.query(Card).filter(visible_any_card_filter(db, current_user.id, language))
    if language != "all":
        query = query.filter(Card.lang == language)
    if q.strip():
        term = f"%{q.strip()}%"
        query = query.filter(or_(Card.name.ilike(term), Card.number.ilike(term), Card.id.ilike(term)))
    if set_id:
        set_row = db.get(Set, set_id)
        if not set_row:
            raise HTTPException(status_code=404, detail="Set not found")
        query = query.filter(set_card_filter(db, set_row))
        collection_set = set_row
    total = query.count()
    if sort.startswith('price_'):
        from services.catalogue_price_ordering import price_sorted_page
        ids = price_sorted_page(db, query, pricing, page=page, page_size=page_size, descending=sort == 'price_desc', collection_set=collection_set, price_field=price_field)
        cards = query.filter(Card.id.in_(ids)).options(selectinload(Card.checklist_variants), joinedload(Card.set_ref)).all() if ids else []
        positions = {key: index for index, key in enumerate(ids)}
        cards.sort(key=lambda card: positions[card.id])
    else:
        ordered = query.order_by(card_number_order(db, descending=sort == "number_desc"), Card.id.asc()) if sort.startswith("number_") else order_cards_by_release(query, db, descending=sort == "release_desc")
        cards = ordered.options(selectinload(Card.checklist_variants), joinedload(Card.set_ref)).offset((page - 1) * page_size).limit(page_size).all()
    entries = _card_entries(db, binder, cards)
    pricing.prepare(cards)
    result = []
    for card in cards:
        options = variant_options(card, entries, price_field, pricing, collection_set=collection_set)
        payload = card_payload(card, pricing)
        payload["variants"] = options
        payload["inclusion"] = inclusion_status([option["key"] for option in options], [option["key"] for option in options if option["included"]])
        result.append(payload)
    from api.pricecharting import queue_raw_prices
    queue_raw_prices(db, background_tasks, cards)
    annotate_availability(db, result, current_user.id, target=binder, target_entries=entries)
    return {"cards": annotate_image_overrides(db, result), "total": total, "page": page, "page_size": page_size, "currency": pricing.currency}


@router.get("/collections")
def get_collections(response: Response, db=Depends(get_db), price_field: str = "price_trend", lang: str = "all", q: str = "",
                    sort: Literal["release_desc", "release_asc"] = "release_desc", include_checklist: bool = True,
                    include_missing_values: bool = True):
    language = normalize_tcgdex_language(lang)
    if language != "all" and not is_supported_tcgdex_language(language):
        raise HTTPException(status_code=422, detail="Unsupported card language")
    owner = get_admin(db)
    tracked = {}
    query = db.query(Set).filter(visible_set_filter(db, owner.id, language))
    if q.strip():
        term = f"%{q.strip()}%"
        query = query.filter(or_(Set.name.ilike(term), Set.series.ilike(term)))
    sets = query.order_by(release_date_order(Set.release_date, descending=sort == "release_desc"), Set.id).all()
    if include_checklist and sets:
        if not include_missing_values:
            from services.collection_gallery import collection_gallery_summaries
            tracked = collection_gallery_summaries(db, owner.id, sets, normalize_price_field(price_field))
        else:
            pricing = PricingContext(db)
            binders = db.query(Binder).options(entry_load_options()).filter(Binder.user_id == owner.id,
                Binder.binder_type == 'collection', Binder.catalogue_set_id.in_([row.id for row in sets])).all()
            pricing.prepare({entry.variant.card for binder in binders for entry in binder.checklist_entries})
            tracked = {binder.catalogue_set_id: list_summary(binder, normalize_price_field(price_field), pricing) for binder in binders}
    response.headers["Cache-Control"] = "no-store"
    return [{
        "id": set_row.id, "name": set_row.name, "series": set_row.series,
        "lang": set_row.lang, "release_date": set_row.release_date, "total": set_row.total,
        "images_logo": set_row.images_logo, "images_symbol": set_row.images_symbol,
        "checklist": tracked.get(set_row.id),
    } for set_row in sets]


@router.get("/cards/{card_id}")
def get_card_options(card_id: str, list_id: int | None = None, price_field: str = "price_trend", db=Depends(get_db), current_user: User = Depends(get_current_user)):
    pricing = PricingContext(db)
    card = get_card(db, current_user.id, card_id)
    binder = get_list(db, current_user.id, list_id) if list_id is not None else None
    entries = _card_entries(db, binder, [card])
    collection_set = db.get(Set, binder.catalogue_set_id) if binder is not None and binder.catalogue_set_id else None
    pricing.prepare([card])
    options = variant_options(card, entries, price_field, pricing, collection_set=collection_set)
    if not card.is_custom and not card.official_variants_locked and not any(not option["is_custom"] for option in options):
        enrich_cards_metadata(db, [card], limit=1, force=True, cooldown=VARIANT_DETAIL_RETRY_DELAY)
        options = variant_options(card, entries, price_field, pricing, collection_set=collection_set)
    result = [{**card_payload(card, pricing, include_details=True), "variants": options, "list_type": binder.binder_type if binder else None,
               "is_trade_binder": is_trade_binder(binder) if binder else False,
               "inclusion": inclusion_status([option["key"] for option in options], [option["key"] for option in options if option["included"]])}]
    annotate_availability(db, result, current_user.id, target=binder, target_entries=entries)
    return annotate_image_overrides(db, result)[0]


def _card_entries(db, binder, cards):
    if binder is None or not cards:
        return []
    return db.query(ChecklistEntry).join(CardVariant).options(joinedload(ChecklistEntry.variant)).filter(
        ChecklistEntry.binder_id == binder.id, CardVariant.card_id.in_([card.id for card in cards]),
    ).all()


def _image_variant(db, card, variant_key):
    if variant_key is None:
        return None
    if not any(option["key"] == variant_key for option in variant_options(card)):
        raise HTTPException(status_code=422, detail="Variant does not belong to this card")
    freeze_official_variants(card)
    db.flush()
    variant = next((row for row in card.checklist_variants if row.normalized_name == variant_key), None)
    if not variant:
        raise HTTPException(status_code=422, detail="This variant is not available for an image correction")
    return variant


@router.put("/cards/{card_id}/image")
async def upload_card_image(
    card_id: str, file: UploadFile = File(...), variant_key: str | None = None,
    db=Depends(get_db), current_user: User = Depends(get_current_user),
):
    data = await file.read(MAX_UPLOAD_BYTES + 1)
    if len(data) > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="Image must be 12 MiB or smaller")
    try:
        data, content_type = normalize_photo(data)
    except InvalidPhoto as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from None
    card = get_card(db, current_user.id, card_id, lock=True, include_hidden=True)
    variant = _image_variant(db, card, variant_key)
    save_override(db, card.id, data, content_type, variant.id if variant else None)
    _commit(db)
    return {"saved": True}


@router.delete("/cards/{card_id}/image")
def reset_card_image(card_id: str, variant_key: str | None = None, db=Depends(get_db), current_user: User = Depends(get_current_user)):
    card = get_card(db, current_user.id, card_id, lock=True, include_hidden=True)
    variant = _image_variant(db, card, variant_key)
    remove_override(db, card.id, variant.id if variant else None)
    from services.variant_artwork_store import update_upload_status
    update_upload_status(db, card, variant)
    _commit(db)
    return {"deleted": True}


@router.post("/cards/{card_id}/image/restore-original")
def restore_original_card_image(card_id: str, variant_key: str | None = None, db=Depends(get_db), current_user: User = Depends(get_current_user)):
    card = get_card(db, current_user.id, card_id, include_hidden=True)
    variant = _image_variant(db, card, variant_key)
    from services.card_image_restore import restore_original
    return restore_original(db, card, variant)


@router.get("/collections/languages")
def get_collection_languages(response: Response, db=Depends(get_db)):
    response.headers["Cache-Control"] = "no-store"
    return {"languages": get_configured_display_languages(db)}


@router.get('/collections/{set_id}/value')
def get_collection_value(set_id: str, response: Response, db=Depends(get_db), price_field: str = 'price_trend'):
    """Value one gallery tile without serializing cards or enrolling a collection."""
    from services.collection_hidden_cards import hidden_key, hidden_keys
    owner = get_admin(db)
    set_row = db.query(Set).filter(Set.id == set_id, visible_set_filter(db, owner.id)).first()
    if not set_row:
        raise HTTPException(404, 'Set not found')
    binder_id = db.query(Binder.id).filter(Binder.user_id == owner.id, Binder.binder_type == 'collection', Binder.catalogue_set_id == set_id).scalar()
    custom = set(db.query(CardVariant.card_id, CardVariant.normalized_name).join(ChecklistEntry, ChecklistEntry.variant_id == CardVariant.id).filter(
        ChecklistEntry.binder_id == binder_id, CardVariant.is_custom.is_(True)).all()) if binder_id else set()
    hidden = hidden_keys(db, owner.id)
    cards = collection_cards(db, set_row)
    pricing = PricingContext(db)
    pricing.prepare(cards)
    entries = []
    for card in cards:
        for option in variant_options(card, price_field=normalize_price_field(price_field), pricing=pricing, collection_set=set_row):
            if not option['is_custom'] or (card.id, option['key']) in custom:
                entries.append({'price_quote': option['price_quote'], 'is_hidden': hidden_key(set_id, binder_id, card.id, option['key']) in hidden})
    response.headers['Cache-Control'] = 'no-store'
    return {'set_id': set_id, 'currency': pricing.currency, **collection_complete_value(entries, pricing)}


@router.get("/collections/{set_id}")
def get_collection_detail(set_id: str, response: Response, db=Depends(get_db), price_field: str = "price_trend"):
    pricing = PricingContext(db)
    price_field = normalize_price_field(price_field)
    owner = get_admin(db)
    set_row = db.get(Set, set_id)
    displayed = configured_display_languages(db)
    if not set_row or displayed is not None and set_row.lang not in displayed:
        raise HTTPException(status_code=404, detail="Set not found")
    binder = db.query(Binder).options(entry_load_options()).filter(Binder.user_id == owner.id, Binder.catalogue_set_id == set_id).first()
    stored = {(entry.variant.card_id, entry.variant.normalized_name): entry for entry in binder.checklist_entries} if binder else {}
    entries = []
    cards = collection_cards(db, set_row)
    pricing.prepare(cards)
    for card in cards:
        for option in variant_options(card, price_field=price_field, pricing=pricing, collection_set=set_row):
            entry = stored.get((card.id, option["key"]))
            if entry:
                entries.append(serialize_entry(entry, price_field, pricing))
            elif not option["is_custom"]:
                entries.append({
                    "id": None, "card": card_payload(card, pricing), "variant": option["name"],
                    "is_hidden": False,
                    "variant_key": option["key"], "is_custom_variant": False,
                    "variant_id": option.get("variant_id"),
                    "required_quantity": 1, "owned_quantity": 0, "missing_quantity": 1,
                    "owned": False, "price": option["price"], "owned_value": 0,
                    "price_quote": option["price_quote"], "currency": pricing.currency,
                    "missing_value": option["price"] or 0,
                })
    response.headers["Cache-Control"] = "no-store"
    summary = list_summary(binder, price_field, pricing) if binder else {"name": set_row.name, "type": "collection", "set_id": set_id, "id": None,
        "owned_value_quote": pricing.total([]), "missing_value_quote": pricing.total([(entry.get("price_quote"), entry["missing_quantity"]) for entry in entries])}
    summary.update(collection_complete_value(entries, pricing))
    annotate_availability(db, entries, owner.id, target=binder, target_entries=stored.values(), public=True)
    return {"list": summary, "entries": annotate_image_overrides(db, entries), "currency": pricing.currency}


@router.post("/collections/{set_id}")
def open_collection(set_id: str, db=Depends(get_db), current_user: User = Depends(get_current_user), price_field: str = "price_trend"):
    binder = ensure_official_collection(db, current_user.id, set_id)
    _commit(db)
    return _detail(binder, normalize_price_field(price_field))


def _custom_variant(variant_id, db, current_user):
    variant = db.query(CardVariant).filter(CardVariant.id == variant_id).with_for_update().first()
    if not variant or not variant.is_custom:
        raise HTTPException(status_code=404, detail="Custom variant not found")
    get_card(db, current_user.id, variant.card_id)
    return variant


def _custom_payload(variant, db, current_user):
    usage = db.query(func.count(ChecklistEntry.id)).join(Binder).filter(
        ChecklistEntry.variant_id == variant.id, Binder.user_id == current_user.id,
    ).scalar() or 0
    return annotate_image_overrides(db, [{"id": variant.id, "variant_id": variant.id, "name": variant.name, "key": variant.normalized_name,
            "price_quote": PricingContext(db).variant(variant),
            "is_custom": True, "price_override": variant.price_override,
            "card": card_payload(variant.card), "usage_count": usage}])[0]


@router.get("/custom-variants")
def get_custom_variants(db=Depends(get_db), current_user: User = Depends(get_current_user)):
    variants = db.query(CardVariant).join(Card).filter(
        CardVariant.is_custom.is_(True), visible_any_card_filter(db, current_user.id, "all"),
    ).options(joinedload(CardVariant.card)).order_by(Card.name, CardVariant.name).all()
    return [_custom_payload(variant, db, current_user) for variant in variants]


@router.post("/custom-variants")
def create_custom_variant(data: CustomVariantCreate, db=Depends(get_db), current_user: User = Depends(get_current_user)):
    card = get_card(db, current_user.id, data.card_id, lock=True)
    freeze_official_variants(card)
    name = " ".join(data.name.split())
    if not name or (data.price_override is not None and not math.isfinite(data.price_override)):
        raise HTTPException(status_code=422, detail="Enter a name and a finite nonnegative price, or leave the price blank")
    if any(normalize_variant_name(variant.name) == normalize_variant_name(name) for variant in card.checklist_variants):
        raise HTTPException(status_code=409, detail="A variant with this name already exists for this printing")
    variant = CardVariant(card=card, name=name, normalized_name=normalize_variant_name(name), is_custom=True, price_override=data.price_override)
    db.add(variant)
    _commit(db)
    return _custom_payload(variant, db, current_user)


@router.put("/custom-variants/{variant_id}")
def update_custom_variant(variant_id: int, data: CustomVariantUpdate, db=Depends(get_db), current_user: User = Depends(get_current_user)):
    variant = _custom_variant(variant_id, db, current_user)
    values = data.dict(exclude_unset=True)
    if "name" in values:
        name = " ".join((values["name"] or "").split())
        if not name:
            raise HTTPException(status_code=422, detail="Enter a variant name")
        if any(other.id != variant.id and normalize_variant_name(other.name) == normalize_variant_name(name) for other in variant.card.checklist_variants):
            raise HTTPException(status_code=409, detail="A variant with this name already exists for this printing")
        variant.name = name
        variant.normalized_name = normalize_variant_name(name)
    if "price_override" in values:
        price = values["price_override"]
        if price is not None and not math.isfinite(price):
            raise HTTPException(status_code=422, detail="Price must be finite")
        variant.price_override = price
    _commit(db)
    return _custom_payload(variant, db, current_user)


@router.delete("/custom-variants/{variant_id}")
def delete_custom_variant(variant_id: int, db=Depends(get_db), current_user: User = Depends(get_current_user)):
    variant = _custom_variant(variant_id, db, current_user)
    from services.graded_collections import variant_in_use
    if variant_in_use(db, variant.id):
        raise HTTPException(409, "Remove this variant from Graded Collections before deleting it")
    if db.query(ChecklistEntry.id).filter(ChecklistEntry.variant_id == variant.id).first():
        raise HTTPException(status_code=409, detail="Remove this custom variant from its lists before deleting it")
    remove_override(db, variant.card_id, variant.id)
    db.delete(variant)
    _commit(db)
    return {"deleted": True}
