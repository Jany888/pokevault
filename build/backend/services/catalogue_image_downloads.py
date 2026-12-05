"""Bounded, restartable catalogue image downloads on the shared sync queue."""
from concurrent.futures import ThreadPoolExecutor
import datetime as dt
import json
import hashlib
import logging
import threading
import time
from urllib.parse import urljoin, urlsplit

import httpx
from sqlalchemy import or_
from sqlalchemy.orm import load_only

from models import Card, ImageCache, Set, Setting
from services import card_image_files as files
from services.card_visibility import get_configured_sync_languages
from services.fetch_diagnostics import fetch_stream, record_fetch_failure, retry_after_seconds
from services.image_url_security import validate_public_https_image_url

logger = logging.getLogger(__name__)
MAX_BYTES = 12 * 1024 * 1024
TRUSTED_HOSTS = {"static.tcgcollector.com", "assets.tcgdex.net"}
RASTER_TYPES = {"image/avif", "image/gif", "image/jpeg", "image/png", "image/webp"}
CHECKPOINT_KEY = 'catalogue_image_scan_checkpoint'


def _checkpoint(db, job):
    if not job.get('automatic') or job.get('replace') or job.get('set_id') or job.get('card_ids') or job.get('lang'):
        return None
    row = db.get(Setting, CHECKPOINT_KEY)
    try:
        value = json.loads(row.value) if row else {}
        if not set(get_configured_sync_languages(db)) <= set(value.get('languages', [])):
            return None
        # SQLite defaults can have only second precision. Revisit the boundary
        # second so cards inserted just after a checkpoint cannot be missed.
        return dt.datetime.fromisoformat(value['at'].replace('Z', '+00:00')).replace(tzinfo=None, microsecond=0)
    except (ValueError, TypeError, KeyError):
        return None


class ImagesUnavailable(RuntimeError):
    def __init__(self, seconds=300):
        self.retry_at = time.time() + seconds
        super().__init__("Image source is unavailable or rate limited; downloads will resume automatically. Saved images and corrections were kept.")


def image_key(card_id, size, url):
    return f"card:{card_id}:{size}:{hashlib.sha1(url.encode()).hexdigest()}"


def _safe_url(url):
    parsed = urlsplit(url)
    if parsed.scheme == "https" and parsed.netloc in TRUSTED_HOSTS:
        return url
    return validate_public_https_image_url(url)


def fetch_image(client, url):
    current = _safe_url(url)
    for _ in range(4):
        with fetch_stream(client, current, source="catalogue-image") as response:
            if response.is_redirect:
                if not response.headers.get("location"):
                    raise ValueError("Image redirect is missing its destination")
                current = _safe_url(urljoin(current, response.headers["location"]))
                continue
            response.raise_for_status()
            kind = response.headers.get("content-type", "").split(";", 1)[0].strip().lower()
            if not kind.startswith("image/"):
                record_fetch_failure(current, source="catalogue-image", status=response.status_code, error_type="UnsupportedImageType")
                raise ValueError("Source did not return an image")
            chunks, length = [], 0
            for chunk in response.iter_bytes():
                length += len(chunk)
                if length > MAX_BYTES:
                    record_fetch_failure(current, source="catalogue-image", status=response.status_code, error_type="ImageTooLarge")
                    raise ValueError("Source image exceeds 12 MiB")
                chunks.append(chunk)
            if not length:
                raise ValueError("Source returned an empty image")
            return b"".join(chunks), kind
    raise ValueError("Too many image redirects")


def download(client, key, url, *, replace=False, store=files, allowed_content_types=None):
    if not replace and (cached := store.read(key)) and (allowed_content_types is None or cached[1] in allowed_content_types):
        return cached
    source_key = "source:" + hashlib.sha256(url.encode()).hexdigest()
    cached = None if replace else store.read(source_key)
    data, kind = cached or fetch_image(client, url)
    if allowed_content_types is not None and kind not in allowed_content_types:
        raise ValueError("Unsupported custom card image type")
    store.write(source_key, data, kind)
    return store.write(key, data, kind)


def _scope(db, job, phase):
    if phase == "stored":
        if job.get("card_ids"):
            return db.query(ImageCache).filter(False)
        query = db.query(ImageCache).filter(or_(ImageCache.image_key.startswith("uploaded-art:"), ImageCache.image_key.startswith("downloaded-variant-art:")))
        after = _checkpoint(db, job)
        return query.filter(ImageCache.cached_at >= after) if after else query
    languages = get_configured_sync_languages(db)
    if job.get("lang"):
        languages = [job["lang"]] if job["lang"] in languages else []
    if phase == "cards":
        query = db.query(Card).options(load_only(Card.id, Card.images_small, Card.images_large, Card.custom_image_url, Card.is_custom)).filter(Card.lang.in_(languages))
        if job.get("set_id"):
            selected = db.get(Set, job["set_id"])
            from services.catalogue_membership import set_card_filter
            query = query.filter(set_card_filter(db, selected)) if selected else query.filter(False)
        if job.get("card_ids"):
            query = query.filter(Card.id.in_(job["card_ids"]))
        after = _checkpoint(db, job)
        if after:
            query = query.filter(Card.updated_at >= after)
        return query
    if job.get("card_ids"):
        return db.query(Set).filter(False)
    query = db.query(Set).filter(Set.lang.in_(languages))
    return query.filter(Set.id == job["set_id"]) if job.get("set_id") else query


