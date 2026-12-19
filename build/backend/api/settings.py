import logging
import json
import os
import re

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import Response
from pydantic import BaseModel, StrictBool, Field, ConfigDict
from api.auth import get_current_user
from sqlalchemy.orm import Session, sessionmaker
from database import get_db
from models import CollectionCardPhoto, Setting, UserSetting, User
from services.debug_logging import configure_debug_logging, get_debug_log_path
from services.fetch_diagnostics import clear_fetch_failures, read_fetch_failures
from services.digital_sets import DIGITAL_SETS_SETTING_KEY, refresh_digital_catalogue_flags
from services.exchange_rates import (
    CurrencyMetadataUnavailable,
    ExchangeRateError,
    ExchangeRateUnavailable,
    get_currency_metadata,
    get_exchange_rate as get_cached_exchange_rate,
    normalize_currency_pair,
)
from services.card_visibility import DISPLAY_LANGUAGES_KEY, get_visible_filter_languages
from services.tcgcollector import REGIONS, SYNC_LANGUAGE_HELP
from services.catalogue_prices import DISPLAY_CURRENCY_KEY, public_pricing_settings
from services.slsp_rates import RATE_TYPES
from services.public_profile_feature import PUBLIC_PROFILES_SETTING_KEY
from services.scanner_availability import KEY as SCANNER_ENABLED_KEY
from services.tcgdex_languages import (
    DEFAULT_TCGDEX_SYNC_LANGUAGES,
    supported_tcgdex_language_payload,
    validate_tcgdex_sync_languages,
)
from services.scan_trace import (
    SCAN_DIAGNOSTICS_SETTING_KEY,
    delete_user_traces,
    trace_available,
    trace_deletion_available,
)

from services.scan_providers import (
    SCANNER_CUSTOM_MODEL_SETTINGS, SCANNER_CAPABILITY_SETTINGS,
    SCANNER_MODEL_SETTINGS, SCANNER_REQUEST_TIMEOUT_SETTINGS,
    SCANNER_GEMINI_FALLBACK_SETTING_KEY, SCANNER_PROVIDER_SETTING,
)

router = APIRouter()
from api.scanner_mode import router as scanner_mode_router
from api.ai_scanner_settings import router as ai_scanner_router
router.include_router(scanner_mode_router)
router.include_router(ai_scanner_router)
logger = logging.getLogger(__name__)
PHOTO_PREFERENCE_SETTING_KEY = "prefer_own_card_photos"

PER_USER_KEYS = {
    "language", "price_primary", "price_display",
    "set_overview_filters", "hidden_set_ids",
    "telegram_bot_token", "telegram_chat_id", "telegram_enabled",
    "price_alerts_enabled", "price_alert_threshold",
    "gemini_api_key", "trainer_name", "portfolio_display_mode",
    "openai_api_key",
    SCANNER_PROVIDER_SETTING, *SCANNER_MODEL_SETTINGS.values(),
    *SCANNER_REQUEST_TIMEOUT_SETTINGS.values(),
    *SCANNER_CUSTOM_MODEL_SETTINGS.values(),
    *SCANNER_CAPABILITY_SETTINGS.values(),
    SCAN_DIAGNOSTICS_SETTING_KEY, PHOTO_PREFERENCE_SETTING_KEY,
    SCANNER_GEMINI_FALLBACK_SETTING_KEY,
}

MANAGED_SCANNER_KEYS = {
    "gemini_api_key",
    "openai_api_key",
    SCANNER_PROVIDER_SETTING,
    *SCANNER_MODEL_SETTINGS.values(),
    *SCANNER_REQUEST_TIMEOUT_SETTINGS.values(),
    *SCANNER_CUSTOM_MODEL_SETTINGS.values(),
    *SCANNER_CAPABILITY_SETTINGS.values(),
    # Prevent the removed PR prototype settings from being recreated through
    # the legacy generic endpoint.
    "scanner_model",
    "scanner_visual_verification",
}


