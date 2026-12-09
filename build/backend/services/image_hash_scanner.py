"""Local perceptual image-hash card scanner.

Uses OpenCV contour detection + perspective warp (with automatic fallback to the
input frame) and 4 perceptual hashes (aHash, pHash, dHash, wHash) across 4 card
orientations (normal, mirrored, 180 deg, mirrored + 180 deg), stored in a
derived SQLite index beside ``card-images/`` so personal data stays untouched.
"""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
import datetime as dt
import hashlib
import io
import logging
from pathlib import Path
import sqlite3
import threading
from urllib.parse import quote

import numpy as np
from PIL import Image, ImageOps
from sqlalchemy import event
from sqlalchemy.orm import Session, selectinload, sessionmaker

from models import Card, ImageCache
from services import card_image_files, card_image_overrides, variant_artwork_store
from services.catalogue_image_downloads import image_key as catalogue_image_key

try:
    import imagehash
except ImportError:  # pragma: no cover - verified at runtime via is_available()
    imagehash = None

try:
    import cv2
except ImportError:  # pragma: no cover - optional warp fallback when absent
    cv2 = None


DEFAULT_MINIMUM_MATCH = 75
MIN_MATCH_PERCENT = 50
MAX_MATCH_PERCENT = 95
MAX_MATCHES = 10
HASH_SIZE = 8
MAX_HAMMING_BITS = HASH_SIZE * HASH_SIZE * 4  # 4 algorithms x 64 bits = 256
WARP_WIDTH = 500
WARP_HEIGHT = 700
_COMMIT_BATCH = 50

_POPCOUNT_LUT = np.array([bin(value).count("1") for value in range(256)], dtype=np.uint16)

_pool = ThreadPoolExecutor(max_workers=1, thread_name_prefix="catalogue-image-hash")
_lock = threading.Lock()
_states: dict[str, dict] = {}
_pending_cards: dict[str, set[str]] = {}
_pending_full: set[str] = set()
_matrix_cache: dict[tuple[str, int, tuple[str, ...]], tuple[list[str], list[int | None], np.ndarray]] = {}
_revisions: dict[str, int] = {}

logger = logging.getLogger(__name__)


def is_available() -> bool:
    return imagehash is not None


def opencv_available() -> bool:
    return cv2 is not None


def clamp_minimum_match(value) -> int:
    try:
        parsed = int(value)
    except (TypeError, ValueError):
        return DEFAULT_MINIMUM_MATCH
    return max(MIN_MATCH_PERCENT, min(MAX_MATCH_PERCENT, parsed))


def index_path(engine, *, create: bool = True) -> Path:
    images = Path(card_image_files.for_database(engine).root)
    folder = (images.parent if images.name == "card-images" else images) / "image-hash-index"
    if create:
        folder.mkdir(parents=True, exist_ok=True)
    return folder / "catalogue.sqlite3"


def index_exists(engine) -> bool:
    return index_path(engine, create=False).exists()


def _state_key(engine) -> str:
    return str(index_path(engine, create=False).resolve())


def _bump_revision(key: str) -> None:
    with _lock:
        _revisions[key] = _revisions.get(key, 0) + 1
        stale = [cache_key for cache_key in _matrix_cache if cache_key[0] == key]
        for cache_key in stale:
            _matrix_cache.pop(cache_key, None)


def connect(engine, *, create: bool = True) -> sqlite3.Connection:
    path = index_path(engine, create=create)
    connection = sqlite3.connect(str(path), timeout=30)
    connection.execute("PRAGMA journal_mode=WAL")
    connection.execute("PRAGMA synchronous=NORMAL")
    connection.execute(
        """
        CREATE TABLE IF NOT EXISTS card_hashes (
            card_id TEXT NOT NULL,
            source_key TEXT NOT NULL,
            variant_id INTEGER,
            lang TEXT NOT NULL,
            digest TEXT NOT NULL,
            hashes BLOB NOT NULL,
            updated_at TEXT NOT NULL,
            PRIMARY KEY (card_id, source_key)
        )
        """
    )
    connection.execute("CREATE INDEX IF NOT EXISTS idx_card_hashes_lang ON card_hashes (lang)")
    connection.execute("CREATE INDEX IF NOT EXISTS idx_card_hashes_card ON card_hashes (card_id)")
    connection.execute(
        """
        CREATE TABLE IF NOT EXISTS index_meta (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        )
        """
    )
    connection.commit()
    return connection


