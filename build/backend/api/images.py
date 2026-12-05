from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from fastapi.responses import FileResponse, RedirectResponse
import hashlib
import logging
import httpx
from pathlib import Path
from typing import Callable
from urllib.parse import urljoin
from sqlalchemy.orm import Session

from database import get_db
from services.card_image_overrides import get_override
from services.variant_artwork_store import get_image as get_downloaded_variant_image
from models import Card, ImageCache, ProductPurchase, Set, Setting
from services.card_visibility import get_configured_sync_languages, get_pinned_set_language_pairs
from services.image_url_security import validate_public_https_image_url
from services.product_images import (
    prepare_product_image_cache,
    product_image_cache_key,
    valid_product_image_token,
)
from services.tcgdex_languages import english_fallback_languages, strip_lang_suffix
from services.fetch_diagnostics import fetch_get, fetch_stream, record_fetch_failure
from services import card_image_files

router = APIRouter()
logger = logging.getLogger(__name__)

_client = httpx.Client(timeout=15, follow_redirects=True)
_custom_image_client = httpx.Client(timeout=10, follow_redirects=False)
_SET_FALLBACK_IMAGE = Path(__file__).resolve().parents[1] / "static" / "pokemon-logo.svg"
_MAX_CUSTOM_IMAGE_BYTES = 8 * 1024 * 1024
_MAX_CUSTOM_IMAGE_REDIRECTS = 3
_ALLOWED_CUSTOM_IMAGE_TYPES = {
    "image/avif",
    "image/gif",
    "image/jpeg",
    "image/png",
    "image/webp",
}


def _setting_enabled(db: Session, key: str, default: bool = True) -> bool:
    row = db.query(Setting).filter(Setting.key == key).first()
    if row is None:
        return default
    return str(row.value).lower() in {"true", "1", "yes", "on"}


def _other_lang(lang: str | None) -> str | None:
    fallback_order = english_fallback_languages(lang)
    return fallback_order[0] if fallback_order else None


def _card_back_response():
    # Keep using the frontend's existing placeholder artwork. The backend only
    # changes the missing-image response behavior; it must not replace the
    # placeholder image data/design.
    return RedirectResponse(
        url="/cardback.jpg",
        status_code=307,
        headers={"Cache-Control": "no-store"},
    )


def _set_fallback_response():
    # Serve a bundled Pokémon-style wordmark when TCGdex has no set logo/symbol
    # or the upstream image cannot be fetched. Serving it from the API keeps the
    # fallback independent from frontend static-asset routing.
    return FileResponse(
        _SET_FALLBACK_IMAGE,
        media_type="image/svg+xml",
        headers={"Cache-Control": "no-store"},
    )


def _is_globally_visible_card_image(db: Session, card: Card) -> bool:
    if getattr(card, "is_custom", False):
        # Manual card IDs use unguessable UUIDs. Access control is enforced on
        # card discovery and API data, while image elements can keep using this
        # same-origin URL without exposing the bearer token in query strings.
        return True
    card_lang = card.lang or "en"
    if card_lang in set(get_configured_sync_languages(db)):
        return True
    return (card.set_id, card_lang) in get_pinned_set_language_pairs(db)


def _is_globally_visible_set_image(db: Session, card_set: Set) -> bool:
    set_lang = card_set.lang or "en"
    if set_lang in set(get_configured_sync_languages(db)):
        return True
    tcg_set_id = card_set.tcg_set_id or strip_lang_suffix(card_set.id)[0]
    return (tcg_set_id, set_lang) in get_pinned_set_language_pairs(db)


def _get_or_fetch(db: Session, key: str, url: str) -> tuple[bytes, str]:
    store = card_image_files.for_database(db)
    local = store.read(key)
    if local:
        logger.debug('Catalogue disk image hit key=%s', key)
        return local
    cached = db.query(ImageCache).filter(ImageCache.image_key == key).first()
    if cached:
        logger.debug('Catalogue image cache hit key=%s', key)
        return store.write(key, cached.data, cached.content_type)

    logger.debug('Catalogue image cache miss key=%s', key)

    try:
        resp = fetch_get(_client, url, source="tcgdex-image")
        resp.raise_for_status()
    except Exception as exc:
        raise HTTPException(status_code=502, detail="Failed to fetch image from upstream") from exc

    content_type = resp.headers.get("content-type", "image/webp")
    if not content_type.lower().startswith("image/"):
        record_fetch_failure(url, source="tcgdex-image", status=resp.status_code, error_type="UnsupportedImageType")
        raise HTTPException(status_code=502, detail="Upstream did not return an image; see Fetch Logs")
    # New downloadable scans live on disk; old database caches remain readable.
    return store.write(key, resp.content, content_type)