# Settings that must not be written through the generic settings endpoints,
# because changing them has constraints the dedicated endpoint owns. Writing
# multi_user_mode directly would bypass the USER_MODE environment lock and the
# confirmation shown by the settings page.
DEDICATED_ENDPOINT_KEYS = {
    "contact_info": {"label": "Contact information", "endpoint": "/api/settings/contacts"},
    "multi_user_mode": {
        "label": "Multi-user mode",
        "endpoint": "/api/auth/mode",
    },
}


def _refuse_dedicated_setting(key: str) -> None:
    dedicated = DEDICATED_ENDPOINT_KEYS.get(key)
    if dedicated:
        raise HTTPException(
            status_code=409,
            detail=(
                f"{dedicated['label']} can only be changed through "
                f"{dedicated['endpoint']}"
            ),
        )


PUBLIC_TOOL_SETTING_KEYS = (
    "public_shops_enabled",
    "public_proxies_enabled",
    "public_scanner_enabled",
    "public_binder_planner_enabled",
    "public_trade_calculator_enabled",
    "public_logo_generator_enabled",
)

ADMIN_ONLY_KEYS = {
    SCANNER_ENABLED_KEY,
    *PUBLIC_TOOL_SETTING_KEYS,
    "contact_info",
    "pokedex_is_public",
    "pokedex_binder_mode",
    "currency", "fx_rate_type", "preferred_price_source",
    "full_sync_interval_days", "price_sync_interval_minutes", "multi_user_mode",
    "tcgdex_sync_languages", DISPLAY_LANGUAGES_KEY, "debug_mode",
    "cross_language_price_fallback", "cross_language_image_fallback",
    DIGITAL_SETS_SETTING_KEY,
    PUBLIC_PROFILES_SETTING_KEY,
}

DEFAULT_SETTINGS = {
    SCANNER_ENABLED_KEY: "false",
    "public_shops_enabled": "true",
    "public_proxies_enabled": "true",
    "public_scanner_enabled": "true",
    "public_binder_planner_enabled": "true",
    "public_trade_calculator_enabled": "true",
    "public_logo_generator_enabled": "true",
    "trainer_name": "TRAINER",
    "full_sync_interval_days": "5",
    "price_sync_interval_minutes": "30",
    "telegram_enabled": "false",
    "telegram_chat_id": "",
    "price_alerts_enabled": "false",
    "price_alert_threshold": "10",
    "language": "en",
    "currency": "EUR",
    "fx_rate_type": "exchangeRate",
    "price_primary": "trend",
    "preferred_price_source": "pricecharting",
    "portfolio_display_mode": "portfolio_value",
    "pokedex_binder_mode": "per_generation",
    "price_display": '["trend", "avg", "avg1", "avg7", "avg30", "low"]',
    "set_overview_filters": "{}",
    "hidden_set_ids": "[]",
    "tcgdex_sync_languages": "en",
    DIGITAL_SETS_SETTING_KEY: "true",
    "cross_language_price_fallback": "true",
    "cross_language_image_fallback": "true",
    "debug_mode": "false",
    PUBLIC_PROFILES_SETTING_KEY: "false",
    SCAN_DIAGNOSTICS_SETTING_KEY: "false",
    PHOTO_PREFERENCE_SETTING_KEY: "false",
    SCANNER_GEMINI_FALLBACK_SETTING_KEY: "false",
}


def _normalize_tcgdex_sync_languages(value) -> str:
    try:
        selected = [lang for lang in validate_tcgdex_sync_languages(value).split(",") if lang in REGIONS]
        if not selected:
            raise ValueError(SYNC_LANGUAGE_HELP)
        return ",".join(selected)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