def refresh_slice(db, job, progress):
    store = files.for_database(db)
    phase = job.get("image_phase", "stored")
    model = {"cards": Card, "sets": Set, "stored": ImageCache}[phase]
    query = _scope(db, job, phase)
    if "total" not in job or not job["total"]:
        progress(total=sum(_scope(db, job, value).count() for value in ("stored", "cards", "sets")))
    if job.get("cursor"):
        query = query.filter(model.id > job["cursor"])
    rows = query.order_by(model.id).limit(12).all()
    if phase == "stored":
        copied = job.get("copied", 0)
        for row in rows:
            if not store.has(row.image_key, version=row.cached_at):
                store.write(row.image_key, row.data, row.content_type, version=row.cached_at)
                copied += 1
        current = job.get("current", 0) + len(rows)
        progress(image_phase="stored" if rows else "cards", cursor=rows[-1].id if rows else None,
                 current=current, copied=copied, message=f"Copied {copied} saved corrections to disk")
        return {"more": True, "current": current, "copied": copied}
    tasks = []
    for row in rows:
        if phase == "cards":
            urls = [(size, getattr(row, f"images_{size}") or row.images_large or row.images_small or row.custom_image_url) for size in ("small", "large")]
            for size, url in urls:
                if not url:
                    continue
                key = image_key(row.id, size, url)
                if row.is_custom:
                    key = f"card:{row.id}:{size}:manual:{hashlib.sha1(url.encode()).hexdigest()}"
                elif not row.images_small and not row.images_large:
                    key = f"card:{row.id}:{size}:custom"
                tasks.append((key, url))
        else:
            tasks.extend((f"set:{row.id}:{kind}:{hashlib.sha1(url.encode()).hexdigest()}", url)
                         for kind, url in (("logo", row.images_logo), ("symbol", row.images_symbol)) if url)
    # Existing SQLite cache bytes are copied locally, without downloading them again.
    legacy = {row.image_key: row for row in db.query(ImageCache).filter(ImageCache.image_key.in_([key for key, _ in tasks]))}
    for key, _ in tasks:
        if key in legacy and not store.has(key) and not job.get("replace"):
            row = legacy[key]
            store.write(key, row.data, row.content_type)
    db.commit()  # No database transaction remains open during network waits.
    downloaded, cached, failed = job.get("downloaded", 0), job.get("cached", 0), job.get("failed", 0)
    blocked, pauses = threading.Event(), []

    def fetch(task):
        key, url = task
        if blocked.is_set():
            return "deferred"
        if not job.get("replace") and store.has(key):
            return "cached"
        try:
            download(client, key, url, replace=job.get("replace", False), store=store,
                     allowed_content_types=RASTER_TYPES if ':manual:' in key else None)
            return "downloaded"
        except (httpx.HTTPError, OSError, ValueError) as error:
            logger.warning("Catalogue image download failed key=%s error=%s", key, type(error).__name__)
            if isinstance(error, httpx.RequestError) or isinstance(error, httpx.HTTPStatusError) and (error.response.status_code in {403, 429} or error.response.status_code >= 500):
                seconds = retry_after_seconds(error.response.headers) if isinstance(error, httpx.HTTPStatusError) else None
                pauses.append(ImagesUnavailable(max(300, seconds or 0)))
                blocked.set()
                return "deferred"
            return "failed"

    progress(message=f"Downloading {phase} images to disk")
    url_locks = {url: threading.Lock() for _, url in tasks}
    def serialized_fetch(task):
        # Small and large can share one URL. Avoid simultaneous duplicate
        # requests while retaining parallel downloads for distinct images.
        with url_locks[task[1]]:
            return fetch(task)
    retry_ids = set()
    with httpx.Client(timeout=20, follow_redirects=False) as client, ThreadPoolExecutor(max_workers=4) as pool:
        for (key, _), result in zip(tasks, pool.map(serialized_fetch, tasks)):
            downloaded += result == "downloaded"
            cached += result == "cached"
            failed += result == "failed"
            if result == 'failed' and phase == 'cards':
                retry_ids.add(key.split(':')[1])
        progress(downloaded=downloaded, cached=cached, failed=failed)
    if pauses:
        raise max(pauses, key=lambda pause: pause.retry_at)
    if retry_ids:
        # Retain only unavailable cards in the next incremental pass. A single
        # broken source image must not force another full 68,000-card scan.
        db.query(Card).filter(Card.id.in_(retry_ids)).update({Card.updated_at: dt.datetime.utcnow()}, synchronize_session=False)
        db.commit()
    current = job.get("current", 0) + len(rows)
    cursor = rows[-1].id if rows else None
    more = bool(rows) or phase == "cards"
    if not more and not job.get('set_id') and not job.get('card_ids') and not job.get('lang'):
        value = json.dumps({'at': job.get('created_at') or dt.datetime.now(dt.timezone.utc).isoformat(), 'languages': get_configured_sync_languages(db)})
        marker = db.get(Setting, CHECKPOINT_KEY)
        if marker:
            marker.value = value
        else:
            db.add(Setting(key=CHECKPOINT_KEY, value=value))
        db.commit()
    if not rows and phase == "cards":
        phase, cursor = "sets", None
    message = f"Images on disk: {downloaded} downloaded · {cached} already saved · {failed} unavailable"
    progress(image_phase=phase, cursor=cursor, current=current, downloaded=downloaded, cached=cached, failed=failed, message=message)
    return {"more": more, "current": current, "downloaded": downloaded, "cached": cached, "failed": failed, "message": message}
