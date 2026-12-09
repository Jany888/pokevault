"""AI provider configuration and capability testing, isolated from OCR settings."""
import re
from urllib.parse import urlsplit, urlunsplit
import httpx
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy.orm import Session
from api.auth import get_current_user
from database import get_db
from models import User, UserSetting
from services.scanner_availability import is_enabled as scanner_enabled, require_enabled as require_scanner_enabled

from services.scan_providers import (
    DEFAULT_OPENAI_BASE_URL,
    GEMINI,
    OPENAI,
    MODEL_PATTERN,
    SCANNER_CUSTOM_MODEL_SETTINGS,
    SCANNER_CAPABILITY_SETTINGS,
    SCANNER_CAPABILITY_DEGRADED,
    SCANNER_CAPABILITY_FULL,
    SCANNER_MODEL_SETTINGS,
    SCANNER_REQUEST_TIMEOUT_OPTIONS,
    SCANNER_REQUEST_TIMEOUT_SETTINGS,
    ScanProvider,
    ProviderRequestRejectedError,
    allowed_models,
    configured_provider_name,
    enabled_providers,
    image_part,
    installation_model,
    openai_base_url,
    openai_enabled,
    openai_requires_key,
    normalize_scanner_request_timeout,
    provider_key_help_url,
    provider_label,
    resolve_model,
    resolve_provider_name,
    resolve_scanner_request_timeout,
    scanner_capability_mode,
    scanner_capability_proof,
    SCANNER_GEMINI_FALLBACK_SETTING_KEY,
    SCANNER_PROVIDER_SETTING,
    SCANNER_PROVIDER_GUIDE_URL,
    text_part,
)

router = APIRouter()

class ScannerConfigurationUpdate(BaseModel):
    provider: str
    model: str
    api_key: str | None = None
    clear_api_key: bool = False
    custom_model: bool = False
    save_on_success: bool = False
    accept_degraded_visual_verification: bool = False
    request_timeout_seconds: int | None = None


SCANNER_TEST_IMAGE_B64 = (
    "iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAYElEQVR4nO3PQQ0AIBDAMMC/"
    "50MEj4ZkVbDtWbN+dnTAqwa0BrQGtAa0BrQGtAa0BrQGtAa0BrQGtAa0BrQGtAa0BrQGtAa0"
    "BrQGtAa0BrQGtAa0BrQGtAa0BrQGtAa0C2IYAn6MoAmGAAAAAElFTkSuQmCC"
)
SCANNER_TEST_SECOND_IMAGE_B64 = (
    "iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAX0lEQVR4nO3PQQ0AIBDAsAP/"
    "nkEEj4ZkVbCtOfO1rQNeNaA1oDWgNaA1oDWgNaA1oDWgNaA1oDWgNaA1oDWgNaA1oDWgNaA1"
    "oDWgNaA1oDWgNaA1oDWgNaA1oDWgNaBdUYYBf0t7CUEAAAAASUVORK5CYII="
)

def _scanner_key_name(provider: str) -> str:
    return "gemini_api_key" if provider == GEMINI else "openai_api_key"


def _scanner_requires_key(provider: str) -> bool:
    return provider == GEMINI or openai_requires_key()


def _user_setting(db: Session, user_id: int, key: str) -> UserSetting | None:
    return db.query(UserSetting).filter(
        UserSetting.user_id == user_id, UserSetting.key == key
    ).first()


def _safe_endpoint_summary(url: str) -> str:
    """Show admins where requests go without reflecting credentials or query data."""
    try:
        parsed = urlsplit(url)
        if not parsed.scheme or not parsed.hostname:
            return "Configured endpoint"
        host = parsed.hostname
        if ":" in host and not host.startswith("["):
            host = f"[{host}]"
        port = f":{parsed.port}" if parsed.port else ""
        return urlunsplit((parsed.scheme, f"{host}{port}", "", "", ""))
    except (TypeError, ValueError):
        return "Configured endpoint"