def _coerce_setting_value(key: str, value) -> str:
    if key == "preferred_price_source":
        if not isinstance(value, str) or value not in {"pricecharting", "tcgcollector"}:
            raise HTTPException(422, "Choose PriceCharting or TCGCollector")
        return value
    if key == "currency":
        try:
            return normalize_currency_pair(value, "EUR")[0]
        except ExchangeRateError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from None
    if key == "fx_rate_type":
        if not isinstance(value, str) or value not in RATE_TYPES:
            raise HTTPException(status_code=422, detail="Choose SLSP Devízy or Valuty rates")
        return value
    if key == "language":
        return "en"
    if key == "tcgdex_sync_languages":
        return _normalize_tcgdex_sync_languages(value)
    if key == DISPLAY_LANGUAGES_KEY:
        try:
            return validate_tcgdex_sync_languages(value)
        except ValueError as error:
            raise HTTPException(422, 'Select at least one supported display language') from error
    if key in {
        SCANNER_ENABLED_KEY,
        *PUBLIC_TOOL_SETTING_KEYS,
        "debug_mode", "cross_language_price_fallback",
        "cross_language_image_fallback", DIGITAL_SETS_SETTING_KEY,
        PUBLIC_PROFILES_SETTING_KEY, SCAN_DIAGNOSTICS_SETTING_KEY,
        PHOTO_PREFERENCE_SETTING_KEY,
        SCANNER_GEMINI_FALLBACK_SETTING_KEY,
    }:
        return "true" if str(value).lower() in {"true", "1", "yes", "on"} else "false"
    if key == "portfolio_display_mode":
        normalized = str(value).strip().lower()
        if normalized not in {"portfolio_value", "capital_invested"}:
            raise HTTPException(status_code=422, detail="portfolio_display_mode is invalid")
        return normalized
    if key == "pokedex_binder_mode":
        normalized = str(value).strip().lower()
        if normalized not in {"per_generation", "national"}:
            raise HTTPException(status_code=422, detail="pokedex_binder_mode must be per_generation or national")
        return normalized
    return str(value)


def _apply_setting_side_effect(db: Session, key: str, value: str) -> None:
    if key in {"full_sync_interval_days", "price_sync_interval_minutes"}:
        from services.fetch_schedules import configuration, save
        name = "catalogue" if key == "full_sync_interval_days" else "prices"
        try:
            save(db, name, int(float(value) * (1440 if name == "catalogue" else 1)), configuration(db)[name]["enabled"], commit=False)
        except (ValueError, TypeError, OverflowError):
            raise HTTPException(422, "Choose a valid fetch interval up to 30 days") from None
    if key == "debug_mode":
        enabled = value == "true"
        configure_debug_logging(enabled)
        logger.info("Debug mode setting changed to %s", enabled)
    elif key == DIGITAL_SETS_SETTING_KEY:
        result = refresh_digital_catalogue_flags(db)
        logger.info(
            "Digital set visibility changed to %s; marked %s digital sets and %s digital cards",
            value == "true",
            result["sets_marked"],
            result["cards_marked"],
        )


def _is_admin(db: Session, user_id: int) -> bool:
    user = db.query(User).filter(User.id == user_id).first()
    return user is not None and user.role == "admin"


def _get_user_settings(db: Session, user_id: int) -> dict:
    """Get all settings for a user: per-user from user_settings, global from settings."""
    result = {}

    # Only load admin-only keys from global settings
    for row in db.query(Setting).filter(Setting.key.in_(ADMIN_ONLY_KEYS)).all():
        if row.key in ADMIN_ONLY_KEYS:
            result[row.key] = row.value

    # Load this user's own settings
    for row in db.query(UserSetting).filter(UserSetting.user_id == user_id).all():
        if row.key not in MANAGED_SCANNER_KEYS and row.key not in ADMIN_ONLY_KEYS and not row.key.startswith("pokedex:"):
            result[row.key] = row.value

    result.update({key: value for key, value in public_pricing_settings(db).items() if key != "price_primary"})

    # Env var fallback ONLY for admin — other users get empty defaults
    if _is_admin(db, user_id):
        if "telegram_bot_token" not in result:
            env_token = os.environ.get("TELEGRAM_BOT_TOKEN", "")
            if env_token:
                result["telegram_bot_token"] = env_token
        if "telegram_chat_id" not in result:
            env_chat_id = os.environ.get("TELEGRAM_CHAT_ID", "")
            if env_chat_id:
                result["telegram_chat_id"] = env_chat_id

    for key, value in DEFAULT_SETTINGS.items():
        result.setdefault(key, value)
    result["scan_diagnostics_available"] = "true" if trace_available() else "false"
    result["scan_diagnostics_deletion_available"] = (
        "true" if trace_deletion_available() else "false"
    )

    result["language"] = "en"
    result[DISPLAY_LANGUAGES_KEY] = ','.join(get_visible_filter_languages(db, user_id))
    return result


