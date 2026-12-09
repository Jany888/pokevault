"""Downloaded variant artwork/review records in existing tables; uploads stay separate."""

import datetime
import hashlib
import json
import logging

from models import ImageCache, Setting
from sqlalchemy.orm import defer

PREFIX = "variant_artwork:"


def image_key(card_id, variant_id):
    return f"downloaded-variant-art:{hashlib.sha256(card_id.encode()).hexdigest()}:{variant_id}"


def get_image(db, card_id, variant_id):
    return db.query(ImageCache).options(defer(ImageCache.data)).filter(ImageCache.image_key == image_key(card_id, variant_id)).first() if variant_id is not None else None


def record(db, variant_id):
    row = db.get(Setting, f"{PREFIX}{variant_id}")
    try:
        value = json.loads(row.value) if row else {}
        return value if isinstance(value, dict) else {}
    except (ValueError, TypeError):
        return {}


def save_record(db, variant, status, reason="", **values):
    if 'use_catalogue_image' in values or status in {'manual', 'downloaded', 'dismissed'}:
        from services.image_hash_scanner import mark_card_changed
        mark_card_changed(db, variant.card_id)
    data = {**record(db, variant.id), "variant_id": variant.id, "card_id": variant.card_id,
            "status": status, "reason": reason, "updated_at": datetime.datetime.now(datetime.timezone.utc).isoformat(), **values}
    key = f"{PREFIX}{variant.id}"
    row = db.get(Setting, key)
    if row is None:
        row = Setting(key=key)
        db.add(row)
    row.value = json.dumps(data)
    logging.getLogger(__name__).debug('Variant artwork state card_id=%s variant_id=%s status=%s', variant.card_id, variant.id, status)
    return data


def save_image(db, variant, data, content_type, **source):
    from services.image_hash_scanner import mark_card_changed
    mark_card_changed(db, variant.card_id)
    key = image_key(variant.card_id, variant.id)
    row = db.query(ImageCache).filter(ImageCache.image_key == key).first()
    if row is not None and row.data != data:
        from services.artwork_history import snapshot
        snapshot(db, variant.card_id, variant.id, 'Replace downloaded variant image')
    if row is None:
        row = ImageCache(image_key=key)
        db.add(row)
    row.data, row.content_type = data, content_type
    row.cached_at = datetime.datetime.utcnow()
    from services import card_image_files
    card_image_files.for_database(db).write(key, data, content_type, version=row.cached_at)
    save_record(db, variant, "downloaded", **source)


def remove_image(db, variant):
    from services.image_hash_scanner import mark_card_changed
    mark_card_changed(db, variant.card_id)
    row = get_image(db, variant.card_id, variant.id)
    if row is not None:
        db.delete(row)


def update_upload_status(db, card, variant=None):
    """Keep existing review rows accurate when an upload is saved or removed."""
    from services.card_image_overrides import get_override

    db.flush()
    default_upload = get_override(db, card.id)
    for target in [variant] if variant is not None else card.checklist_variants:
        old = record(db, target.id)
        if not old:
            continue
        exact_upload = get_override(db, card.id, target.id)
        if old.get("use_catalogue_image") and not exact_upload:
            save_record(db, target, "dismissed", "Original catalogue image restored", use_catalogue_image=True)
            continue
        if exact_upload or default_upload:
            flags = {"use_catalogue_image": False} if variant is not None else {}
            save_record(db, target, "manual", "Your uploaded correction takes priority", **flags)
        elif get_image(db, card.id, target.id):
            save_record(db, target, "downloaded", "Using the downloaded variant image")
        elif old.get("status") == "manual":
            save_record(db, target, "review", "Uploaded correction removed; choose a replacement")