def _get_or_fetch_custom_image(
    db: Session,
    key: str,
    url: str,
    before_cache: Callable[[], bool] | None = None,
    allowed_content_types: set[str] | None = None,
) -> tuple[bytes, str]:
    store = card_image_files.for_database(db)
    local = store.read(key)
    if local and allowed_content_types is not None and local[1] not in allowed_content_types:
        local = None
    if local:
        return local
    cached = db.query(ImageCache).filter(ImageCache.image_key == key).first()
    if cached and (allowed_content_types is None or cached.content_type in allowed_content_types):
        return store.write(key, cached.data, cached.content_type)

    current_url = validate_public_https_image_url(url)
    for _ in range(_MAX_CUSTOM_IMAGE_REDIRECTS + 1):
        chunks: list[bytes] = []
        total = 0
        try:
            with fetch_stream(_custom_image_client, current_url, source="custom-image") as resp:
                if resp.is_redirect:
                    location = resp.headers.get("location")
                    if not location:
                        raise HTTPException(status_code=502, detail="Invalid custom image redirect")
                    current_url = validate_public_https_image_url(urljoin(current_url, location))
                    continue

                resp.raise_for_status()
                content_type = resp.headers.get("content-type", "image/webp").split(";", 1)[0].strip().lower()
                if allowed_content_types is None:
                    content_type_allowed = content_type.startswith("image/")
                else:
                    content_type_allowed = content_type in allowed_content_types
                if not content_type_allowed:
                    record_fetch_failure(current_url, source="custom-image", status=resp.status_code, error_type="UnsupportedImageType")
                    raise HTTPException(status_code=502, detail="Custom image URL returned an unsupported image type")

                content_length = resp.headers.get("content-length")
                if content_length and int(content_length) > _MAX_CUSTOM_IMAGE_BYTES:
                    record_fetch_failure(current_url, source="custom-image", status=resp.status_code, error_type="ImageTooLarge")
                    raise HTTPException(status_code=502, detail="Custom image is too large")

                for chunk in resp.iter_bytes():
                    total += len(chunk)
                    if total > _MAX_CUSTOM_IMAGE_BYTES:
                        record_fetch_failure(current_url, source="custom-image", status=resp.status_code, error_type="ImageTooLarge")
                        raise HTTPException(status_code=502, detail="Custom image is too large")
                    chunks.append(chunk)
        except HTTPException:
            raise
        except Exception as exc:
            raise HTTPException(status_code=502, detail="Failed to fetch custom image") from exc

        data = b"".join(chunks)
        if before_cache is not None and not before_cache():
            return data, content_type
        return store.write(key, data, content_type)

    raise HTTPException(status_code=502, detail="Custom image redirected too many times")


def _if_none_match_matches(header_value: str | None, etag: str) -> bool:
    if not header_value:
        return False
    target = etag[1:-1]
    for candidate in header_value.split(","):
        candidate = candidate.strip()
        if candidate == "*":
            return True
        if candidate.startswith("W/"):
            candidate = candidate[2:].strip()
        if candidate.startswith('"') and candidate.endswith('"') and candidate[1:-1] == target:
            return True
    return False


def _image_response(data: bytes, content_type: str, request: Request | None, cache_control: str):
    # These routes are mutable. Validate the actual bytes, not merely the source
    # URL: clearing/refilling the image cache can replace artwork at the same URL.
    etag = f'"{hashlib.sha256(data).hexdigest()}"'
    headers = {
        "ETag": etag,
        "Cache-Control": cache_control,
        "X-Content-Type-Options": "nosniff",
    }
    if request is not None and _if_none_match_matches(request.headers.get("if-none-match"), etag):
        return Response(status_code=304, headers=headers)
    return Response(content=data, media_type=content_type, headers=headers)