def _hash_to_uint64(value) -> np.uint64:
    bits = np.asarray(value.hash, dtype=np.uint8).ravel()
    packed = np.packbits(bits)
    return np.frombuffer(packed.tobytes(), dtype=">u8")[0].astype(np.uint64)


def compute_hashes(image: Image.Image) -> np.ndarray:
    """Return the 4 perceptual hashes (aHash, pHash, dHash, wHash) as uint64[4]."""
    if imagehash is None:
        raise RuntimeError("ImageHash is not installed in the running environment.")
    rgb = image.convert("RGB")
    return np.array(
        [
            _hash_to_uint64(imagehash.average_hash(rgb, hash_size=HASH_SIZE)),
            _hash_to_uint64(imagehash.phash(rgb, hash_size=HASH_SIZE)),
            _hash_to_uint64(imagehash.dhash(rgb, hash_size=HASH_SIZE)),
            _hash_to_uint64(imagehash.whash(rgb, hash_size=HASH_SIZE)),
        ],
        dtype="<u8",
    )


def compute_orientation_hashes(image: Image.Image) -> bytes:
    """Compute 4 perceptual hashes across 4 orientations (128-byte little-endian uint64[4, 4])."""
    rgb = image.convert("RGB")
    rotated = rgb.rotate(180)
    orientations = (
        rgb,
        ImageOps.mirror(rgb),
        rotated,
        ImageOps.mirror(rotated),
    )
    matrix = np.stack([compute_hashes(view) for view in orientations], axis=0).astype("<u8", copy=False)
    return matrix.tobytes()


def _order_corners(points: np.ndarray) -> np.ndarray:
    ordered = np.zeros((4, 2), dtype="float32")
    sums = points.sum(axis=1)
    diffs = np.diff(points, axis=1).ravel()
    ordered[0] = points[np.argmin(sums)]      # top-left
    ordered[2] = points[np.argmax(sums)]      # bottom-right
    ordered[1] = points[np.argmin(diffs)]     # top-right
    ordered[3] = points[np.argmax(diffs)]     # bottom-left
    return ordered


