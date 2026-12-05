import json
from typing import Annotated, Literal

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query, Response
from pydantic import BaseModel, ConfigDict, Field, StrictBool, StrictInt
from sqlalchemy.orm import joinedload
from sqlalchemy import String, cast, literal

from api.auth import get_current_user
from database import get_db
from models import Card, CardVariant, ImageCache, Set, Setting, User
from services.card_image_overrides import annotate_image_overrides, get_override
from services.card_visibility import get_configured_sync_languages
from services.checklists import card_payload, freeze_official_variants, get_card
from services.catalogue_prices import PricingContext
from services.variant_artwork import configuration, save_configuration
from services.variant_artwork_store import PREFIX, get_image, record, remove_image, save_record
from services.tcgdex_languages import SUPPORTED_TCGDEX_LANGUAGES, normalize_tcgdex_language

router = APIRouter()


class ArtworkJob(BaseModel):
    model_config = ConfigDict(extra="forbid")
    set_id: str | None = Field(None, min_length=1, max_length=255)
    # Accepted for older clients; the cutoff is derived automatically now.
    main_total: StrictInt | None = Field(None, ge=1, le=99999, deprecated=True)
    set_url: str | None = Field(None, max_length=300)
    include_standard: StrictBool = False
    refresh: StrictBool = False


class ReviewAdd(BaseModel):
    model_config = ConfigDict(extra="forbid")
    card_id: str = Field(min_length=1, max_length=255)
    variant_key: str = Field(min_length=1, max_length=255)


class ReviewAction(BaseModel):
    model_config = ConfigDict(extra="forbid")
    action: Literal["dismiss", "reset", "reopen"]


@router.get("/options")
def options(db=Depends(get_db), current_user: User = Depends(get_current_user)):
    languages = get_configured_sync_languages(db)
    sets = db.query(Set).filter(Set.lang.in_(languages), Set.tcg_set_id.startswith("tcgc")).order_by(Set.release_date.desc(), Set.name).all()
    # Options are fetched once on opening Settings; records stay out of the normal settings payload.
    review_languages = {lang for lang, in db.query(Card.lang).join(CardVariant).join(Setting, Setting.key == literal(PREFIX) + cast(CardVariant.id, String)).distinct()}
    available = set(languages) | review_languages
    return {"sets": [{"id": row.id, "name": row.name, "lang": row.lang, **configuration(db, row)} for row in sets],
            'languages': [lang for lang in SUPPORTED_TCGDEX_LANGUAGES if lang in available]}


@router.post("/jobs")
def queue_job(body: ArtworkJob, background_tasks: BackgroundTasks, db=Depends(get_db), current_user: User = Depends(get_current_user)):
    try:
        from services.sync_jobs import enqueue, kick
        options = {"set_id": body.set_id}
        if body.set_id is None:
            if body.set_url is not None:
                raise ValueError("Choose a single collection to change its PriceCharting set URL")
        else:
            row = db.get(Set, body.set_id)
            if not row or row.lang not in get_configured_sync_languages(db) or not (row.tcg_set_id or "").startswith("tcgc"):
                raise ValueError("Choose a collection in an enabled card language")
            values = {"set_url": body.set_url} if body.set_url is not None else {}
            options["artwork_config"] = save_configuration(db, row, values)
        result = enqueue(db, "variant_artwork", start=False, **options, include_standard=body.include_standard, replace=body.refresh, refresh_index=body.refresh)
    except ValueError as error:
        raise HTTPException(422, str(error)) from None
    background_tasks.add_task(kick, db.get_bind())
    return result


@router.get("/reviews")
def reviews(status: Literal["review", "downloaded", "dismissed", "manual", "all"] = "review", set_id: str | None = None,
            page: int = Query(1, ge=1), q: Annotated[str, Query(max_length=255)] = '', lang: str = 'all', regex: bool = False,
            db=Depends(get_db), current_user: User = Depends(get_current_user)):
    records = []
    pricing = PricingContext(db)
    query = (db.query(Setting).join(CardVariant, Setting.key == literal(PREFIX) + cast(CardVariant.id, String))
             .join(Card, CardVariant.card_id == Card.id).outerjoin(Card.set_ref)
             .filter(Setting.key.startswith(PREFIX)))
    language = normalize_tcgdex_language(lang)
    if language != 'all':
        if language not in SUPPORTED_TCGDEX_LANGUAGES:
            raise HTTPException(422, 'Choose a supported image review language')
        query = query.filter(Card.lang == language)
    fields = [Card.name, Card.number, Card.id, Card.set_id, Card.lang, CardVariant.name, Set.name, Set.abbreviation]
    matcher = None
    if regex and q:
        from services.artwork_review_search import ArtworkReviewPattern
        try:
            matcher = ArtworkReviewPattern(q)
        except ValueError as error:
            raise HTTPException(422, str(error)) from None
        query = query.add_columns(*fields)
    elif q.strip():
        from services.catalogue_search import text_fields_match
        query = query.filter(text_fields_match(db, fields, q))
    for result in query:
        row = result[0] if matcher else result
        try:
            item = json.loads(row.value)
        except (ValueError, TypeError):
            continue
        if not isinstance(item, dict) or not isinstance(item.get('variant_id'), int) or set_id and item.get('set_id') != set_id:
            continue
        if matcher:
            try:
                if not matcher.matches(result[1:]):
                    continue
            except ValueError as error:
                raise HTTPException(422, str(error)) from None
        records.append(item)
    # Old imports or a concurrent review update can leave a pending record for
    # an image that has already been corrected elsewhere. Resolve its effective
    # status without rewriting history or reading any image blobs.
    from services.card_image_overrides import UPLOAD_PREFIX, image_key as upload_key
    uploads = {key for key, in db.query(ImageCache.image_key).filter(ImageCache.image_key.startswith(UPLOAD_PREFIX))} if records else set()
    for item in records:
        card_id = item.get('card_id')
        if isinstance(card_id, str) and item.get('status') == 'review' and (upload_key(card_id, item['variant_id']) in uploads or
                not item.get('use_catalogue_image') and upload_key(card_id) in uploads):
            item.update(status='manual', reason='Your uploaded correction takes priority')
    counts = {name: sum(item.get("status") == name for item in records) for name in ("review", "downloaded", "dismissed", "manual")}
    selected = sorted([item for item in records if status == "all" or item.get("status") == status], key=lambda item: item.get("updated_at", ""), reverse=True)
    items = selected[(page - 1) * 20:page * 20]
    ids = [item["variant_id"] for item in items]
    variants = {variant.id: variant for variant in db.query(CardVariant).options(joinedload(CardVariant.card).joinedload(Card.set_ref)).filter(CardVariant.id.in_(ids))}
    payload = []
    for item in items:
        variant = variants.get(item["variant_id"])
        if variant is None:
            continue
        payload.append({**item, "variant": variant.name, "variant_key": variant.normalized_name,
                        "card": card_payload(variant.card, pricing), "price_quote": pricing.variant(variant, "price_trend"),
                        "has_downloaded_image": get_image(db, variant.card_id, variant.id) is not None})
    annotate_image_overrides(db, payload)
    return {"items": payload, "counts": counts, "total": len(selected), "page": page, "page_size": 20}