@router.get("/card/{card_id}/{size}")
def get_card_image(
    card_id: str,
    size: str,
    request: Request = None,
    db: Session = Depends(get_db),
    variant_id: int | None = None,
):
    if size not in ("small", "large"):
        raise HTTPException(status_code=400, detail="size must be small or large")

    card = db.query(Card).filter(Card.id == card_id).first()
    if not card:
        raise HTTPException(status_code=404, detail="Card not found")
    if not _is_globally_visible_card_image(db, card):
        raise HTTPException(status_code=404, detail="Card not found")

    if variant_id is not None:
        from models import CardVariant
        variant = db.query(CardVariant.id).filter(CardVariant.id == variant_id, CardVariant.card_id == card.id).first()
        if not variant:
            raise HTTPException(status_code=404, detail="Card variant not found")
    from services.variant_artwork_store import record
    use_catalogue = variant_id is not None and record(db, variant_id).get("use_catalogue_image", False)
    uploaded = get_override(db, card.id, variant_id)
    if not uploaded and variant_id is not None and not use_catalogue:
        uploaded = get_override(db, card.id)
    if not uploaded and variant_id is not None and not use_catalogue:
        uploaded = get_downloaded_variant_image(db, card.id, variant_id)
    if uploaded:
        store = card_image_files.for_database(db)
        local = store.read(uploaded.image_key, version=uploaded.cached_at)
        if local is None:
            local = store.write(uploaded.image_key, uploaded.data, uploaded.content_type, version=uploaded.cached_at)
        return _image_response(*local, request,
                               "private, no-store" if card.is_custom else "public, max-age=0, s-maxage=60, must-revalidate")

    requested_url = card.images_small if size == "small" else card.images_large
    alternate_api_url = card.images_large if size == "small" else card.images_small
    # Manual image URLs are temporary fallbacks only. If any API image is
    # available, prefer that API image over the custom URL.
    url = requested_url or alternate_api_url or card.custom_image_url
    if not url:
        return _card_back_response()

    url_hash = hashlib.sha1(url.encode("utf-8")).hexdigest()
    is_custom_artwork = bool(card.is_custom or (card.custom_image_url and url == card.custom_image_url))
    # Switching catalogue languages should reuse recently viewed scans without
    # another image/DB request. Corrections above keep their revision URLs and
    # immediate revalidation; custom artwork remains uncached.
    cache_control = (
        "private, no-store"
        if is_custom_artwork
        else "public, max-age=60, s-maxage=60, must-revalidate"
    )

    try:
        if card.is_custom:
            data, content_type = _get_or_fetch_custom_image(
                db,
                f"card:{card_id}:{size}:manual:{url_hash}",
                url,
                allowed_content_types=_ALLOWED_CUSTOM_IMAGE_TYPES,
            )
        elif card.custom_image_url and url == card.custom_image_url:
            data, content_type = _get_or_fetch_custom_image(db, f"card:{card_id}:{size}:custom", url)
        else:
            data, content_type = _get_or_fetch(db, f"card:{card_id}:{size}:{url_hash}", url)
    except (HTTPException, ValueError):
        return _card_back_response()
    return _image_response(data, content_type, request, cache_control)


@router.get("/set/{set_id}/{image_type}")
def get_set_image(
    set_id: str,
    image_type: str,
    request: Request = None,
    db: Session = Depends(get_db),
):
    if image_type not in ("logo", "symbol"):
        raise HTTPException(status_code=400, detail="image_type must be logo or symbol")

    card_set = db.query(Set).filter(Set.id == set_id).first()
    if not card_set:
        raise HTTPException(status_code=404, detail="Set not found")
    if not _is_globally_visible_set_image(db, card_set):
        raise HTTPException(status_code=404, detail="Set not found")

    url = card_set.images_logo if image_type == "logo" else card_set.images_symbol
    cache_key = f"set:{set_id}:{image_type}"

    if not url and _setting_enabled(db, "cross_language_image_fallback", True):
        fallback_lang = _other_lang(card_set.lang)
        tcg_set_id = card_set.tcg_set_id or strip_lang_suffix(card_set.id)[0]
        if fallback_lang:
            sibling = db.query(Set).filter(
                Set.tcg_set_id == tcg_set_id,
                Set.lang == fallback_lang,
            ).first()
            if sibling:
                url = sibling.images_logo if image_type == "logo" else sibling.images_symbol
                cache_key = f"set:{set_id}:{image_type}:fallback:{fallback_lang}"

    if not url:
        return _set_fallback_response()

    # A corrected logo URL must not reuse a blob fetched for the previous URL.
    url_hash = hashlib.sha1(url.encode("utf-8")).hexdigest()
    cache_key = f"{cache_key}:{url_hash}"

    try:
        data, content_type = _get_or_fetch(db, cache_key, url)
    except HTTPException as exc:
        if exc.status_code == 502:
            return _set_fallback_response()
        raise
    return _image_response(
        data, content_type, request,
        "public, max-age=0, s-maxage=60, must-revalidate",
    )


@router.get("/product/{product_id}")
def get_product_image(
    product_id: int,
    token: str = Query(default="", max_length=128),
    db: Session = Depends(get_db),
):
    """Proxy a manually supplied product image without exposing its source URL."""
    product = db.query(ProductPurchase).filter(ProductPurchase.id == product_id).first()
    if (
        not product
        or not product.image_url
        or not valid_product_image_token(product.id, product.user_id, product.image_url, token)
    ):
        return _card_back_response()

    try:
        data, content_type = _get_or_fetch_custom_image(
            db,
            product_image_cache_key(product.image_url),
            product.image_url,
            before_cache=lambda: prepare_product_image_cache(db, product.image_url),
            allowed_content_types=_ALLOWED_CUSTOM_IMAGE_TYPES,
        )
    except (HTTPException, ValueError):
        return _card_back_response()
    return Response(
        content=data,
        media_type=content_type,
        headers={
            "Cache-Control": "private, no-cache",
            "X-Content-Type-Options": "nosniff",
        },
    )