def warp_card_image(image: Image.Image) -> Image.Image | None:
    """Detect the largest card-shaped quadrilateral and perspective-warp it upright."""
    if cv2 is None:
        return None
    rgb = np.asarray(image.convert("RGB"))
    height, width = rgb.shape[:2]
    if height < 40 or width < 40:
        return None

    scale = 1.0
    max_dim = max(height, width)
    if max_dim > 1000:
        scale = 1000.0 / max_dim
        work = cv2.resize(rgb, (max(1, int(width * scale)), max(1, int(height * scale))), interpolation=cv2.INTER_AREA)
    else:
        work = rgb

    gray = cv2.cvtColor(work, cv2.COLOR_RGB2GRAY)
    blurred = cv2.GaussianBlur(gray, (5, 5), 0)
    edges = cv2.Canny(blurred, 40, 140)
    kernel = np.ones((3, 3), dtype=np.uint8)
    edges = cv2.dilate(edges, kernel, iterations=1)
    edges = cv2.morphologyEx(edges, cv2.MORPH_CLOSE, np.ones((5, 5), dtype=np.uint8))

    contours, _ = cv2.findContours(edges, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    if not contours:
        return None

    work_area = float(work.shape[0] * work.shape[1])
    best_quad = None
    for contour in sorted(contours, key=cv2.contourArea, reverse=True)[:8]:
        area = cv2.contourArea(contour)
        if area < work_area * 0.12:
            break
        perimeter = cv2.arcLength(contour, True)
        approx = cv2.approxPolyDP(contour, 0.02 * perimeter, True)
        if len(approx) != 4 or not cv2.isContourConvex(approx):
            continue
        corners = _order_corners(approx.reshape(4, 2).astype("float32"))
        top_w = float(np.linalg.norm(corners[1] - corners[0]))
        bot_w = float(np.linalg.norm(corners[2] - corners[3]))
        left_h = float(np.linalg.norm(corners[3] - corners[0]))
        right_h = float(np.linalg.norm(corners[2] - corners[1]))
        quad_w = max(top_w, bot_w)
        quad_h = max(left_h, right_h)
        if quad_w < 20 or quad_h < 20:
            continue
        aspect = quad_w / quad_h
        if not (0.45 <= aspect <= 0.95 or 1.05 <= aspect <= 2.22):
            continue
        best_quad = (corners / scale, quad_w > quad_h)
        break

    if best_quad is None:
        return None

    src_corners, is_landscape = best_quad
    dst_w, dst_h = (WARP_HEIGHT, WARP_WIDTH) if is_landscape else (WARP_WIDTH, WARP_HEIGHT)
    dst_corners = np.array(
        [[0, 0], [dst_w - 1, 0], [dst_w - 1, dst_h - 1], [0, dst_h - 1]],
        dtype="float32",
    )
    matrix = cv2.getPerspectiveTransform(src_corners, dst_corners)
    warped = cv2.warpPerspective(rgb, matrix, (dst_w, dst_h))
    result = Image.fromarray(warped)
    if is_landscape:
        result = result.rotate(90, expand=True)
    return result


def extract_card_views(image_bytes: bytes) -> tuple[list[Image.Image], bool]:
    """Decode upload bytes and produce normalized views (warped if found + raw fallback)."""
    with Image.open(io.BytesIO(image_bytes)) as opened:
        original = ImageOps.exif_transpose(opened).convert("RGB")
    warped = warp_card_image(original)
    views: list[Image.Image] = []
    if warped is not None:
        views.append(warped)
    views.append(original)
    if original.width > original.height * 1.15:
        # 180-deg is stored in the index, so a 90-deg turn covers both +/-90 deg.
        views.append(original.rotate(90, expand=True))
    return views, warped is not None


def _read_db_image_bytes(db: Session, store, key: str) -> bytes | None:
    """Read an ImageCache-backed override/variant image; respects deletion and version."""
    row = db.query(ImageCache).filter(ImageCache.image_key == key).first()
    if row is None:
        return None
    cached = store.read(key, version=row.cached_at)
    if cached is not None:
        return cached[0]
    if row.data:
        return bytes(row.data)
    return None


def _card_image_sources(db: Session, card: Card, store) -> list[tuple[str, int | None, str, bytes]]:
    """Return locally available (source_key, variant_id, sha256, bytes) for one card.

    Never fetches from the internet. Deduplicates identical image bytes per card
    so shared variant artwork is not hashed twice.
    """
    sources: list[tuple[str, int | None, str, bytes]] = []
    seen_digests: set[str] = set()

    def _add(source_key: str, variant_id: int | None, raw: bytes | None) -> None:
        if not raw:
            return
        digest = hashlib.sha256(raw).hexdigest()
        if digest in seen_digests:
            return
        seen_digests.add(digest)
        sources.append((source_key, variant_id, digest, raw))

    # 1. Base card image: uploaded override takes priority over cached catalogue image.
    base_override_key = card_image_overrides.image_key(card.id)
    base_override = _read_db_image_bytes(db, store, base_override_key)
    if base_override is not None:
        _add("override:default", None, base_override)
    else:
        for size, url in (("large", card.images_large), ("small", card.images_small)):
            if not url:
                continue
            cached = store.read(catalogue_image_key(card.id, size, url))
            if cached is not None:
                _add(f"catalogue:{size}", None, cached[0])
                break

    # 2. Variant-specific artwork: uploaded variant override, then downloaded variant image.
    for variant in getattr(card, "checklist_variants", ()) or ():
        override_key = card_image_overrides.image_key(card.id, variant.id)
        override_bytes = _read_db_image_bytes(db, store, override_key)
        if override_bytes is not None:
            _add(f"override:variant:{variant.id}", variant.id, override_bytes)
            continue
        review = variant_artwork_store.record(db, variant.id)
        if review.get("use_catalogue_image"):
            continue
        downloaded_key = variant_artwork_store.image_key(card.id, variant.id)
        downloaded_bytes = _read_db_image_bytes(db, store, downloaded_key)
        if downloaded_bytes is not None:
            _add(f"downloaded:variant:{variant.id}", variant.id, downloaded_bytes)

    return sources


def _index_card(
    db: Session,
    connection: sqlite3.Connection,
    card: Card,
    store,
    *,
    force: bool = False,
) -> tuple[bool, bool]:
    """Synchronize hash rows for one card. Returns (changed, failed)."""
    sources = _card_image_sources(db, card, store)
    existing = {
        source_key: (digest, lang, variant_id)
        for source_key, digest, lang, variant_id in connection.execute(
            "SELECT source_key, digest, lang, variant_id FROM card_hashes WHERE card_id = ?",
            (card.id,),
        ).fetchall()
    }
    active_keys = {source_key for source_key, _, _, _ in sources}
    changed = False
    failed = False
    now = dt.datetime.now(dt.timezone.utc).isoformat()
    card_lang = card.lang or "en"

    stale_keys = set(existing) - active_keys
    for stale_key in stale_keys:
        connection.execute(
            "DELETE FROM card_hashes WHERE card_id = ? AND source_key = ?",
            (card.id, stale_key),
        )
        changed = True

    for source_key, variant_id, digest, raw in sources:
        prev = existing.get(source_key)
        if not force and prev == (digest, card_lang, variant_id):
            continue
        try:
            with Image.open(io.BytesIO(raw)) as opened:
                img = ImageOps.exif_transpose(opened).convert("RGB")
            blob = compute_orientation_hashes(img)
        except Exception as exc:
            logger.warning("Failed to hash card=%s source=%s: %s", card.id, source_key, exc)
            failed = True
            continue
        connection.execute(
            """
            INSERT INTO card_hashes (card_id, source_key, variant_id, lang, digest, hashes, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(card_id, source_key) DO UPDATE SET
                variant_id = excluded.variant_id,
                lang = excluded.lang,
                digest = excluded.digest,
                hashes = excluded.hashes,
                updated_at = excluded.updated_at
            """,
            (card.id, source_key, variant_id, card_lang, digest, blob, now),
        )
        changed = True

    return changed, failed


def _remove_indexed_cards(connection: sqlite3.Connection, card_ids: list[str]) -> bool:
    removed = False
    for start in range(0, len(card_ids), 500):
        batch = card_ids[start:start + 500]
        placeholders = ",".join("?" for _ in batch)
        cursor = connection.execute(
            f"DELETE FROM card_hashes WHERE card_id IN ({placeholders})",
            batch,
        )
        if cursor.rowcount:
            removed = True
    return removed


def _count_indexed(engine, languages: list[str]) -> tuple[int, int]:
    """Return (distinct_cards, total_image_hashes) for the configured languages."""
    if not languages or not index_exists(engine):
        return 0, 0
    placeholders = ",".join("?" for _ in languages)
    try:
        with closing(connect(engine, create=False)) as connection:
            row = connection.execute(
                f"SELECT COUNT(DISTINCT card_id), COUNT(*) FROM card_hashes WHERE lang IN ({placeholders})",
                languages,
            ).fetchone()
            return int(row[0] or 0), int(row[1] or 0)
    except sqlite3.Error:
        return 0, 0


def status(engine) -> dict:
    from services.card_visibility import get_configured_sync_languages

    with sessionmaker(bind=engine)() as db:
        languages = get_configured_sync_languages(db)
    key = _state_key(engine)
    indexed_cards, indexed_images = _count_indexed(engine, languages)
    with _lock:
        current = dict(
            _states.get(
                key,
                {
                    "status": "idle",
                    "current": 0,
                    "total": 0,
                    "changed": 0,
                    "failed": 0,
                    "error": None,
                },
            )
        )
    current.pop("cancel", None)
    current["available"] = is_available()
    current["opencv_available"] = opencv_available()
    current["indexed_cards"] = indexed_cards
    current["indexed_images"] = indexed_images
    current["languages"] = languages
    return current


def index_cards_now(db: Session, card_ids: list[str] | None = None, *, force: bool = False) -> dict:
    """Synchronously index the given cards (or all sync-language cards) on ``db``."""
    from services.card_visibility import get_configured_sync_languages

    engine = db.get_bind()
    key = _state_key(engine)
    languages = get_configured_sync_languages(db)
    store = card_image_files.for_database(db)

    query = db.query(Card).options(selectinload(Card.checklist_variants)).filter(Card.is_custom.is_not(True))
    if card_ids is not None:
        ids = sorted({str(cid) for cid in card_ids if cid})
        cards = query.filter(Card.id.in_(ids)).all() if ids else []
    else:
        ids = None
        cards = query.filter(Card.lang.in_(languages)).all() if languages else []

    changed_count = 0
    failed_count = 0
    checked = 0
    with closing(connect(engine, create=True)) as connection:
        if ids is not None:
            found_by_id = {card.id: card for card in cards}
            missing_or_disabled = [
                cid for cid in ids
                if cid not in found_by_id or (found_by_id[cid].lang or "en") not in languages
            ]
            if missing_or_disabled and _remove_indexed_cards(connection, missing_or_disabled):
                changed_count += len(missing_or_disabled)
            active_cards = [card for card in cards if (card.lang or "en") in languages]
        else:
            active_ids = {card.id for card in cards}
            indexed_ids = {
                row[0] for row in connection.execute("SELECT DISTINCT card_id FROM card_hashes").fetchall()
            }
            stale_ids = sorted(indexed_ids - active_ids)
            if stale_ids and _remove_indexed_cards(connection, stale_ids):
                changed_count += len(stale_ids)
            active_cards = cards

        for card in active_cards:
            checked += 1
            did_change, did_fail = _index_card(db, connection, card, store, force=force)
            if did_change:
                changed_count += 1
            if did_fail:
                failed_count += 1
            if checked % _COMMIT_BATCH == 0:
                connection.commit()
        connection.commit()

    if changed_count:
        _bump_revision(key)
    indexed_cards, indexed_images = _count_indexed(engine, languages)
    return {
        "checked": checked,
        "changed": changed_count,
        "failed": failed_count,
        "indexed_cards": indexed_cards,
        "indexed_images": indexed_images,
    }


def _run(engine, card_ids: list[str] | None, *, force: bool = False) -> None:
    from services.card_visibility import get_configured_sync_languages

    key = _state_key(engine)
    with _lock:
        state = _states.get(key)
        if state is None:
            return
        cancel_event: threading.Event = state["cancel"]

    try:
        if not is_available():
            raise RuntimeError("ImageHash is not installed. Rebuild the image to enable visual hash scanning.")

        with sessionmaker(bind=engine)() as db:
            languages = get_configured_sync_languages(db)
            store = card_image_files.for_database(db)
            query = db.query(Card).options(selectinload(Card.checklist_variants)).filter(Card.is_custom.is_not(True))
            if card_ids is not None:
                ids = sorted({str(cid) for cid in card_ids if cid})
                cards = query.filter(Card.id.in_(ids)).all() if ids else []
            else:
                ids = None
                cards = query.filter(Card.lang.in_(languages)).all() if languages else []

            with closing(connect(engine, create=True)) as connection:
                if ids is not None:
                    found_by_id = {card.id: card for card in cards}
                    remove_ids = [
                        cid for cid in ids
                        if cid not in found_by_id or (found_by_id[cid].lang or "en") not in languages
                    ]
                    if remove_ids and _remove_indexed_cards(connection, remove_ids):
                        connection.commit()
                        _bump_revision(key)
                    active_cards = [card for card in cards if (card.lang or "en") in languages]
                else:
                    active_ids = {card.id for card in cards}
                    indexed_ids = {
                        row[0] for row in connection.execute("SELECT DISTINCT card_id FROM card_hashes").fetchall()
                    }
                    stale_ids = sorted(indexed_ids - active_ids)
                    if stale_ids and _remove_indexed_cards(connection, stale_ids):
                        connection.commit()
                        _bump_revision(key)
                    active_cards = cards

                with _lock:
                    state["total"] = len(active_cards)
                    state["current"] = 0
                    state["changed"] = 0
                    state["failed"] = 0

                any_changed = False
                for index, card in enumerate(active_cards, start=1):
                    if cancel_event.is_set():
                        connection.commit()
                        if any_changed:
                            _bump_revision(key)
                        with _lock:
                            state["status"] = "cancelled"
                        return
                    did_change, did_fail = _index_card(db, connection, card, store, force=force)
                    if did_change:
                        any_changed = True
                    with _lock:
                        state["current"] = index
                        if did_change:
                            state["changed"] += 1
                        if did_fail:
                            state["failed"] += 1
                    if index % _COMMIT_BATCH == 0:
                        connection.commit()
                        if any_changed:
                            _bump_revision(key)
                            any_changed = False
                connection.commit()
                if any_changed:
                    _bump_revision(key)

        with _lock:
            state["status"] = "idle"
            state["error"] = None
    except Exception as exc:
        logger.exception("Image-hash index job failed")
        with _lock:
            state["status"] = "failed"
            state["error"] = str(exc)
    finally:
        next_full = False
        next_cards: list[str] | None = None
        with _lock:
            if key in _pending_full:
                _pending_full.discard(key)
                _pending_cards.pop(key, None)
                next_full = True
            elif _pending_cards.get(key):
                next_cards = sorted(_pending_cards.pop(key))
        if next_full:
            start(engine, None)
        elif next_cards:
            start(engine, next_cards)


def start(engine, card_ids: list[str] | None = None, *, rebuild: bool = False) -> dict:
    if not is_available():
        raise RuntimeError("ImageHash is not installed in the running environment.")
    key = _state_key(engine)
    with _lock:
        current = _states.get(key)
        if current and current.get("status") == "running":
            if card_ids is None:
                _pending_full.add(key)
            else:
                _pending_cards.setdefault(key, set()).update(str(cid) for cid in card_ids if cid)
            return status_without_lock(engine, key)
        _states[key] = {
            "status": "running",
            "current": 0,
            "total": len(card_ids) if card_ids is not None else 0,
            "changed": 0,
            "failed": 0,
            "error": None,
            "cancel": threading.Event(),
        }
    _pool.submit(_run, engine, list(card_ids) if card_ids is not None else None, force=rebuild)
    return status(engine)


def status_without_lock(engine, key: str) -> dict:
    current = dict(_states.get(key, {"status": "idle", "current": 0, "total": 0, "changed": 0, "failed": 0, "error": None}))
    current.pop("cancel", None)
    current["available"] = is_available()
    current["opencv_available"] = opencv_available()
    return current


def cancel(engine) -> dict:
    key = _state_key(engine)
    with _lock:
        _pending_full.discard(key)
        _pending_cards.pop(key, None)
        state = _states.get(key)
        if state and state.get("status") == "running":
            state["cancel"].set()
    return status(engine)


def _should_auto_update(engine) -> bool:
    if not is_available():
        return False
    if index_exists(engine):
        return True
    try:
        from services.scanner_availability import scanner_engine
        with sessionmaker(bind=engine)() as db:
            return scanner_engine(db) == "image_hash"
    except Exception:
        return False


def mark_card_changed(db, card_id: str | None, *, immediate: bool = False) -> None:
    """Queue an incremental hash update whenever a card's image or override changes."""
    if not card_id:
        return
    if immediate:
        engine = db.get_bind() if hasattr(db, "get_bind") else db
        if _should_auto_update(engine):
            start(engine, [str(card_id)])
        return
    if isinstance(db, Session):
        db.info.setdefault("_image_hash_changed_cards", set()).add(str(card_id))


def mark_languages_changed(engine) -> None:
    """Refresh the derived hash index when Data & Sync languages change."""
    if is_available() and index_exists(engine):
        start(engine, None)


@event.listens_for(Session, "after_commit")
def _after_commit(session: Session) -> None:
    changed = session.info.pop("_image_hash_changed_cards", None)
    if not changed:
        return
    engine = session.get_bind()
    if _should_auto_update(engine):
        start(engine, sorted(changed))


@event.listens_for(Session, "after_rollback")
def _after_rollback(session: Session) -> None:
    session.info.pop("_image_hash_changed_cards", None)


def _load_hash_matrix(engine, languages: list[str]) -> tuple[list[str], list[int | None], np.ndarray]:
    key = _state_key(engine)
    lang_tuple = tuple(sorted(set(languages)))
    if not lang_tuple or not index_exists(engine):
        return [], [], np.empty((0, 4, 4), dtype=np.uint64)

    with _lock:
        rev = _revisions.get(key, 0)
        cached = _matrix_cache.get((key, rev, lang_tuple))
        if cached is not None:
            return cached

    placeholders = ",".join("?" for _ in lang_tuple)
    with closing(connect(engine, create=False)) as connection:
        rows = connection.execute(
            f"SELECT card_id, variant_id, hashes FROM card_hashes WHERE lang IN ({placeholders})",
            lang_tuple,
        ).fetchall()

    card_ids: list[str] = []
    variant_ids: list[int | None] = []
    blobs: list[bytes] = []
    for card_id, variant_id, blob in rows:
        if blob and len(blob) == 128:
            card_ids.append(card_id)
            variant_ids.append(variant_id)
            blobs.append(blob)

    if not blobs:
        result = ([], [], np.empty((0, 4, 4), dtype=np.uint64))
    else:
        matrix = np.frombuffer(b"".join(blobs), dtype="<u8").reshape(len(blobs), 4, 4).astype(np.uint64, copy=False)
        result = (card_ids, variant_ids, matrix)

    with _lock:
        current_rev = _revisions.get(key, 0)
        if current_rev == rev:
            _matrix_cache[(key, rev, lang_tuple)] = result
    return result


def _vectorized_min_distances(matrix: np.ndarray, query_hashes: np.ndarray) -> np.ndarray:
    """Compute minimum combined Hamming distance (0..256) per row across 4 orientations."""
    # matrix: (N, 4, 4) uint64; query_hashes: (4,) uint64
    xor = np.bitwise_xor(matrix, query_hashes.reshape(1, 1, 4))
    byte_view = xor.view(np.uint8).reshape(matrix.shape[0], 4, 32)
    distances = _POPCOUNT_LUT[byte_view].sum(axis=2)  # (N, 4)
    return distances.min(axis=1)  # (N,)


def recognize(
    db: Session,
    user_id: int,
    data: bytes,
    language: str = "auto",
    minimum: int = DEFAULT_MINIMUM_MATCH,
    limit: int = MAX_MATCHES,
) -> dict:
    """Match one card photo against the derived image-hash index."""
    from services.card_visibility import get_configured_sync_languages
    from services.scanner_cards import enrich_scan_matches
    from services.tcgdex_languages import normalize_tcgdex_language

    if not is_available():
        raise RuntimeError("ImageHash is not installed in the running environment.")

    minimum_pct = clamp_minimum_match(minimum)
    sync_languages = get_configured_sync_languages(db)
    requested_lang = normalize_tcgdex_language(language) if language and language != "auto" else "auto"
    active_languages = [requested_lang] if requested_lang != "auto" and requested_lang in sync_languages else sync_languages

    engine = db.get_bind()
    card_ids, variant_ids, matrix = _load_hash_matrix(engine, active_languages)
    if not card_ids:
        return {
            "recognized": {
                "engine": "image_hash",
                "minimum_match": minimum_pct,
                "indexed_cards": 0,
            },
            "matches": [],
            "_identity_confident": False,
            "_identity_decision": "image_hash_empty",
        }

    views, warped = extract_card_views(data)
    best_distances: np.ndarray | None = None
    for view in views:
        query_hashes = compute_hashes(view).astype(np.uint64, copy=False)
        distances = _vectorized_min_distances(matrix, query_hashes)
        best_distances = distances if best_distances is None else np.minimum(best_distances, distances)

    assert best_distances is not None
    # Collapse multiple indexed sources per card_id by lowest Hamming distance.
    best_by_card: dict[str, tuple[int, int, int | None]] = {}
    for idx, dist_val in enumerate(best_distances.tolist()):
        score = max(0, min(100, int(round(100.0 * (1.0 - dist_val / float(MAX_HAMMING_BITS))))))
        if score < minimum_pct:
            continue
        cid = card_ids[idx]
        prev = best_by_card.get(cid)
        if prev is None or dist_val < prev[0]:
            best_by_card[cid] = (dist_val, score, variant_ids[idx])

    ranked = sorted(best_by_card.items(), key=lambda item: (item[1][0], -item[1][1], item[0]))[: max(1, int(limit))]
    if not ranked:
        return {
            "recognized": {
                "engine": "image_hash",
                "minimum_match": minimum_pct,
                "warped": warped,
                "indexed_cards": len(set(card_ids)),
            },
            "matches": [],
            "_identity_confident": False,
            "_identity_decision": "image_hash_no_match",
        }

    selected_ids = [cid for cid, _ in ranked]
    cards_by_id = {
        card.id: card
        for card in db.query(Card).filter(Card.id.in_(selected_ids), Card.is_custom.is_not(True)).all()
    }
    raw_matches = []
    for cid, (dist_val, score, matched_variant_id) in ranked:
        card = cards_by_id.get(cid)
        if card is None:
            continue
        raw_matches.append(
            {
                "id": card.id,
                "tcg_card_id": card.tcg_card_id or card.id,
                "name": card.name,
                "number": card.number,
                "lang": card.lang,
                "_lang": card.lang,
                "image": f"/api/images/card/{quote(card.id, safe='')}/small",
                "image_hd": f"/api/images/card/{quote(card.id, safe='')}/large",
                "match_score": score,
                "match_kind": "image_hash",
                "hash_distance": dist_val,
                "matched_variant_id": matched_variant_id,
            }
        )

    enriched = enrich_scan_matches(db, raw_matches)
    card_image_overrides.annotate_image_overrides(db, enriched)
    for item in enriched:
        if item.get("image_override_url"):
            item["image"] = item["image_override_url"]
            item["image_hd"] = item["image_override_url"]

    # Always let the user review candidates when multiple cards pass the threshold.
    top_confident = len(enriched) == 1 and enriched[0].get("match_score", 0) >= max(minimum_pct, 88)
    return {
        "recognized": {
            "engine": "image_hash",
            "minimum_match": minimum_pct,
            "warped": warped,
            "indexed_cards": len(set(card_ids)),
            "name": enriched[0].get("name") if enriched else None,
            "number": enriched[0].get("number") if enriched else None,
        },
        "matches": enriched,
        "_identity_confident": top_confident,
        "_identity_decision": "image_hash_single" if top_confident else "image_hash_candidates",
    }
