"""Uploaded list covers in the existing binary table, included in DB backups."""

import datetime

from models import ImageCache

PREFIX = "uploaded-list-cover:"


def image_key(list_id):
    return PREFIX + str(list_id)


def metadata(db, list_id):
    if db is None:
        return {"image_url": None}
    # Read metadata once per session; list galleries must not load image blobs.
    if "list_cover_versions" not in db.info:
        db.info["list_cover_versions"] = dict(db.query(ImageCache.image_key, ImageCache.cached_at)
                                              .filter(ImageCache.image_key.startswith(PREFIX)).all())
    version = db.info["list_cover_versions"].get(image_key(list_id))
    return {"image_url": f"/api/checklists/lists/{list_id}/image?v={version.strftime('%Y%m%d%H%M%S%f')}" if version else None}


def get_image(db, list_id):
    return db.query(ImageCache).filter(ImageCache.image_key == image_key(list_id)).first()


def save(db, list_id, data, content_type):
    row = get_image(db, list_id)
    if row is None:
        row = ImageCache(image_key=image_key(list_id))
        db.add(row)
    row.data = data
    row.content_type = content_type
    row.cached_at = datetime.datetime.utcnow()
    db.info.pop("list_cover_versions", None)


def remove(db, list_id):
    db.query(ImageCache).filter(ImageCache.image_key == image_key(list_id)).delete(synchronize_session=False)
    db.info.pop("list_cover_versions", None)