def _administrator_scanner_summary() -> dict:
    openai_hosted = openai_base_url() == DEFAULT_OPENAI_BASE_URL
    return {
        "setup_guide_url": SCANNER_PROVIDER_GUIDE_URL,
        "providers": [
            {
                "id": GEMINI,
                "label": provider_label(GEMINI),
                "enabled": True,
                "endpoint_type": "hosted",
                "endpoint": "Google Gemini API",
                "models": allowed_models(GEMINI),
                "requires_api_key": True,
            },
            {
                "id": OPENAI,
                "label": provider_label(OPENAI),
                "enabled": openai_enabled(),
                "endpoint_type": "hosted" if openai_hosted else "custom",
                "endpoint": _safe_endpoint_summary(openai_base_url()),
                "models": allowed_models(OPENAI),
                "requires_api_key": openai_requires_key(),
            },
        ],
    }


def _scanner_configuration(db: Session, user_id: int, *, is_admin: bool = False) -> dict:
    configured_provider = configured_provider_name(db, user_id)
    provider_unavailable = (
        configured_provider is not None
        and configured_provider not in enabled_providers()
    )
    selected = resolve_provider_name(db, user_id)
    providers = []
    for provider in enabled_providers():
        key_row = _user_setting(db, user_id, _scanner_key_name(provider))
        key_configured = bool(key_row and str(key_row.value or "").strip())
        models = allowed_models(provider)
        provider_data = {
            "id": provider,
            "label": provider_label(provider),
            "models": models,
            "default_model": models[0] if models else "",
            "selected_model": resolve_model(db, user_id, provider),
            "request_timeout_seconds": resolve_scanner_request_timeout(
                db, user_id, provider
            ),
            "requires_api_key": _scanner_requires_key(provider),
            "api_key_configured": key_configured,
            "endpoint_type": (
                "hosted"
                if provider == GEMINI or openai_base_url() == DEFAULT_OPENAI_BASE_URL
                else "custom"
            ),
            "key_help_url": provider_key_help_url(provider),
            "setup_help_url": SCANNER_PROVIDER_GUIDE_URL,
        }
        if is_admin:
            custom_row = _user_setting(
                db, user_id, SCANNER_CUSTOM_MODEL_SETTINGS[provider]
            )
            custom_model = ((custom_row.value if custom_row else "") or "").strip()
            provider_data["custom_model_allowed"] = True
            provider_data["custom_model"] = (
                custom_model if MODEL_PATTERN.fullmatch(custom_model) else ""
            )
        providers.append(provider_data)
    active = next(item for item in providers if item["id"] == selected)
    ready = not active["requires_api_key"] or active["api_key_configured"]
    capability_mode = scanner_capability_mode(
        db, user_id, selected, active["selected_model"]
    )
    status = (
        "admin_setup_required"
        if not active["selected_model"]
        else (
            "api_key_required"
            if not ready
            else (
                "retest_required"
                if provider_unavailable or capability_mode is None
                else "ready"
            )
        )
    )
    result = {
        "enabled": scanner_enabled(db),
        "provider": selected,
        "model": active["selected_model"],
        "request_timeout_seconds": active["request_timeout_seconds"],
        "request_timeout_options": list(SCANNER_REQUEST_TIMEOUT_OPTIONS),
        "providers": providers,
        "status": status,
        "visual_verification": (
            "disabled"
            if capability_mode == SCANNER_CAPABILITY_DEGRADED
            else ("automatic" if capability_mode == SCANNER_CAPABILITY_FULL else "unverified")
        ),
    }
    if is_admin:
        result["administrator"] = _administrator_scanner_summary()
    return result


