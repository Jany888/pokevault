from fastapi import APIRouter, Depends, HTTPException, Query, Response
from fastapi.responses import FileResponse
from sqlalchemy.orm import Session
from pydantic import BaseModel, Field, StrictBool

from api.auth import get_current_user, get_optional_user
from database import get_db
from models import User, Card, Setting, UserSetting
from services import pokedex_visibility
from services.pokedex import aggregate_pokedex, species_detail
from services.pokedex_forms import FORM_FAMILY_PATTERN, get_entry
from services.pokedex_images import cache_path, fetch_image
from services.pokedex_preferences import update_preference

router = APIRouter()


class PokedexEntryUpdate(BaseModel):
    preferred_card_id: str | None = Field(None, min_length=1, max_length=255)
    owned: bool | None = None


class PokedexVisibilityUpdate(BaseModel):
    is_public: StrictBool


class PokedexBulkOwnership(BaseModel):
    entry_ids: list[str] = Field(..., min_items=1, max_items=2000)
    owned: StrictBool


@router.post('/ownership/bulk')
def bulk_ownership(body: PokedexBulkOwnership, lang: str,
                   mode: str = Query('grouped', pattern='^(grouped|forms)$'),
                   db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    import json
    from services.pokedex_preferences import load_preferences, preferred_cards, preference_key, card_matches_entry
    from services.tcgdex_languages import normalize_tcgdex_language, is_supported_tcgdex_language
    language = normalize_tcgdex_language(lang)
    if not is_supported_tcgdex_language(language):
        raise HTTPException(422, 'Choose one card language')
    preferences = load_preferences(db, current_user.id, language, mode)
    cards = preferred_cards(db, current_user.id, language, preferences)
    ids = set(body.entry_ids)
    # Validate the complete request before changing anything. Inventory ownership
    # never chooses a preferred card or completes another language implicitly.
    for entry_id in ids:
        card = cards.get(preferences.get(entry_id, {}).get('preferred_card_id'))
        if card is None or not card_matches_entry(card, entry_id, mode):
            raise HTTPException(422, 'Each selected entry must have a valid preferred card in this language')
    keys = {preference_key(language, mode, entry_id): entry_id for entry_id in ids}
    rows = db.query(UserSetting).filter(UserSetting.user_id == current_user.id, UserSetting.key.in_(keys)).all()
    if len(rows) != len(keys):
        raise HTTPException(409, 'Preferences changed; refresh and try again')
    for row in rows:
        row.value = json.dumps({**preferences[keys[row.key]], 'owned': body.owned}, separators=(',', ':'))
    db.commit()
    return {'updated': len(rows)}


@router.get('/visibility')
def visibility(response: Response, db=Depends(get_db)):
    response.headers['Cache-Control'] = 'no-store'
    return {'is_public': pokedex_visibility.is_public(db)}


@router.put('/visibility')
def set_visibility(body: PokedexVisibilityUpdate, db=Depends(get_db), current_user=Depends(get_current_user)):
    row = db.get(Setting, pokedex_visibility.KEY)
    if row is None:
        row = Setting(key=pokedex_visibility.KEY)
        db.add(row)
    row.value = 'true' if body.is_public else 'false'
    db.commit()
    return {'is_public': body.is_public}


@router.get("")
def get_pokedex(
    generation: int | None = Query(None, ge=1, le=9),
    region: str | None = None,
    status: str = Query("all", pattern="^(all|owned|missing|missing_preferred)$"),
    search: str | None = None,
    mode: str = Query("grouped", pattern="^(grouped|forms)$"),
    form_family: str = Query("all", pattern=FORM_FAMILY_PATTERN),
    lang: str | None = None,
    response: Response = None,
    db: Session = Depends(get_db),
    current_user: User | None = Depends(get_optional_user),
):
    if response is not None:
        response.headers['Cache-Control'] = 'no-store'
    owner, language = pokedex_visibility.reader(db, current_user, lang)
    return aggregate_pokedex(
        db,
        owner.id,
        language=language,
        generation=generation,
        region=region,
        status=status,
        search=search,
        mode=mode,
        form_family=form_family,
    )


@router.get("/images/{kind}/{entry_id}.png", include_in_schema=False)
def get_species_image(kind: str, entry_id: str):
    """Serve a persistent local image, populating a missing cache entry lazily."""
    entry = get_entry(entry_id)
    if kind not in {"sprites", "artwork"} or not entry:
        raise HTTPException(status_code=404, detail="Image not found")
    image_id = int(entry.get("image_id") or entry["dex_id"])
    try:
        path = cache_path(kind, image_id)
        if not path.is_file():
            path = fetch_image(kind, image_id)
    except Exception:
        path = None
    if not path or not path.is_file():
        raise HTTPException(status_code=404, detail="Image not found")
    return FileResponse(
        path,
        media_type="image/png",
        headers={"Cache-Control": "public, max-age=604800"},
    )


@router.get("/{entry_id}")
def get_species(
    entry_id: str,
    lang: str | None = None,
    mode: str | None = Query(None, pattern="^(grouped|forms)$"),
    response: Response = None,
    db: Session = Depends(get_db),
    current_user: User | None = Depends(get_optional_user),
):
    if response is not None:
        response.headers['Cache-Control'] = 'no-store'
    owner, language = pokedex_visibility.reader(db, current_user, lang)
    result = species_detail(
        db, owner.id, entry_id,
        language=language, mode=mode,
    )
    if not result:
        raise HTTPException(status_code=404, detail="Pokémon not found")
    return result


@router.get('/{entry_id}/cards')
def species_cards(entry_id: str, response: Response, lang: str | None = None, mode: str = Query('grouped', pattern='^(grouped|forms)$'),
                  page: int = Query(1, ge=1), page_size: int = Query(2000, ge=1, le=2000), db=Depends(get_db), current_user=Depends(get_optional_user)):
    from sqlalchemy.orm import joinedload, selectinload
    from services.card_visibility import visible_card_filter
    from services.pokedex_preferences import card_matches_entry
    from services.checklists import card_payload, variant_options
    from services.catalogue_prices import PricingContext
    from services.catalogue_ordering import order_cards_by_release
    from services.card_image_overrides import annotate_image_overrides
    from services.card_availability import annotate_availability
    owner, language = pokedex_visibility.reader(db, current_user, lang)
    if not get_entry(entry_id):
        raise HTTPException(404, 'Pokémon not found')
    query = db.query(Card).filter(Card.is_custom.is_(False), visible_card_filter(db, owner.id, language))
    if language != 'all':
        query = query.filter(Card.lang == language)
    identities = query.with_entities(Card.id, Card.name, Card.dex_ids, Card.pokedex_entry_ids, Card.supertype, Card.tcg_card_id)
    ids = [row.id for row in identities if card_matches_entry(row, entry_id, mode)]
    query = query.filter(Card.id.in_(ids))
    total = query.count()
    cards = order_cards_by_release(query, db).options(joinedload(Card.set_ref), selectinload(Card.checklist_variants)).offset((page - 1) * page_size).limit(page_size).all()
    pricing = PricingContext(db)
    result = []
    for card in cards:
        payload = card_payload(card, pricing, include_details=True)
        payload['variants'] = [variant for variant in variant_options(card, pricing=pricing) if not variant['is_custom']]
        result.append(payload)
    response.headers['Cache-Control'] = 'no-store'
    annotate_availability(db, result, owner.id, public=current_user is None)
    return {'data': annotate_image_overrides(db, result), 'total_count': total, 'page': page, 'page_size': page_size}


@router.put("/{entry_id}")
def update_species(
    entry_id: str,
    data: PokedexEntryUpdate,
    lang: str,
    mode: str = Query("grouped", pattern="^(grouped|forms)$"),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    updates = data.dict(exclude_unset=True)
    if not updates:
        raise HTTPException(status_code=422, detail="No Pokédex changes supplied")
    language = update_preference(db, current_user.id, entry_id, lang, mode, updates)
    return species_detail(db, current_user.id, entry_id, language=language, mode=mode)