@router.get("/")
def get_settings(db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    return _get_user_settings(db, current_user.id)


@router.get("/tcgdex-languages")
def get_tcgdex_languages(current_user: User = Depends(get_current_user)):
    return {
        "languages": [item for item in supported_tcgdex_language_payload() if item["code"] in REGIONS],
        "default": list(DEFAULT_TCGDEX_SYNC_LANGUAGES),
        "english_fallback": "en",
    }


@router.get("/tcgdex-filter-languages")
def get_tcgdex_filter_languages(db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    visible_codes = set(get_visible_filter_languages(db, current_user.id))
    return {
        "languages": [
            language for language in supported_tcgdex_language_payload()
            if language["code"] in visible_codes
        ],
    }


@router.put("/")
def update_settings(data: dict, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    if MANAGED_SCANNER_KEYS.intersection(data):
        raise HTTPException(
            status_code=409,
            detail="Use the atomic scanner configuration endpoint for scanner settings.",
        )
    pending_side_effects = []
    for key, value in data.items():
        _refuse_dedicated_setting(key)
        coerced_value = _coerce_setting_value(key, value)
        if key in ADMIN_ONLY_KEYS:
            if current_user.role != "admin":
                if key == PUBLIC_PROFILES_SETTING_KEY:
                    raise HTTPException(status_code=403, detail="Admin only")
                continue
            stored_key = DISPLAY_CURRENCY_KEY if key == "currency" else key
            row = db.query(Setting).filter(Setting.key == stored_key).first()
            if row:
                row.value = coerced_value
            else:
                db.add(Setting(key=stored_key, value=coerced_value))
            pending_side_effects.append((key, coerced_value))
        else:
            row = db.query(UserSetting).filter(
                UserSetting.user_id == current_user.id, UserSetting.key == key
            ).first()
            if row:
                row.value = coerced_value
            else:
                db.add(UserSetting(user_id=current_user.id, key=key, value=coerced_value))
    for key, value in pending_side_effects:
        _apply_setting_side_effect(db, key, value)
    db.commit()
    for key, value in pending_side_effects:
        if key == SCANNER_ENABLED_KEY:
            from services.scheduler import configure_scanner
            configure_scanner(value == 'true')
        elif key == "tcgdex_sync_languages":
            from services.image_hash_scanner import mark_languages_changed
            mark_languages_changed(db.get_bind())
    return _get_user_settings(db, current_user.id)


@router.get("/fetch-log")
def get_fetch_log(response: Response, limit: int = Query(100, ge=1, le=200), status: int | None = Query(None, ge=100, le=599), current_user: User = Depends(get_current_user)):
    if current_user.role != "admin":
        raise HTTPException(status_code=403, detail="Admin only")
    response.headers["Cache-Control"] = "no-store"
    return read_fetch_failures(limit=limit, status=status)


@router.get("/fetch-log/download")
def download_fetch_log(current_user: User = Depends(get_current_user)):
    if current_user.role != "admin":
        raise HTTPException(status_code=403, detail="Admin only")
    events = read_fetch_failures(limit=2000)["events"]
    content = "\n".join(json.dumps(event, ensure_ascii=True) for event in events) + ("\n" if events else "")
    return Response(content=content, media_type="application/x-ndjson", headers={
        "Content-Disposition": 'attachment; filename="fetch-failures.jsonl"', "Cache-Control": "no-store",
    })


@router.delete("/fetch-log")
def delete_fetch_log(current_user: User = Depends(get_current_user)):
    if current_user.role != "admin":
        raise HTTPException(status_code=403, detail="Admin only")
    try:
        clear_fetch_failures()
    except OSError:
        raise HTTPException(status_code=503, detail="Could not clear the stored fetch logs") from None
    return {"deleted": True}


@router.get("/debug-log")
def download_debug_log(current_user: User = Depends(get_current_user)):
    if current_user.role != "admin":
        raise HTTPException(status_code=403, detail="Admin only")
    path = get_debug_log_path()
    return Response(
        content=path.read_bytes(),
        media_type="text/plain; charset=utf-8",
        headers={
            "Content-Disposition": 'attachment; filename="pokevault-debug.log"',
            "Cache-Control": "no-store",
            "Pragma": "no-cache",
            "Expires": "0",
        },
    )


@router.delete("/scan-diagnostics")
def delete_scan_diagnostics(
    current_user: User = Depends(get_current_user),
):
    try:
        deleted = delete_user_traces(current_user.id)
    except OSError as exc:
        raise HTTPException(
            status_code=500,
            detail="Stored scanner diagnostics could not be deleted.",
        ) from exc
    return {"deleted": deleted}


@router.delete("/card-photos")
def delete_card_photos(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Delete this user's collection-card and front/back slab photos."""
    deleted = db.query(CollectionCardPhoto).filter(
        CollectionCardPhoto.user_id == current_user.id,
    ).delete(synchronize_session=False)
    from models import Binder, BinderCard, ImageCache
    from services.graded_collections import photo_key
    ids = [key for key, in db.query(BinderCard.id).join(Binder).filter(Binder.user_id == current_user.id, Binder.binder_type == 'graded')]
    keys = [photo_key(key, side) for key in ids for side in ('front', 'back')]
    for start in range(0, len(keys), 500):
        deleted += db.query(ImageCache).filter(ImageCache.image_key.in_(keys[start:start + 500])).delete(synchronize_session=False)
    db.commit()
    return {"deleted": int(deleted or 0)}


@router.get("/telegram_status")
def get_telegram_status(db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    settings = _get_user_settings(db, current_user.id)
    token = settings.get("telegram_bot_token", "")
    chat_id = settings.get("telegram_chat_id", "")
    return {"configured": bool(token and chat_id)}


@router.get("/public-pricing")
def get_public_pricing(response: Response, db: Session = Depends(get_db)):
    response.headers["Cache-Control"] = "no-store"
    return public_pricing_settings(db)


class ContactOption(BaseModel):
    model_config = ConfigDict(extra='forbid')
    value: str = Field('', max_length=254)
    visible: StrictBool = False


class DebugEvent(BaseModel):
    model_config = ConfigDict(extra='forbid')
    feature: str = Field(pattern='^(browser|proxy|qr|cart|navigation|saved-views|graded-records)$')
    status: str = Field(pattern='^(started|completed|failed|cancelled|changed)$')
    count: int | None = Field(None, ge=0, le=1000000)


@router.post('/debug-event')
def debug_event(body: DebugEvent, current_user=Depends(get_current_user)):
    from services.debug_logging import is_debug_logging_enabled
    if is_debug_logging_enabled():
        logger.debug('Browser feature=%s status=%s count=%s', body.feature, body.status, body.count)
    return {'recorded': is_debug_logging_enabled()}


class ContactUpdate(BaseModel):
    model_config = ConfigDict(extra='forbid')
    discord: ContactOption
    email: ContactOption
    instagram: ContactOption


@router.get('/contacts')
def get_contacts(response: Response, db=Depends(get_db), current_user=Depends(get_current_user)):
    from services.contact_info import read
    response.headers['Cache-Control'] = 'no-store'
    return read(db)


@router.put('/contacts')
def put_contacts(body: ContactUpdate, db=Depends(get_db), current_user=Depends(get_current_user)):
    from services.contact_info import KEY, normalize
    try:
        value = {kind: {**item, 'value': normalize(kind, item['value'])} for kind, item in body.model_dump().items()}
    except ValueError as error:
        raise HTTPException(422, str(error)) from None
    row = db.get(Setting, KEY)
    if row is None:
        row = Setting(key=KEY)
        db.add(row)
    row.value = json.dumps(value)
    db.commit()
    logger.debug('Homepage contact options updated visibility=%s', {kind: item['visible'] for kind, item in value.items()})
    return value


@router.get('/public-contacts')
def get_public_contacts(response: Response, db=Depends(get_db)):
    from services.contact_info import public
    response.headers['Cache-Control'] = 'no-store'
    return public(db)


@router.get("/exchange-rate")
def get_exchange_rate(
    from_currency: str = Query(alias="from"),
    to_currency: str = Query(alias="to"),
    db: Session = Depends(get_db),
):
    try:
        source, target = normalize_currency_pair(from_currency, to_currency)
    except ExchangeRateError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from None
    if source not in {"EUR", "USD"}:
        raise HTTPException(status_code=422, detail="Unsupported conversion base")

    try:
        quote = get_cached_exchange_rate(source, target, session_factory=sessionmaker(bind=db.get_bind()))
    except ExchangeRateUnavailable as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from None
    return {"from": source, "to": target, **quote}


@router.get("/currencies")
def get_currencies(_current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    try:
        return get_currency_metadata(session_factory=sessionmaker(bind=db.get_bind()))
    except (CurrencyMetadataUnavailable, ExchangeRateUnavailable) as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from None


@router.get("/{key}")
def get_setting(key: str, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    if key in MANAGED_SCANNER_KEYS:
        raise HTTPException(
            status_code=409,
            detail="Use the scanner configuration endpoint for scanner settings.",
        )
    if key == "sync_interval_hours":
        settings = _get_user_settings(db, current_user.id)
        days = float(settings.get("full_sync_interval_days", "5"))
        return {"key": key, "value": str(int(days * 24))}
    settings = _get_user_settings(db, current_user.id)
    if key in settings:
        return {"key": key, "value": settings[key]}
    raise HTTPException(status_code=404, detail=f"Setting {key} not found")


@router.post("/{key}")
def set_setting(key: str, body: dict, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    if key in MANAGED_SCANNER_KEYS:
        raise HTTPException(
            status_code=409,
            detail="Use the atomic scanner configuration endpoint for scanner settings.",
        )
    _refuse_dedicated_setting(key)
    value = _coerce_setting_value(key, body.get("value", ""))
    if key in ADMIN_ONLY_KEYS:
        if current_user.role != "admin":
            raise HTTPException(status_code=403, detail="Admin only")
        stored_key = DISPLAY_CURRENCY_KEY if key == "currency" else key
        row = db.query(Setting).filter(Setting.key == stored_key).first()
        if row:
            row.value = value
        else:
            db.add(Setting(key=stored_key, value=value))
        pending_side_effect = (key, value)
    else:
        row = db.query(UserSetting).filter(
            UserSetting.user_id == current_user.id, UserSetting.key == key
        ).first()
        if row:
            row.value = value
        else:
            db.add(UserSetting(user_id=current_user.id, key=key, value=value))
    if key in ADMIN_ONLY_KEYS:
        _apply_setting_side_effect(db, *pending_side_effect)
    db.commit()
    if key == SCANNER_ENABLED_KEY:
        from services.scheduler import configure_scanner
        configure_scanner(value == 'true')
    elif key == "tcgdex_sync_languages":
        from services.image_hash_scanner import mark_languages_changed
        mark_languages_changed(db.get_bind())
    return {"key": key, "value": value}
