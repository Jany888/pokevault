"""Restore saved catalogue URLs only after their downloads succeed."""
import datetime as dt

import httpx
from fastapi import HTTPException

from models import Card, ImageCache, Setting
from services import card_image_files
from services.artwork_history import snapshot
from services.card_image_overrides import get_override, image_key, revision_key
from services.catalogue_image_downloads import download, image_key as catalogue_key
from services.variant_artwork_store import image_key as variant_key, save_record


def restore_original(db, card, variant=None):
    card_id, variant_id = card.id, variant.id if variant else None
    urls = {"small": card.images_small or card.images_large, "large": card.images_large or card.images_small}
    if not all(urls.values()):
        raise HTTPException(422, "This card has no original catalogue image URL")
    old = get_override(db, card_id, variant_id)
    old_version = old.cached_at if old else None
    base = get_override(db, card_id) if variant_id is not None else old
    base_version = base.cached_at if base else None
    db.commit()
    store = card_image_files.for_database(db)
    try:
        fetched = {}
        with httpx.Client(timeout=25, follow_redirects=False) as client:
            for size, url in urls.items():
                key = catalogue_key(card_id, size, url)
                if url in fetched:
                    store.write(key, *fetched[url])
                else:
                    fetched[url] = download(client, key, url, replace=True, store=store)
    except (httpx.HTTPError, ValueError, OSError) as error:
        raise HTTPException(502, "Could not download the original image; your current correction was kept") from error

    current = db.query(Card).filter(Card.id == card_id).with_for_update().first()
    if not current or urls != {"small": current.images_small or current.images_large, "large": current.images_large or current.images_small}:
        raise HTTPException(409, "The card source changed while restoring; reopen the image editor and try again")
    db.expire_all()
    current_upload = get_override(db, card_id, variant_id)
    current_base = get_override(db, card_id) if variant_id is not None else current_upload
    if (current_upload.cached_at if current_upload else None) != old_version or (current_base.cached_at if current_base else None) != base_version:
        raise HTTPException(409, "The correction changed while restoring; reopen the image editor and try again")
    snapshot(db, card_id, variant_id, "Restore original catalogue image from URL")
    db.query(ImageCache).filter(ImageCache.image_key == image_key(card_id, variant_id)).delete(synchronize_session=False)
    if variant is not None:
        db.query(ImageCache).filter(ImageCache.image_key == variant_key(card_id, variant_id)).delete(synchronize_session=False)
        save_record(db, variant, "dismissed", "Original catalogue image restored", use_catalogue_image=True)
    stamp = dt.datetime.now(dt.timezone.utc).isoformat()
    row = db.get(Setting, revision_key(card_id))
    if row is None:
        db.add(Setting(key=revision_key(card_id), value=stamp))
    else:
        row.value = stamp
    db.commit()
    return {"restored": True, "source": "catalogue"}
