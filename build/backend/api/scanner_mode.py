import asyncio
from typing import Literal
from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, UploadFile
from pydantic import BaseModel, Field
from database import get_db
from api.auth import get_current_user
from models import Setting
from services.scan_storage import MAX_FILE_BYTES, ScanUploadError, read_limited_upload, sanitize_image_bytes
from services.scanner_availability import PUBLIC_KEY, is_enabled, is_public_enabled, scanner_engine
from services import image_hash_scanner as hash_scanner
from services.tcgdex_languages import normalize_tcgdex_language

router = APIRouter()

ENGINES = ('ai', 'image_hash')


class ScannerMode(BaseModel):
    engine: Literal['ai', 'image_hash']
    language: Literal['auto', 'en', 'ja', 'ko', 'zh', 'zh-cn', 'zh-tw', 'id', 'de', 'fr', 'es', 'it', 'pt'] = 'auto'
    minimum_match: int = Field(hash_scanner.DEFAULT_MINIMUM_MATCH, ge=hash_scanner.MIN_MATCH_PERCENT, le=hash_scanner.MAX_MATCH_PERCENT)
    public_enabled: bool | None = None


class PublicScannerToggle(BaseModel):
    enabled: bool


def mode(db):
    from services.card_visibility import get_configured_sync_languages
    languages = get_configured_sync_languages(db)
    raw_language = (db.get(Setting, 'image_hash_language') or Setting(value='auto')).value
    language = 'auto' if raw_language == 'auto' else normalize_tcgdex_language(raw_language)
    if language != 'auto' and language not in languages:
        language = 'auto'
    raw_min = (db.get(Setting, 'image_hash_minimum_match') or Setting(value=str(hash_scanner.DEFAULT_MINIMUM_MATCH))).value
    return {
        'engine': scanner_engine(db),
        'enabled': is_enabled(db),
        'public_enabled': is_public_enabled(db),
        'engines': list(ENGINES),
        'language': language,
        'languages': languages,
        'minimum_match': hash_scanner.clamp_minimum_match(raw_min),
        'recommended_minimum_match': hash_scanner.DEFAULT_MINIMUM_MATCH,
    }


@router.get('/public-scanner')
def get_public_scanner_status(db=Depends(get_db)):
    """Public read-only availability metadata for the local Image-Hash guest scanner."""
    from services.card_visibility import get_configured_display_languages, get_configured_sync_languages
    sync_languages = get_configured_sync_languages(db)
    display_languages = get_configured_display_languages(db)
    languages = [lang for lang in sync_languages if lang in display_languages] or display_languages
    raw_language = (db.get(Setting, 'image_hash_language') or Setting(value='auto')).value
    language = 'auto' if raw_language == 'auto' else normalize_tcgdex_language(raw_language)
    if language != 'auto' and language not in languages:
        language = 'auto'
    hash_status = hash_scanner.status(db.get_bind())
    return {
        'enabled': is_public_enabled(db),
        'available': bool(hash_status.get('available')),
        'indexed_cards': int(hash_status.get('indexed_cards') or 0),
        'language': language,
        'languages': languages,
    }


@router.put('/scanner/public')
def set_public_scanner(body: PublicScannerToggle, db=Depends(get_db), user=Depends(get_current_user)):
    row = db.get(Setting, PUBLIC_KEY)
    value = 'true' if body.enabled else 'false'
    if row:
        row.value = value
    else:
        db.add(Setting(key=PUBLIC_KEY, value=value))
    db.commit()
    return mode(db)


@router.get('/scanner/mode')
def get_mode(db=Depends(get_db), user=Depends(get_current_user)):
    return mode(db)


@router.put('/scanner/mode')
def save_mode(body: ScannerMode, db=Depends(get_db), user=Depends(get_current_user)):
    from services.card_visibility import get_configured_sync_languages
    language = 'auto' if body.language == 'auto' else normalize_tcgdex_language(body.language)
    if body.engine == 'image_hash' and language != 'auto' and language not in get_configured_sync_languages(db):
        raise HTTPException(422, 'Select a language enabled in Settings → Data & Sync.')
    updates = {
        'scanner_engine': body.engine,
        'scanner_enabled': 'true',
        'image_hash_language': language,
        'image_hash_minimum_match': str(body.minimum_match),
    }
    if body.public_enabled is not None:
        updates[PUBLIC_KEY] = 'true' if body.public_enabled else 'false'
    for key, value in updates.items():
        row = db.get(Setting, key)
        if row: row.value = value
        else: db.add(Setting(key=key, value=value))
    db.commit()
    from services.scheduler import configure_scanner
    configure_scanner(True)
    return mode(db)


@router.get('/scanner/image-hash/status')
def get_image_hash_status(db=Depends(get_db), user=Depends(get_current_user)):
    return hash_scanner.status(db.get_bind())


@router.post('/scanner/image-hash/index')
def build_image_hash_index(rebuild: bool = Query(False), db=Depends(get_db), user=Depends(get_current_user)):
    try:
        return hash_scanner.start(db.get_bind(), rebuild=rebuild)
    except RuntimeError as exc:
        raise HTTPException(503, str(exc)) from None


@router.delete('/scanner/image-hash/index')
def cancel_image_hash_index(db=Depends(get_db), user=Depends(get_current_user)):
    return hash_scanner.cancel(db.get_bind())


@router.get('/scanner/image-hash/lab/latest')
def get_latest_image_hash_lab(db=Depends(get_db), user=Depends(get_current_user)):
    if getattr(user, 'role', None) != 'admin':
        raise HTTPException(403, 'Admin access required')
    return {'report': hash_scanner.get_last_lab_report(db.get_bind())}


@router.post('/scanner/image-hash/lab')
async def run_image_hash_lab(
    file: UploadFile = File(...),
    expected_card_id: str | None = Form(None),
    language: str = Form('auto'),
    minimum_match: int = Form(hash_scanner.DEFAULT_MINIMUM_MATCH),
    save_last: bool = Form(True),
    db=Depends(get_db),
    user=Depends(get_current_user),
):
    if getattr(user, 'role', None) != 'admin':
        raise HTTPException(403, 'Admin access required')
    try:
        raw_image = await read_limited_upload(file, remaining_job_bytes=MAX_FILE_BYTES)
        sanitized = sanitize_image_bytes(raw_image)
    except ScanUploadError as exc:
        raise HTTPException(400, str(exc)) from None
    try:
        return await asyncio.to_thread(
            hash_scanner.analyze_lab,
            db,
            sanitized.data,
            expected_card_id=expected_card_id,
            language=language,
            minimum=minimum_match,
            save_last=save_last,
        )
    except RuntimeError as exc:
        raise HTTPException(503, str(exc)) from None