def _validated_scanner_draft(
    data: ScannerConfigurationUpdate,
    db: Session,
    current_user: User,
    *,
    require_ready: bool = False,
    allow_unverified_custom_model: bool = False,
) -> tuple[str, str, str, bool, int]:
    user_id = current_user.id
    provider = data.provider.strip().lower()
    if provider not in enabled_providers():
        raise HTTPException(status_code=422, detail="This scanner provider is not enabled by the administrator.")
    model = data.model.strip()
    custom_model = model not in allowed_models(provider)
    if custom_model:
        if not data.custom_model or current_user.role != "admin":
            raise HTTPException(status_code=422, detail="Choose one of the models enabled by the administrator.")
        if not MODEL_PATTERN.fullmatch(model):
            raise HTTPException(
                status_code=422,
                detail="Enter a valid custom model identifier.",
            )
        verified = _user_setting(
            db, user_id, SCANNER_CUSTOM_MODEL_SETTINGS[provider]
        )
        verified_model = ((verified.value if verified else "") or "").strip()
        if not allow_unverified_custom_model and verified_model != model:
            raise HTTPException(
                status_code=422,
                detail="A new custom model must pass the scanner image test before it can be saved.",
            )
    if data.api_key is not None and len(data.api_key) > 4096:
        raise HTTPException(status_code=422, detail="API key is too long.")
    existing = _user_setting(db, user_id, _scanner_key_name(provider))
    credential = ((existing.value if existing else "") or "").strip()
    if data.clear_api_key:
        credential = ""
    elif data.api_key is not None:
        credential = data.api_key.strip()
    if require_ready and _scanner_requires_key(provider) and not credential:
        raise HTTPException(status_code=422, detail="An API key is required for this provider.")
    try:
        request_timeout_seconds = (
            resolve_scanner_request_timeout(db, user_id, provider)
            if data.request_timeout_seconds is None
            else normalize_scanner_request_timeout(data.request_timeout_seconds)
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    return provider, model, credential, custom_model, request_timeout_seconds


def _upsert_user_setting(db: Session, user_id: int, key: str, value: str) -> None:
    row = _user_setting(db, user_id, key)
    if row:
        row.value = value
    else:
        db.add(UserSetting(user_id=user_id, key=key, value=value))


def _persist_scanner_draft(
    db: Session,
    user_id: int,
    data: ScannerConfigurationUpdate,
    provider: str,
    model: str,
    credential: str,
    custom_model: bool,
    request_timeout_seconds: int,
) -> None:
    _upsert_user_setting(db, user_id, SCANNER_PROVIDER_SETTING, provider)
    _upsert_user_setting(db, user_id, SCANNER_MODEL_SETTINGS[provider], model)
    _upsert_user_setting(
        db,
        user_id,
        SCANNER_CUSTOM_MODEL_SETTINGS[provider],
        model if custom_model else "",
    )
    _upsert_user_setting(
        db,
        user_id,
        SCANNER_REQUEST_TIMEOUT_SETTINGS[provider],
        str(request_timeout_seconds),
    )
    if data.api_key is not None or data.clear_api_key:
        _upsert_user_setting(db, user_id, _scanner_key_name(provider), credential)


def _persist_scanner_capability(
    db: Session,
    user_id: int,
    provider: str,
    model: str,
    mode: str,
) -> None:
    _upsert_user_setting(
        db,
        user_id,
        SCANNER_CAPABILITY_SETTINGS[provider],
        scanner_capability_proof(provider, model, mode),
    )


def _matches_capability_answer(text: str, expected: tuple[str, ...]) -> bool:
    """Accept harmless formatting while still requiring only the requested colors."""
    cleaned = re.sub(r"[*_`~]", "", str(text or "").upper()).strip()
    separator = r"\s*[-\u2013\u2014]\s*"
    answer = separator.join(re.escape(color) for color in expected)
    return re.fullmatch(rf"\s*{answer}\s*[.!?]?\s*", cleaned) is not None


@router.get("/scanner")
def get_scanner_configuration(
    db: Session = Depends(get_db), current_user: User = Depends(get_current_user)
):
    from services.scanner_availability import scanner_engine
    if scanner_engine(db) == 'image_hash':
        from models import Setting
        from services.image_hash_scanner import DEFAULT_MINIMUM_MATCH, clamp_minimum_match, status
        index = status(db.get_bind())
        minimum = clamp_minimum_match((db.get(Setting, 'image_hash_minimum_match') or Setting(value=str(DEFAULT_MINIMUM_MATCH))).value)
        return {
            'engine': 'image_hash',
            'enabled': scanner_enabled(db),
            'provider': 'image_hash',
            'model': 'ImageHash',
            'status': 'ready' if index['available'] else 'unavailable',
            'indexed_cards': index['indexed_cards'],
            'indexed_images': index['indexed_images'],
            'minimum_match': minimum,
            'visual_verification': 'disabled',
            'request_timeout_seconds': 60,
            'providers': [],
        }
    return _scanner_configuration(db, current_user.id, is_admin=current_user.role == "admin")


@router.put("/scanner")
def update_scanner_configuration(
    data: ScannerConfigurationUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    provider, model, credential, custom_model, request_timeout_seconds = _validated_scanner_draft(
        data, db, current_user
    )
    if not (
        data.clear_api_key
        and data.api_key is None
        and provider == resolve_provider_name(db, current_user.id)
        and model == resolve_model(db, current_user.id, provider)
        and request_timeout_seconds
        == resolve_scanner_request_timeout(db, current_user.id, provider)
    ):
        raise HTTPException(
            status_code=409,
            detail="Scanner configuration changes must pass Test and save.",
        )
    _persist_scanner_draft(
        db,
        current_user.id,
        data,
        provider,
        model,
        credential,
        custom_model,
        request_timeout_seconds,
    )
    db.commit()
    return _scanner_configuration(db, current_user.id, is_admin=current_user.role == "admin")


@router.post("/scanner/test")
async def test_scanner_configuration(
    data: ScannerConfigurationUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    require_scanner_enabled(db)
    if data.accept_degraded_visual_verification and current_user.role != "admin":
        raise HTTPException(
            status_code=403,
            detail="Only an administrator can accept reduced scanner accuracy.",
        )
    provider, model, credential, custom_model, request_timeout_seconds = _validated_scanner_draft(
        data,
        db,
        current_user,
        require_ready=True,
        allow_unverified_custom_model=True,
    )
    candidate = ScanProvider(provider, model)
    # Use the same selected response budget as real scans so a slow local model
    # is not rejected by the setup test before users can enable it.
    async with httpx.AsyncClient(timeout=request_timeout_seconds) as client:
        multi_error = None
        try:
            text, _usage = await candidate.generate_text(
                client,
                credential,
                [
                    text_part(
                        "Inspect both images in their supplied order. Identify each solid "
                        "fill color using only MAGENTA, GREEN, BLUE, or ORANGE. Reply "
                        "with exactly COLOR-COLOR and no other text."
                    ),
                    image_part("image/png", SCANNER_TEST_IMAGE_B64),
                    image_part("image/png", SCANNER_TEST_SECOND_IMAGE_B64),
                ],
                max_attempts=3,
            )
        except HTTPException as exc:
            if not (
                isinstance(exc, ProviderRequestRejectedError)
                and exc.rejection_reason == "multiple_images_unsupported"
            ):
                raise
            multi_error = exc
            text = ""

        capability_mode = SCANNER_CAPABILITY_FULL
        if not _matches_capability_answer(text, ("MAGENTA", "GREEN")):
            try:
                single_text, _usage = await candidate.generate_text(
                    client,
                    credential,
                    [
                        text_part(
                            "Identify the solid fill color in this image using only "
                            "MAGENTA, GREEN, BLUE, or ORANGE. Reply with exactly the "
                            "color and no other text."
                        ),
                        image_part("image/png", SCANNER_TEST_IMAGE_B64),
                    ],
                    max_attempts=3,
                )
            except HTTPException:
                if multi_error is not None:
                    raise multi_error
                raise
            if not _matches_capability_answer(single_text, ("MAGENTA",)):
                raise HTTPException(
                    status_code=502,
                    detail="The selected model did not complete the scanner image test.",
                )
            if provider != OPENAI:
                raise HTTPException(
                    status_code=502,
                    detail="The selected model did not complete the scanner image test.",
                )
            if current_user.role != "admin":
                raise HTTPException(
                    status_code=502,
                    detail=(
                        "This model cannot compare multiple images. Ask an administrator "
                        "to review the scanner setup."
                    ),
                )
            if not data.accept_degraded_visual_verification:
                return {
                    "status": "degraded_confirmation_required",
                    "saved": False,
                    "visual_verification": False,
                }
            capability_mode = SCANNER_CAPABILITY_DEGRADED

    if data.save_on_success:
        _persist_scanner_draft(
            db,
            current_user.id,
            data,
            provider,
            model,
            credential,
            custom_model,
            request_timeout_seconds,
        )
        _persist_scanner_capability(
            db,
            current_user.id,
            provider,
            model,
            capability_mode,
        )
        db.commit()
    return {
        "status": "ready" if capability_mode == SCANNER_CAPABILITY_FULL else "degraded",
        "saved": data.save_on_success,
        "visual_verification": capability_mode == SCANNER_CAPABILITY_FULL,
    }