@router.post("/reviews")
def add_review(body: ReviewAdd, db=Depends(get_db), current_user: User = Depends(get_current_user)):
    card = get_card(db, current_user.id, body.card_id, lock=True, include_hidden=True)
    freeze_official_variants(card)
    db.flush()
    variant = next((variant for variant in card.checklist_variants if variant.normalized_name == body.variant_key), None)
    if variant is None:
        raise HTTPException(422, "Choose an available variant of this card")
    manual = get_override(db, card.id, variant.id) or get_override(db, card.id)
    from services.artwork_history import snapshot
    snapshot(db, card.id, variant.id, 'Add to image review')
    result = save_record(db, variant, "manual" if manual else "review", "Manually added for image review", set_id=card.set_ref.id if card.set_ref else None)
    db.commit()
    return result


@router.put("/reviews/{variant_id}")
def update_review(variant_id: int, body: ReviewAction, db=Depends(get_db), current_user: User = Depends(get_current_user)):
    variant = db.get(CardVariant, variant_id)
    if variant is None or not record(db, variant_id):
        raise HTTPException(404, "Review entry not found")
    get_card(db, current_user.id, variant.card_id, include_hidden=True)
    from services.artwork_history import snapshot
    snapshot(db, variant.card_id, variant.id, {'dismiss': 'Confirm current image', 'reopen': 'Reopen image review', 'reset': 'Remove downloaded correction'}[body.action])
    if body.action == "reset":
        remove_image(db, variant)
    result = save_record(db, variant, "review" if body.action == "reopen" else "dismissed",
                         "Ready for another matching attempt" if body.action == "reopen" else "Downloaded correction removed; keeping current artwork" if body.action == "reset" else "Dismissed by administrator")
    db.commit()
    return result


@router.get('/history')
def history(response: Response, page: int = Query(1, ge=1), q: str = Query('', max_length=255), db=Depends(get_db), current_user=Depends(get_current_user)):
    from services.artwork_history import PREFIX
    from services.text_search import strip_diacritics
    words = strip_diacritics(q).casefold().split()
    items = []
    for row in db.query(Setting).filter(Setting.key.startswith(PREFIX)):
        item = json.loads(row.value)
        text = strip_diacritics(' '.join(str(item.get(key) or '') for key in ['card_name', 'number', 'card_id', 'variant', 'action'])).casefold()
        if all(word in text for word in words):
            items.append(item)
    items.sort(key=lambda item: item['created_at'], reverse=True)
    response.headers['Cache-Control'] = 'no-store'
    return {'items': items[(page - 1) * 20:page * 20], 'total': len(items), 'page': page, 'page_size': 20}


@router.post('/history/{identifier}/restore')
def undo_artwork(identifier: str, db=Depends(get_db), current_user=Depends(get_current_user)):
    from services import artwork_history
    item = artwork_history.get(db, identifier)
    if not item:
        raise HTTPException(404, 'History entry not found')
    card = get_card(db, current_user.id, item['card_id'], lock=True, include_hidden=True)
    if item['variant_id'] is not None and not any(variant.id == item['variant_id'] for variant in card.checklist_variants):
        raise HTTPException(404, 'The original card variant no longer exists')
    artwork_history.restore(db, item)
    return {'restored': True}


@router.get('/history/{identifier}/image/{kind}')
def history_image(identifier: str, kind: Literal['manual', 'downloaded'], db=Depends(get_db), current_user=Depends(get_current_user)):
    from models import ImageCache
    from services import artwork_history
    item = artwork_history.get(db, identifier)
    if not item:
        raise HTTPException(404, 'History entry not found')
    get_card(db, current_user.id, item['card_id'], include_hidden=True)
    image = db.query(ImageCache).filter(ImageCache.image_key == f'{artwork_history.IMAGE_PREFIX}{identifier}:{kind}').first()
    if image is None:
        raise HTTPException(404, 'Previous image is unavailable')
    return Response(content=image.data, media_type=image.content_type, headers={'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff'})
