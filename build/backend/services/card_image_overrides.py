"""Permanent uploaded artwork, separate from downloadable cache namespaces.

The existing binary table keeps uploads inside complete SQLite snapshots without
requiring a schema migration. Sync/cache refreshes never replace these keys.
"""

import datetime
import hashlib
import json
from urllib.parse import quote, urlencode

from models import ImageCache, Setting
from sqlalchemy.orm import defer
from services.variant_artwork_store import image_key as downloaded_image_key

UPLOAD_PREFIX = "uploaded-art:"


def card_prefix(card_id):
    return f"{UPLOAD_PREFIX}{hashlib.sha256(card_id.encode()).hexdigest()}:"


def image_key(card_id, variant_id=None):
    return card_prefix(card_id) + (f"variant:{variant_id}" if variant_id is not None else "default")


def revision_key(card_id):
    return "catalogue-image-revision:" + hashlib.sha256(card_id.encode()).hexdigest()


def image_url(card_id, cached_at, variant_id=None):
    params = {"v": cached_at.strftime("%Y%m%d%H%M%S%f")}
    if variant_id is not None:
        params["variant_id"] = variant_id
    return f"/api/images/card/{quote(card_id, safe='')}/small?{urlencode(params)}"


def get_override(db, card_id, variant_id=None):
    return db.query(ImageCache).options(defer(ImageCache.data)).filter(ImageCache.image_key == image_key(card_id, variant_id)).first()


def save_override(db, card_id, data, content_type, variant_id=None):
    from services.image_hash_scanner import mark_card_changed
    mark_card_changed(db, card_id)
    row = get_override(db, card_id, variant_id)
    from services.artwork_history import snapshot
    snapshot(db, card_id, variant_id, 'Upload corrected image')
    if not row:
        row = ImageCache(image_key=image_key(card_id, variant_id))
        db.add(row)
    row.data = data
    row.content_type = content_type
    row.cached_at = datetime.datetime.utcnow()
    from services import card_image_files
    card_image_files.for_database(db).write(row.image_key, data, content_type, version=row.cached_at)
    # Keep the review queue correct for every caller, including uploads outside
    # Settings and future upload entry points.
    from models import Card, CardVariant
    from services.variant_artwork_store import update_upload_status
    card = db.get(Card, card_id)
    if card is not None:
        update_upload_status(db, card, db.get(CardVariant, variant_id) if variant_id is not None else None)
    return row


def remove_override(db, card_id, variant_id=None):
    from services.image_hash_scanner import mark_card_changed
    mark_card_changed(db, card_id)
    if get_override(db, card_id, variant_id):
        from services.artwork_history import snapshot
        snapshot(db, card_id, variant_id, 'Remove uploaded correction')
    db.query(ImageCache).filter(ImageCache.image_key == image_key(card_id, variant_id)).delete(synchronize_session=False)


def remove_card_overrides(db, card_id):
    from services.image_hash_scanner import mark_card_changed
    mark_card_changed(db, card_id)
    db.query(ImageCache).filter(ImageCache.image_key.startswith(card_prefix(card_id))).delete(synchronize_session=False)


def annotate_image_overrides(db, items):
    """Attach versioned image URLs in one metadata query per batch, without blobs."""
    references = []
    for item in items:
        card = item.get("card", item)
        card_id = card.get("id")
        if not isinstance(card_id, str):
            continue
        references.append((card_id, card, None, False))
        if "variant_id" in item:
            references.append((card_id, item, item["variant_id"], True))
        for option in item.get("variants", ()):
            references.append((card_id, option, option.get("variant_id"), True))
    keys = list({image_key(card_id, variant_id) for card_id, _, variant_id, _ in references}
                | {downloaded_image_key(card_id, variant_id) for card_id, _, variant_id, is_variant in references if is_variant and variant_id is not None})
    versions = {}
    for start in range(0, len(keys), 900):
        versions.update(db.query(ImageCache.image_key, ImageCache.cached_at).filter(ImageCache.image_key.in_(keys[start:start + 900])).all())
    revision_keys = {revision_key(card_id) for card_id, _, _, _ in references}
    review_keys = {f"variant_artwork:{variant_id}" for _, _, variant_id, is_variant in references if is_variant and variant_id is not None}
    values = {}
    setting_keys = list(revision_keys | review_keys)
    for start in range(0, len(setting_keys), 900):
        values.update(db.query(Setting.key, Setting.value).filter(Setting.key.in_(setting_keys[start:start + 900])).all())
    for card_id, payload, variant_id, is_variant in references:
        try:
            source_version = datetime.datetime.fromisoformat(values[revision_key(card_id)])
        except (KeyError, ValueError, TypeError):
            source_version = None
        if is_variant:
            try:
                use_catalogue = json.loads(values.get(f"variant_artwork:{variant_id}", "{}" )).get("use_catalogue_image", False)
            except (ValueError, TypeError, AttributeError):
                use_catalogue = False
            # An option without a stored variant ID has no variant override yet.
            own_version = versions.get(image_key(card_id, variant_id)) if variant_id is not None else None
            base_version = versions.get(image_key(card_id)) if not use_catalogue else None
            downloaded_version = versions.get(downloaded_image_key(card_id, variant_id)) if variant_id is not None and not use_catalogue else None
            payload["has_image_override"] = bool(own_version)
            payload["has_downloaded_image"] = bool(downloaded_version)
            payload["image_source"] = "manual" if own_version or base_version else "pricecharting" if downloaded_version else "catalogue"
            payload["image_url"] = image_url(card_id, own_version, variant_id) if own_version else image_url(card_id, base_version) if base_version else image_url(card_id, downloaded_version, variant_id) if downloaded_version else image_url(card_id, source_version, variant_id) if source_version else None
        else:
            base_version = versions.get(image_key(card_id))
            payload["has_image_override"] = bool(base_version)
            payload["image_override_url"] = image_url(card_id, base_version or source_version) if base_version or source_version else None
    return items
