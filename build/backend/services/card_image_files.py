"""Atomic disk image storage. Database image keys remain valid without a migration."""
import datetime as dt
import hashlib
import json
import logging
import os
from pathlib import Path
import re
import tempfile
import threading
import weakref
from functools import partial
from types import SimpleNamespace

from filelock import FileLock
from services.storage_permissions import ensure_directory, readable_image_file

ROOT = Path(os.getenv("CARD_IMAGE_CACHE_DIR", "/app/data/card-images"))
REGENERABLE = ("card:", "set:", "product:", "source:")
_HEX = re.compile(r"[a-f0-9]{64}")
_temporary = weakref.WeakKeyDictionary()
_roots_lock = threading.Lock()
logger = logging.getLogger(__name__)


def for_database(db):
    """Docker uses its explicit data mount; local/test databases stay isolated."""
    engine = db.get_bind() if hasattr(db, "get_bind") else db
    root = ROOT
    if not os.getenv("CARD_IMAGE_CACHE_DIR") and ROOT == Path("/app/data/card-images"):
        path = engine.url.database
        if path and path != ":memory:":
            directory = Path(path).resolve().parent
            root = directory.parent / 'data' / 'card-images' if directory.name == 'db' else directory / 'card-images'
        else:
            with _roots_lock:
                if engine not in _temporary:
                    _temporary[engine] = tempfile.TemporaryDirectory(prefix="pokevault-card-images-")
                root = Path(_temporary[engine].name)
    return SimpleNamespace(root=str(root), **{name: partial(function, root=root, **({'database': db} if name == 'write' else {})) for name, function in
                             (("read", read), ("has", has), ("write", write), ("forget", forget), ("manifests", manifests), ("clear_regenerable", clear_regenerable))})


def has(key, *, version=None, root=None):
    root = root or ROOT
    try:
        info = json.loads(_manifest(key, root).read_text(encoding="utf-8"))
        digest = info.get("digest", "")
        if info.get("key") != key or not _HEX.fullmatch(digest) or version is not None and info.get("version") != str(version):
            return False
        path = root / "blobs" / digest[:2] / (digest + ".img")
        return path.resolve().is_relative_to(root.resolve()) and path.stat().st_size == info.get("length")
    except (OSError, ValueError, TypeError):
        return False


def _manifest(key, root):
    return root / "entries" / (hashlib.sha256(key.encode()).hexdigest() + ".json")


def read(key, *, version=None, root=None):
    root = root or ROOT
    try:
        info = json.loads(_manifest(key, root).read_text(encoding="utf-8"))
        digest = info.get("digest", "")
        if info.get("key") != key or not _HEX.fullmatch(digest) or version is not None and info.get("version") != str(version):
            return None
        path = root / "blobs" / digest[:2] / (digest + ".img")
        if not path.resolve().is_relative_to(root.resolve()):
            return None
        data = path.read_bytes()
        if len(data) != info.get("length") or hashlib.sha256(data).hexdigest() != digest:
            return None
        return data, info["content_type"]
    except (OSError, ValueError, TypeError, KeyError):
        return None


def _atomic(path, data):
    ensure_directory(path.parent)
    descriptor, temporary = tempfile.mkstemp(prefix=".image-", dir=path.parent)
    try:
        with os.fdopen(descriptor, "wb") as stream:
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        readable_image_file(temporary)
        os.replace(temporary, path)
    finally:
        Path(temporary).unlink(missing_ok=True)


def write(key, data, content_type, *, version=None, root=None, database=None):
    if not data:
        raise ValueError("Cannot save an empty image")
    root = root or ROOT
    ensure_directory(root)
    digest = hashlib.sha256(data).hexdigest()
    info = {"key": key, "digest": digest, "length": len(data), "content_type": content_type,
            "version": str(version) if version is not None else None, "updated_at": dt.datetime.now(dt.timezone.utc).isoformat()}
    with FileLock(str(root / ".storage.lock"), timeout=30):
        blob = root / "blobs" / digest[:2] / (digest + ".img")
        if not blob.exists() or hashlib.sha256(blob.read_bytes()).hexdigest() != digest:
            _atomic(blob, data)
        _atomic(_manifest(key, root), json.dumps(info).encode())
    logger.debug("Image saved on disk key=%s bytes=%s", key, len(data))
    if database is not None and hasattr(database, 'get_bind') and key.startswith('card:'):
        from services.image_hash_scanner import mark_card_changed
        mark_card_changed(database, key.split(':', 2)[1], immediate=True)
    return data, content_type


def forget(key, *, root=None):
    _manifest(key, root or ROOT).unlink(missing_ok=True)


def manifests(*, root=None):
    root = root or ROOT
    for path in (root / "entries").glob("*.json"):
        try:
            info = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(info.get("key"), str) and _manifest(info["key"], root) == path:
                yield info
        except (OSError, ValueError, TypeError):
            continue


def clear_regenerable(*, root=None):
    root = root or ROOT
    ensure_directory(root)
    removed = 0
    with FileLock(str(root / ".storage.lock"), timeout=30):
        for info in list(manifests(root=root)):
            if info["key"].startswith(REGENERABLE):
                forget(info["key"], root=root)
                removed += 1
        retained = {info.get("digest") for info in manifests(root=root)}
        root = root.resolve()
        for path in (root / "blobs").glob("*/*.img"):
            if _HEX.fullmatch(path.stem) and path.stem not in retained and path.resolve().is_relative_to(root):
                path.unlink(missing_ok=True)
    return removed
