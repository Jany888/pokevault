"""Local perceptual image-hash card scanner (v2 multi-region + color + Lab diagnostics).

Uses multi-pass OpenCV contour detection + perspective warp (with centered card-aspect
fallbacks) and a 512-bit (8 x uint64) illumination- & white-balance-normalized signature
across 4 card orientations (normal, mirrored, 180 deg, mirrored + 180 deg):
  0: Full-card CLAHE pHash (64b)
  1: Full-card CLAHE horizontal dHash (64b)
  2: Illustration box (x: 8..92%, y: 10..54%) CLAHE pHash (64b)
  3: Illustration box CLAHE horizontal dHash (64b)
  4: Illustration box CLAHE vertical dHash (64b)
  5: Center subject box (x: 12..88%, y: 14..76%) CLAHE pHash (64b)
  6: Spatial 8x8 CIE Lab a* median-centered chroma (64b)
  7: Spatial 8x8 CIE Lab b* median-centered chroma (64b)

Stored in a derived SQLite index beside ``card-images/`` so personal data stays untouched.
"""

from __future__ import annotations

import base64
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
import datetime as dt
import hashlib
import io
import json
import logging
import os
from pathlib import Path
import sqlite3
import threading
import time
from urllib.parse import quote

import numpy as np
from PIL import Image, ImageDraw, ImageOps
from sqlalchemy import event, func
from sqlalchemy.orm import Session, defer, selectinload, sessionmaker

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


SCHEMA_VERSION = "2"
DEFAULT_MINIMUM_MATCH = 75
MIN_MATCH_PERCENT = 50
MAX_MATCH_PERCENT = 95
MAX_MATCHES = 10
HASH_SIZE = 8
NUM_HASH_WORDS = 8  # 8 x uint64 = 512 bits per orientation
ORIENTATION_LABELS = ("normal", "mirrored", "rotated_180", "mirrored_180")
BLOB_BYTES = NUM_HASH_WORDS * len(ORIENTATION_LABELS) * 8  # 256 bytes
MAX_HAMMING_BITS = HASH_SIZE * HASH_SIZE * NUM_HASH_WORDS  # 512
WARP_WIDTH = 500
WARP_HEIGHT = 700
_COMMIT_BATCH = 200
_HASH_WORKERS = max(2, min(8, os.cpu_count() or 4))

_POPCOUNT_LUT = np.array([bin(value).count("1") for value in range(256)], dtype=np.uint16)

_pool = ThreadPoolExecutor(max_workers=1, thread_name_prefix="catalogue-image-hash")
_hash_pool = ThreadPoolExecutor(max_workers=_HASH_WORKERS, thread_name_prefix="card-hash-worker")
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


def index_folder(engine, *, create: bool = True) -> Path:
    images = Path(card_image_files.for_database(engine).root)
    folder = (images.parent if images.name == "card-images" else images) / "image-hash-index"
    if create:
        folder.mkdir(parents=True, exist_ok=True)
    return folder


def index_path(engine, *, create: bool = True) -> Path:
    return index_folder(engine, create=create) / "catalogue.sqlite3"


def last_lab_report_path(engine, *, create: bool = False) -> Path:
    return index_folder(engine, create=create) / "last-lab-run.json"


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
    row = connection.execute("SELECT value FROM index_meta WHERE key = 'schema_version'").fetchone()
    current_schema = row[0] if row else None
    if current_schema != SCHEMA_VERSION and create:
        connection.execute("DELETE FROM card_hashes")
        connection.execute(
            "INSERT INTO index_meta (key, value) VALUES ('schema_version', ?) "
            "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            (SCHEMA_VERSION,),
        )
    connection.commit()
    return connection


def _pack_bits64(bits) -> np.uint64:
    arr = np.asarray(bits, dtype=np.uint8).ravel()[:64]
    packed = np.packbits(arr)
    return np.frombuffer(packed.tobytes(), dtype=">u8")[0].astype(np.uint64)


def _fast_phash64(gray_2d: np.ndarray) -> np.uint64:
    small32 = cv2.resize(gray_2d, (32, 32), interpolation=cv2.INTER_AREA).astype(np.float32)
    dct = cv2.dct(small32)[:8, :8]
    flat = dct.ravel()
    med = np.median(flat[1:])
    return _pack_bits64(flat > med)


def _fast_dhash_h64(gray_2d: np.ndarray) -> np.uint64:
    small = cv2.resize(gray_2d, (9, 8), interpolation=cv2.INTER_AREA)
    return _pack_bits64((small[:, 1:] > small[:, :-1]).ravel())


def _fast_dhash_v64(gray_2d: np.ndarray) -> np.uint64:
    small = cv2.resize(gray_2d, (8, 9), interpolation=cv2.INTER_AREA)
    return _pack_bits64((small[1:, :] > small[:-1, :]).ravel())


def _lab_chroma_128(rgb_arr: np.ndarray) -> tuple[np.uint64, np.uint64]:
    h, w = rgb_arr.shape[:2]
    x0, x1 = int(w * 0.07), max(int(w * 0.07) + 1, int(w * 0.93))
    y0, y1 = int(h * 0.07), max(int(h * 0.07) + 1, int(h * 0.93))
    inset = rgb_arr[y0:y1, x0:x1]
    if cv2 is not None:
        small = cv2.resize(inset, (8, 8), interpolation=cv2.INTER_AREA)
        lab = cv2.cvtColor(small, cv2.COLOR_RGB2LAB).astype(np.float32)
        a_ch = lab[:, :, 1]
        b_ch = lab[:, :, 2]
    else:
        pil_small = Image.fromarray(inset).resize((8, 8), Image.Resampling.BILINEAR)
        arr8 = np.asarray(pil_small, dtype=np.float32)
        a_ch = arr8[:, :, 0] - arr8[:, :, 1]
        b_ch = 0.5 * (arr8[:, :, 0] + arr8[:, :, 1]) - arr8[:, :, 2]
    return _pack_bits64(a_ch > np.median(a_ch)), _pack_bits64(b_ch > np.median(b_ch))


def _compute_hashes_from_canonical_rgb(arr_160x224: np.ndarray) -> np.ndarray:
    """Compute the 8 x uint64 (512-bit) signature on a canonical (224, 160, 3) RGB array."""
    if cv2 is not None:
        clahe = cv2.createCLAHE(clipLimit=2.0, tileGridSize=(4, 4))
        gray = clahe.apply(cv2.cvtColor(arr_160x224, cv2.COLOR_RGB2GRAY))
        art_gray = gray[int(224 * 0.10):int(224 * 0.54), int(160 * 0.08):int(160 * 0.92)]
        mid_gray = gray[int(224 * 0.14):int(224 * 0.76), int(160 * 0.12):int(160 * 0.88)]
        ca, cb = _lab_chroma_128(arr_160x224)
        return np.array(
            [
                _fast_phash64(gray),
                _fast_dhash_h64(gray),
                _fast_phash64(art_gray),
                _fast_dhash_h64(art_gray),
                _fast_dhash_v64(art_gray),
                _fast_phash64(mid_gray),
                ca,
                cb,
            ],
            dtype="<u8",
        )

    # Pure-Pillow + imagehash fallback when OpenCV is absent.
    pil_full = ImageOps.autocontrast(Image.fromarray(arr_160x224).convert("L"), cutoff=1)
    pil_art = pil_full.crop((int(160 * 0.08), int(224 * 0.10), int(160 * 0.92), int(224 * 0.54)))
    pil_mid = pil_full.crop((int(160 * 0.12), int(224 * 0.14), int(160 * 0.88), int(224 * 0.76)))
    ca, cb = _lab_chroma_128(arr_160x224)
    return np.array(
        [
            _pack_bits64(imagehash.phash(pil_full, hash_size=HASH_SIZE).hash),
            _pack_bits64(imagehash.dhash(pil_full, hash_size=HASH_SIZE).hash),
            _pack_bits64(imagehash.phash(pil_art, hash_size=HASH_SIZE).hash),
            _pack_bits64(imagehash.dhash(pil_art, hash_size=HASH_SIZE).hash),
            _pack_bits64(imagehash.dhash_vertical(pil_art, hash_size=HASH_SIZE).hash),
            _pack_bits64(imagehash.phash(pil_mid, hash_size=HASH_SIZE).hash),
            ca,
            cb,
        ],
        dtype="<u8",
    )


def _to_canonical_rgb(image: Image.Image) -> np.ndarray:
    rgb = np.asarray(image.convert("RGB"))
    if cv2 is not None:
        return cv2.resize(rgb, (160, 224), interpolation=cv2.INTER_AREA)
    return np.asarray(image.convert("RGB").resize((160, 224), Image.Resampling.BILINEAR))


def compute_hashes(image: Image.Image) -> np.ndarray:
    """Return the 8-word (512-bit) multi-region + color perceptual hash as uint64[8]."""
    if imagehash is None:
        raise RuntimeError("ImageHash is not installed in the running environment.")
    return _compute_hashes_from_canonical_rgb(_to_canonical_rgb(image))


def compute_orientation_hashes(image: Image.Image) -> bytes:
    """Compute 512-bit hashes across 4 orientations (256-byte little-endian uint64[4, 8])."""
    if imagehash is None:
        raise RuntimeError("ImageHash is not installed in the running environment.")
    base = _to_canonical_rgb(image)
    orientations = (
        base,                      # normal
        base[:, ::-1, :],          # mirrored
        base[::-1, ::-1, :],       # rotated 180
        base[::-1, :, :],          # mirrored + rotated 180
    )
    matrix = np.stack([_compute_hashes_from_canonical_rgb(view) for view in orientations], axis=0).astype("<u8", copy=False)
    return matrix.tobytes()


def _hash_raw_bytes(raw: bytes) -> bytes:
    with Image.open(io.BytesIO(raw)) as opened:
        img = ImageOps.exif_transpose(opened).convert("RGB")
        return compute_orientation_hashes(img)


def _order_corners_cyclic(points: np.ndarray) -> np.ndarray:
    """Order 4 convex quad points clockwise as [TL, TR, BR, BL] even under large tilt."""
    pts = points.reshape(4, 2).astype("float32")
    center = pts.mean(axis=0)
    angles = np.arctan2(pts[:, 1] - center[1], pts[:, 0] - center[0])
    pts = pts[np.argsort(angles)]
    if cv2 is not None and cv2.contourArea(pts, oriented=True) < 0:
        pts = pts[::-1]

    best_shift = 0
    best_top_y = 1e18
    for shift in range(4):
        rolled = np.roll(pts, -shift, axis=0)
        if rolled[1, 0] > rolled[0, 0]:
            top_y = float(rolled[0, 1] + rolled[1, 1])
            if top_y < best_top_y:
                best_top_y = top_y
                best_shift = shift
    return np.roll(pts, -best_shift, axis=0)


def _fit_quad_from_contour(contour: np.ndarray) -> np.ndarray | None:
    hull = cv2.convexHull(contour)
    perimeter = cv2.arcLength(hull, True)
    if perimeter < 40:
        return None
    for eps in (0.015, 0.025, 0.035, 0.05, 0.07):
        approx = cv2.approxPolyDP(hull, eps * perimeter, True)
        if len(approx) == 4 and cv2.isContourConvex(approx):
            return approx.reshape(4, 2).astype("float32")
    rect = cv2.minAreaRect(hull)
    return cv2.boxPoints(rect).astype("float32")


def detect_card_quad(image: Image.Image) -> tuple[np.ndarray, bool, Image.Image] | None:
    """Detect the best card-proportioned quadrilateral and perspective-warp it upright.

    Returns ``(src_corners_in_original_coords, is_landscape, warped_pil)`` or ``None``.
    """
    if cv2 is None:
        return None
    rgb = np.asarray(image.convert("RGB"))
    height, width = rgb.shape[:2]
    if height < 40 or width < 40:
        return None

    scale = min(1.0, 900.0 / float(max(height, width)))
    if scale < 1.0:
        work = cv2.resize(rgb, (max(1, int(width * scale)), max(1, int(height * scale))), interpolation=cv2.INTER_AREA)
    else:
        work = rgb
    wh, ww = work.shape[:2]
    work_area = float(wh * ww)

    smooth = cv2.bilateralFilter(work, 7, 55, 55)
    gray = cv2.cvtColor(smooth, cv2.COLOR_RGB2GRAY)
    clahe = cv2.createCLAHE(clipLimit=2.0, tileGridSize=(4, 4)).apply(gray)
    blur = cv2.GaussianBlur(clahe, (5, 5), 0)
    hsv = cv2.cvtColor(smooth, cv2.COLOR_RGB2HSV)

    edge_maps = (
        cv2.Canny(blur, 25, 90),
        cv2.Canny(blur, 50, 150),
        cv2.Canny(cv2.GaussianBlur(gray, (5, 5), 0), 35, 120),
        cv2.Canny(cv2.GaussianBlur(hsv[:, :, 1], (5, 5), 0), 30, 110),
    )

    target_ratio = 63.0 / 88.0
    best_candidate: tuple[np.ndarray, bool] | None = None
    best_score = -1.0
    k3 = np.ones((3, 3), dtype=np.uint8)
    k5 = np.ones((5, 5), dtype=np.uint8)

    for edges in edge_maps:
        closed = cv2.morphologyEx(cv2.dilate(edges, k3, iterations=1), cv2.MORPH_CLOSE, k5)
        contours, _ = cv2.findContours(closed, cv2.RETR_LIST, cv2.CHAIN_APPROX_SIMPLE)
        for contour in sorted(contours, key=cv2.contourArea, reverse=True)[:12]:
            area = float(cv2.contourArea(contour))
            if area < work_area * 0.025 or area > work_area * 0.94:
                continue
            bx, by, bw_c, bh_c = cv2.boundingRect(contour)
            borders_touched = int(bx <= 2) + int(by <= 2) + int(bx + bw_c >= ww - 2) + int(by + bh_c >= wh - 2)
            if borders_touched >= 3:
                continue
            quad = _fit_quad_from_contour(contour)
            if quad is None:
                continue
            ordered = _order_corners_cyclic(quad)
            top_w = float(np.linalg.norm(ordered[1] - ordered[0]))
            bot_w = float(np.linalg.norm(ordered[2] - ordered[3]))
            left_h = float(np.linalg.norm(ordered[3] - ordered[0]))
            right_h = float(np.linalg.norm(ordered[2] - ordered[1]))
            quad_w = (top_w + bot_w) * 0.5
            quad_h = (left_h + right_h) * 0.5
            if quad_w < 24 or quad_h < 24:
                continue
            # Reject heavily skewed trapezoids / hand contours with mismatched opposite sides
            if min(top_w, bot_w) / max(1.0, max(top_w, bot_w)) < 0.74:
                continue
            if min(left_h, right_h) / max(1.0, max(left_h, right_h)) < 0.74:
                continue
            # Reject non-rectangular corner angles outside ~58°..122°
            angles_ok = True
            for i in range(4):
                p_prev = ordered[(i - 1) % 4]
                p_curr = ordered[i]
                p_next = ordered[(i + 1) % 4]
                v1 = p_prev - p_curr
                v2 = p_next - p_curr
                denom = float(np.linalg.norm(v1) * np.linalg.norm(v2))
                if denom < 1e-3 or abs(float(np.dot(v1, v2)) / denom) > 0.53:
                    angles_ok = False
                    break
            if not angles_ok:
                continue
            is_landscape = quad_w > quad_h
            short_side, long_side = (quad_h, quad_w) if is_landscape else (quad_w, quad_h)
            ratio = short_side / max(1.0, long_side)
            if not (0.60 <= ratio <= 0.83):
                continue
            quad_area = float(cv2.contourArea(ordered))
            rectangularity = area / max(1.0, quad_area)
            if rectangularity < 0.74 or rectangularity > 1.12:
                continue
            ratio_fit = 1.0 - min(0.5, abs(ratio - target_ratio))
            area_bonus = min(1.0, quad_area / (work_area * 0.45))
            score = ratio_fit * 2.4 + rectangularity + area_bonus * 0.8
            if score > best_score:
                best_score = score
                best_candidate = (ordered / scale, is_landscape)

    if best_candidate is None:
        return None

    src_corners, is_landscape = best_candidate
    dst_w, dst_h = (WARP_HEIGHT, WARP_WIDTH) if is_landscape else (WARP_WIDTH, WARP_HEIGHT)
    dst_corners = np.array(
        [[0, 0], [dst_w - 1, 0], [dst_w - 1, dst_h - 1], [0, dst_h - 1]],
        dtype="float32",
    )
    matrix = cv2.getPerspectiveTransform(src_corners.astype("float32"), dst_corners)
    warped = cv2.warpPerspective(rgb, matrix, (dst_w, dst_h))
    result = Image.fromarray(warped)
    if is_landscape:
        result = result.rotate(90, expand=True)
    return src_corners, is_landscape, result


def warp_card_image(image: Image.Image) -> Image.Image | None:
    """Detect the card quadrilateral and perspective-warp it upright (`500x700`)."""
    detected = detect_card_quad(image)
    return detected[2] if detected is not None else None


def _centered_card_crop(image: Image.Image, frac: float) -> Image.Image | None:
    uw, uh = image.size
    target_h = uh * frac
    target_w = target_h * (63.0 / 88.0)
    if target_w > uw * frac:
        target_w = uw * frac
        target_h = target_w * (88.0 / 63.0)
    cx, cy = uw * 0.5, uh * 0.5
    crop_box = (
        max(0, int(cx - target_w * 0.5)),
        max(0, int(cy - target_h * 0.5)),
        min(uw, int(cx + target_w * 0.5)),
        min(uh, int(cy + target_h * 0.5)),
    )
    if crop_box[2] - crop_box[0] < 32 or crop_box[3] - crop_box[1] < 32:
        return None
    return image.crop(crop_box)


def extract_card_views_detailed(image_bytes: bytes) -> tuple[list[tuple[str, Image.Image]], bool, np.ndarray | None, Image.Image]:
    """Decode upload bytes and produce labeled candidate views + detection metadata."""
    with Image.open(io.BytesIO(image_bytes)) as opened:
        original = ImageOps.exif_transpose(opened).convert("RGB")

    detected = detect_card_quad(original)
    labeled_views: list[tuple[str, Image.Image]] = []
    quad_corners = None
    if detected is not None:
        quad_corners, _, warped_img = detected
        labeled_views.append(("warped_quad", warped_img))

    orig_ratio = float(original.width) / float(max(1, original.height))
    if orig_ratio > 1.15:
        # Landscape camera frame (e.g. 1920x1080): keep upright portrait centered 63:88 crops
        # WITHOUT rotating 90°, plus one 90°-rotated fallback in case the card lies sideways.
        for label, frac in (("center_portrait_92%", 0.92), ("center_portrait_80%", 0.80), ("center_portrait_66%", 0.66)):
            crop = _centered_card_crop(original, frac)
            if crop is not None:
                labeled_views.append((label, crop))
        rotated = original.rotate(90, expand=True)
        rot_crop = _centered_card_crop(rotated, 0.86)
        if rot_crop is not None:
            labeled_views.append(("rotated_90_center_86%", rot_crop))
    elif 0.62 <= orig_ratio <= 0.82:
        # Already guide-cropped / card-proportioned portrait capture: prioritize full frame + tight insets.
        labeled_views.append(("full_frame", original))
        for label, frac in (("inset_94%", 0.94), ("inset_86%", 0.86)):
            crop = _centered_card_crop(original, frac)
            if crop is not None:
                labeled_views.append((label, crop))
    else:
        # General portrait/square photo: full frame + centered 63:88 crops.
        labeled_views.append(("full_frame", original))
        for label, frac in (("center_crop_86%", 0.86), ("center_crop_72%", 0.72)):
            crop = _centered_card_crop(original, frac)
            if crop is not None:
                labeled_views.append((label, crop))

    return labeled_views, detected is not None, quad_corners, original


def extract_card_views(image_bytes: bytes) -> tuple[list[Image.Image], bool]:
    """Decode upload bytes and produce normalized views (warped if found + fallbacks)."""
    labeled, warped, _, _ = extract_card_views_detailed(image_bytes)
    return [view for _, view in labeled], warped


def _preload_image_cache_versions(db: Session) -> dict[str, dt.datetime | None]:
    """Load all override & downloaded-variant keys in ONE index-only query (zero BLOB reads)."""
    rows = (
        db.query(ImageCache.image_key, ImageCache.cached_at)
        .filter(
            ImageCache.image_key.startswith("uploaded-art:")
            | ImageCache.image_key.startswith("downloaded-variant-art:")
        )
        .all()
    )
    return {key: cached_at for key, cached_at in rows}


def _read_db_image_bytes(
    db: Session,
    store,
    key: str,
    cache_versions: dict[str, dt.datetime | None] | None = None,
) -> bytes | None:
    """Read an ImageCache-backed override/variant image without touching SQLite BLOBs when on disk."""
    if cache_versions is not None:
        if key not in cache_versions:
            return None
        cached_at = cache_versions[key]
        cached = store.read(key, version=cached_at)
        if cached is not None:
            return cached[0]
        row = db.query(ImageCache).filter(ImageCache.image_key == key).first()
        return bytes(row.data) if row is not None and row.data else None

    meta = db.query(ImageCache).options(defer(ImageCache.data)).filter(ImageCache.image_key == key).first()
    if meta is None:
        return None
    cached = store.read(key, version=meta.cached_at)
    if cached is not None:
        return cached[0]
    row = db.query(ImageCache).filter(ImageCache.image_key == key).first()
    return bytes(row.data) if row is not None and row.data else None


def _card_image_sources(
    db: Session,
    card: Card,
    store,
    cache_versions: dict[str, dt.datetime | None] | None = None,
    review_cache: dict[int, bool] | None = None,
) -> list[tuple[str, int | None, str, bytes]]:
    """Return locally available (source_key, variant_id, sha256, bytes) for one card."""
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

    base_override_key = card_image_overrides.image_key(card.id)
    base_override = _read_db_image_bytes(db, store, base_override_key, cache_versions)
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

    for variant in getattr(card, "checklist_variants", ()) or ():
        override_key = card_image_overrides.image_key(card.id, variant.id)
        override_bytes = _read_db_image_bytes(db, store, override_key, cache_versions)
        if override_bytes is not None:
            _add(f"override:variant:{variant.id}", variant.id, override_bytes)
            continue
        use_cat = (
            review_cache.get(variant.id, False)
            if review_cache is not None
            else bool(variant_artwork_store.record(db, variant.id).get("use_catalogue_image"))
        )
        if use_cat:
            continue
        downloaded_key = variant_artwork_store.image_key(card.id, variant.id)
        downloaded_bytes = _read_db_image_bytes(db, store, downloaded_key, cache_versions)
        if downloaded_bytes is not None:
            _add(f"downloaded:variant:{variant.id}", variant.id, downloaded_bytes)

    return sources


def _preload_variant_review_flags(db: Session) -> dict[int, bool]:
    from models import Setting
    rows = db.query(Setting.key, Setting.value).filter(Setting.key.startswith("variant_artwork:")).all()
    flags: dict[int, bool] = {}
    for key, val in rows:
        try:
            vid = int(key.split(":", 1)[1])
            flags[vid] = bool(json.loads(val or "{}").get("use_catalogue_image"))
        except (ValueError, TypeError):
            continue
    return flags


def _index_card(
    db: Session,
    connection: sqlite3.Connection,
    card: Card,
    store,
    *,
    force: bool = False,
    existing_map: dict[str, tuple[str, str, int | None]] | None = None,
    cache_versions: dict[str, dt.datetime | None] | None = None,
    review_cache: dict[int, bool] | None = None,
) -> tuple[bool, bool, bool]:
    """Synchronize hash rows for one card. Returns (changed, failed, has_local_image)."""
    sources = _card_image_sources(db, card, store, cache_versions, review_cache)
    existing = (
        existing_map
        if existing_map is not None
        else {
            source_key: (digest, lang, variant_id)
            for source_key, digest, lang, variant_id in connection.execute(
                "SELECT source_key, digest, lang, variant_id FROM card_hashes WHERE card_id = ?",
                (card.id,),
            ).fetchall()
        }
    )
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

    to_compute: list[tuple[str, int | None, str, bytes]] = []
    for source_key, variant_id, digest, raw in sources:
        prev = existing.get(source_key)
        if not force and prev == (digest, card_lang, variant_id):
            continue
        to_compute.append((source_key, variant_id, digest, raw))

    for source_key, variant_id, digest, raw in to_compute:
        try:
            blob = _hash_raw_bytes(raw)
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

    return changed, failed, bool(sources)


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
            meta = connection.execute("SELECT value FROM index_meta WHERE key = 'schema_version'").fetchone()
            if not meta or meta[0] != SCHEMA_VERSION:
                return 0, 0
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
        total_catalogue_cards = (
            int(
                db.query(func.count(Card.id))
                .filter(Card.is_custom.is_not(True), Card.lang.in_(languages))
                .scalar()
                or 0
            )
            if languages
            else 0
        )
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
                    "missing_images": 0,
                    "error": None,
                },
            )
        )
    current.pop("cancel", None)
    current["available"] = is_available()
    current["opencv_available"] = opencv_available()
    current["schema_version"] = int(SCHEMA_VERSION)
    current["indexed_cards"] = indexed_cards
    current["indexed_images"] = indexed_images
    current["total_catalogue_cards"] = total_catalogue_cards
    current["missing_local_images"] = max(0, total_catalogue_cards - indexed_cards)
    current["languages"] = languages
    return current


def _load_all_existing_map(connection: sqlite3.Connection) -> dict[str, dict[str, tuple[str, str, int | None]]]:
    mapping: dict[str, dict[str, tuple[str, str, int | None]]] = {}
    for card_id, source_key, digest, lang, variant_id in connection.execute(
        "SELECT card_id, source_key, digest, lang, variant_id FROM card_hashes"
    ).fetchall():
        mapping.setdefault(card_id, {})[source_key] = (digest, lang, variant_id)
    return mapping


def index_cards_now(db: Session, card_ids: list[str] | None = None, *, force: bool = False) -> dict:
    """Synchronously index the given cards (or all sync-language cards) on ``db``."""
    from services.card_visibility import get_configured_sync_languages

    engine = db.get_bind()
    key = _state_key(engine)
    languages = get_configured_sync_languages(db)
    store = card_image_files.for_database(db)
    cache_versions = _preload_image_cache_versions(db) if card_ids is None or len(card_ids) > 25 else None
    review_cache = _preload_variant_review_flags(db) if card_ids is None or len(card_ids) > 25 else None

    query = db.query(Card).options(selectinload(Card.checklist_variants)).filter(Card.is_custom.is_not(True))
    if card_ids is not None:
        ids = sorted({str(cid) for cid in card_ids if cid})
        cards = query.filter(Card.id.in_(ids)).all() if ids else []
    else:
        ids = None
        cards = query.filter(Card.lang.in_(languages)).all() if languages else []

    changed_count = 0
    failed_count = 0
    missing_count = 0
    checked = 0
    with closing(connect(engine, create=True)) as connection:
        existing_by_card = _load_all_existing_map(connection) if ids is None else None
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
            indexed_ids = set(existing_by_card.keys()) if existing_by_card is not None else set()
            stale_ids = sorted(indexed_ids - active_ids)
            if stale_ids and _remove_indexed_cards(connection, stale_ids):
                changed_count += len(stale_ids)
            active_cards = cards

        for card in active_cards:
            checked += 1
            did_change, did_fail, has_img = _index_card(
                db,
                connection,
                card,
                store,
                force=force,
                existing_map=existing_by_card.get(card.id, {}) if existing_by_card is not None else None,
                cache_versions=cache_versions,
                review_cache=review_cache,
            )
            if did_change:
                changed_count += 1
            if did_fail:
                failed_count += 1
            if not has_img:
                missing_count += 1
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
        "missing_images": missing_count,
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
            bulk = card_ids is None or len(card_ids) > 25
            cache_versions = _preload_image_cache_versions(db) if bulk else None
            review_cache = _preload_variant_review_flags(db) if bulk else None

            query = db.query(Card).options(selectinload(Card.checklist_variants)).filter(Card.is_custom.is_not(True))
            if card_ids is not None:
                ids = sorted({str(cid) for cid in card_ids if cid})
                cards = query.filter(Card.id.in_(ids)).all() if ids else []
            else:
                ids = None
                cards = query.filter(Card.lang.in_(languages)).all() if languages else []

            with closing(connect(engine, create=True)) as connection:
                existing_by_card = _load_all_existing_map(connection) if ids is None else None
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
                    indexed_ids = set(existing_by_card.keys()) if existing_by_card is not None else set()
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
                    state["missing_images"] = 0

                any_changed = False
                # Process in chunks using worker threads for image decode + DCT hashing while keeping SQLite single-writer.
                for batch_start in range(0, len(active_cards), _COMMIT_BATCH):
                    if cancel_event.is_set():
                        connection.commit()
                        if any_changed:
                            _bump_revision(key)
                        with _lock:
                            state["status"] = "cancelled"
                        return

                    chunk = active_cards[batch_start:batch_start + _COMMIT_BATCH]
                    pending_hashes: list[tuple[str, str, int | None, str, str, bytes]] = []
                    now = dt.datetime.now(dt.timezone.utc).isoformat()

                    for offset, card in enumerate(chunk, start=1):
                        sources = _card_image_sources(db, card, store, cache_versions, review_cache)
                        if not sources:
                            with _lock:
                                state["missing_images"] = state.get("missing_images", 0) + 1
                        existing = (
                            existing_by_card.get(card.id, {})
                            if existing_by_card is not None
                            else {
                                sk: (dg, lg, vid)
                                for sk, dg, lg, vid in connection.execute(
                                    "SELECT source_key, digest, lang, variant_id FROM card_hashes WHERE card_id = ?",
                                    (card.id,),
                                ).fetchall()
                            }
                        )
                        active_keys = {sk for sk, _, _, _ in sources}
                        card_lang = card.lang or "en"
                        stale_keys = set(existing) - active_keys
                        for sk in stale_keys:
                            connection.execute(
                                "DELETE FROM card_hashes WHERE card_id = ? AND source_key = ?",
                                (card.id, sk),
                            )
                            any_changed = True
                        for sk, vid, digest, raw in sources:
                            if not force and existing.get(sk) == (digest, card_lang, vid):
                                continue
                            pending_hashes.append((card.id, sk, vid, card_lang, digest, raw))

                    if pending_hashes:
                        def _worker(job: tuple[str, str, int | None, str, str, bytes]):
                            cid, sk, vid, clang, dg, raw = job
                            try:
                                return (cid, sk, vid, clang, dg, _hash_raw_bytes(raw), None)
                            except Exception as exc:
                                return (cid, sk, vid, clang, dg, None, exc)

                        results = list(_hash_pool.map(_worker, pending_hashes)) if len(pending_hashes) > 4 else [_worker(j) for j in pending_hashes]
                        changed_cards_in_chunk: set[str] = set()
                        failed_cards_in_chunk: set[str] = set()
                        for cid, sk, vid, clang, dg, blob, err in results:
                            if err is not None or blob is None:
                                logger.warning("Failed to hash card=%s source=%s: %s", cid, sk, err)
                                failed_cards_in_chunk.add(cid)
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
                                (cid, sk, vid, clang, dg, blob, now),
                            )
                            changed_cards_in_chunk.add(cid)
                            any_changed = True
                        with _lock:
                            state["changed"] += len(changed_cards_in_chunk)
                            state["failed"] += len(failed_cards_in_chunk)

                    connection.commit()
                    with _lock:
                        state["current"] = min(len(active_cards), batch_start + len(chunk))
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
            "missing_images": 0,
            "error": None,
            "cancel": threading.Event(),
        }
    _pool.submit(_run, engine, list(card_ids) if card_ids is not None else None, force=rebuild)
    return status(engine)


def status_without_lock(engine, key: str) -> dict:
    current = dict(_states.get(key, {"status": "idle", "current": 0, "total": 0, "changed": 0, "failed": 0, "missing_images": 0, "error": None}))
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
    empty = ([], [], np.empty((0, len(ORIENTATION_LABELS), NUM_HASH_WORDS), dtype=np.uint64))
    if not lang_tuple or not index_exists(engine):
        return empty

    with _lock:
        rev = _revisions.get(key, 0)
        cached = _matrix_cache.get((key, rev, lang_tuple))
        if cached is not None:
            return cached

    placeholders = ",".join("?" for _ in lang_tuple)
    with closing(connect(engine, create=False)) as connection:
        meta = connection.execute("SELECT value FROM index_meta WHERE key = 'schema_version'").fetchone()
        if not meta or meta[0] != SCHEMA_VERSION:
            return empty
        rows = connection.execute(
            f"SELECT card_id, variant_id, hashes FROM card_hashes WHERE lang IN ({placeholders})",
            lang_tuple,
        ).fetchall()

    card_ids: list[str] = []
    variant_ids: list[int | None] = []
    blobs: list[bytes] = []
    for card_id, variant_id, blob in rows:
        if blob and len(blob) == BLOB_BYTES:
            card_ids.append(card_id)
            variant_ids.append(variant_id)
            blobs.append(blob)

    if not blobs:
        result = empty
    else:
        matrix = (
            np.frombuffer(b"".join(blobs), dtype="<u8")
            .reshape(len(blobs), len(ORIENTATION_LABELS), NUM_HASH_WORDS)
            .astype(np.uint64, copy=False)
        )
        result = (card_ids, variant_ids, matrix)

    with _lock:
        current_rev = _revisions.get(key, 0)
        if current_rev == rev:
            _matrix_cache[(key, rev, lang_tuple)] = result
    return result


def _vectorized_min_distances(matrix: np.ndarray, query_hashes: np.ndarray) -> np.ndarray:
    """Compute minimum combined Hamming distance (0..512) per row across 4 orientations."""
    xor = np.bitwise_xor(matrix, query_hashes.reshape(1, 1, NUM_HASH_WORDS))
    byte_view = xor.view(np.uint8).reshape(matrix.shape[0], len(ORIENTATION_LABELS), NUM_HASH_WORDS * 8)
    distances = _POPCOUNT_LUT[byte_view].sum(axis=2)  # (N, 4)
    return distances.min(axis=1)  # (N,)


def _score_from_distance(dist_val: int, max_bits: int = MAX_HAMMING_BITS) -> int:
    return max(0, min(100, int(round(100.0 * (1.0 - float(dist_val) / float(max_bits))))))


def _component_breakdown(target_words: np.ndarray, query_words: np.ndarray) -> dict:
    """Compute per-feature % scores between two uint64[8] hash vectors."""
    xor = np.bitwise_xor(target_words.astype(np.uint64), query_words.astype(np.uint64))
    per_word_bits = [int(_POPCOUNT_LUT[np.frombuffer(np.uint64(w).tobytes(), dtype=np.uint8)].sum()) for w in xor]
    full_dist = per_word_bits[0] + per_word_bits[1]       # 128 bits
    art_dist = per_word_bits[2] + per_word_bits[3] + per_word_bits[4]  # 192 bits
    mid_dist = per_word_bits[5]                            # 64 bits
    color_dist = per_word_bits[6] + per_word_bits[7]       # 128 bits
    total_dist = sum(per_word_bits)
    art_pct = _score_from_distance(art_dist, 192)
    full_pct = _score_from_distance(full_dist, 128)
    mid_pct = _score_from_distance(mid_dist, 64)
    color_pct = _score_from_distance(color_dist, 128)
    return {
        "overall_score": _score_from_distance(total_dist, 512),
        "artwork_structure": art_pct,
        "full_structure": full_pct,
        "center_subject": mid_pct,
        "color_layout": color_pct,
        "component_scores": {
            "artwork": art_pct,
            "full_structure": full_pct,
            "center_subject": mid_pct,
            "color_layout": color_pct,
        },
        "total_distance": total_dist,
        "max_bits": 512,
    }


def _pil_to_data_url(img: Image.Image, max_dim: int = 420) -> str:
    w, h = img.size
    scale = min(1.0, float(max_dim) / float(max(1, w, h)))
    resized = img.resize((max(1, int(w * scale)), max(1, int(h * scale))), Image.Resampling.BILINEAR) if scale < 1.0 else img
    buf = io.BytesIO()
    resized.convert("RGB").save(buf, format="JPEG", quality=82)
    return "data:image/jpeg;base64," + base64.b64encode(buf.getvalue()).decode("ascii")


def _draw_lab_previews(original: Image.Image, quad_corners: np.ndarray | None, primary_view: Image.Image) -> dict:
    overlay = original.copy().convert("RGB")
    draw_ov = ImageDraw.Draw(overlay)
    if quad_corners is not None:
        pts = [(float(x), float(y)) for x, y in quad_corners]
        line_w = max(3, int(max(overlay.size) / 180))
        for i in range(4):
            draw_ov.line([pts[i], pts[(i + 1) % 4]], fill=(34, 197, 94), width=line_w)
        r = max(5, line_w * 2)
        colors = ((239, 68, 68), (59, 130, 246), (34, 197, 94), (245, 158, 11))
        for (px, py), col in zip(pts, colors):
            draw_ov.ellipse([px - r, py - r, px + r, py + r], fill=col, outline=(255, 255, 255), width=2)

    card_vis = primary_view.copy().convert("RGB")
    cw, ch = card_vis.size
    art_crop = card_vis.crop((int(cw * 0.08), int(ch * 0.10), int(cw * 0.92), int(ch * 0.54)))
    draw_cv = ImageDraw.Draw(card_vis)
    lw = max(2, int(max(cw, ch) / 180))
    # Cyan = Illustration window; Amber = Center subject window
    draw_cv.rectangle([int(cw * 0.08), int(ch * 0.10), int(cw * 0.92), int(ch * 0.54)], outline=(6, 182, 212), width=lw)
    draw_cv.rectangle([int(cw * 0.12), int(ch * 0.14), int(cw * 0.88), int(ch * 0.76)], outline=(245, 158, 11), width=lw)

    return {
        "overlay_preview": _pil_to_data_url(overlay, 420),
        "warped_preview": _pil_to_data_url(card_vis, 360),
        "artwork_preview": _pil_to_data_url(art_crop, 320),
    }


def _resolve_set_card_ids(
    db: Session,
    set_id: str,
    active_languages: list[str],
) -> tuple[set[str], str | None]:
    """Resolve catalogue Card.id values belonging to a user-selected Set filter hint."""
    from models import Set as SetModel
    from services.tcgdex_languages import strip_lang_suffix

    clean = str(set_id or "").strip()
    if not clean:
        return set(), None

    exact_set = db.query(SetModel).filter(SetModel.id == clean).first()
    if exact_set is not None:
        query = db.query(Card.id).filter(
            Card.is_custom.is_not(True),
            Card.set_id == (exact_set.tcg_set_id or strip_lang_suffix(exact_set.id)),
            Card.lang == exact_set.lang,
        )
        return {row[0] for row in query.all()}, exact_set.name

    base_id = strip_lang_suffix(clean)
    matched_sets = (
        db.query(SetModel)
        .filter(SetModel.tcg_set_id.in_({clean, base_id}))
        .all()
    )
    resolved_name = matched_sets[0].name if matched_sets else None
    query = db.query(Card.id).filter(
        Card.is_custom.is_not(True),
        Card.set_id.in_({clean, base_id}),
    )
    if active_languages:
        query = query.filter(Card.lang.in_(active_languages))
    return {row[0] for row in query.all()}, resolved_name


def recognize(
    db: Session,
    user_id: int,
    data: bytes,
    language: str = "auto",
    minimum: int = DEFAULT_MINIMUM_MATCH,
    limit: int = MAX_MATCHES,
    set_id: str | None = None,
) -> dict:
    """Match one card photo against the derived v2 512-bit image-hash index."""
    from services.card_visibility import get_configured_sync_languages
    from services.scanner_cards import enrich_scan_matches
    from services.tcgdex_languages import normalize_tcgdex_language

    if not is_available():
        raise RuntimeError("ImageHash is not installed in the running environment.")

    minimum_pct = clamp_minimum_match(minimum)
    sync_languages = get_configured_sync_languages(db)
    requested_lang = normalize_tcgdex_language(language) if language and language != "auto" else "auto"
    active_languages = [requested_lang] if requested_lang != "auto" and requested_lang in sync_languages else sync_languages

    clean_set_id = str(set_id or "").strip() or None
    resolved_set_name: str | None = None

    engine = db.get_bind()
    card_ids, variant_ids, matrix = _load_hash_matrix(engine, active_languages)
    if clean_set_id and card_ids:
        allowed_ids, resolved_set_name = _resolve_set_card_ids(db, clean_set_id, active_languages)
        if not allowed_ids:
            card_ids, variant_ids, matrix = (
                [],
                [],
                np.empty((0, len(ORIENTATION_LABELS), NUM_HASH_WORDS), dtype=np.uint64),
            )
        else:
            keep_indices = [idx for idx, cid in enumerate(card_ids) if cid in allowed_ids]
            if not keep_indices:
                card_ids, variant_ids, matrix = (
                    [],
                    [],
                    np.empty((0, len(ORIENTATION_LABELS), NUM_HASH_WORDS), dtype=np.uint64),
                )
            else:
                card_ids = [card_ids[idx] for idx in keep_indices]
                variant_ids = [variant_ids[idx] for idx in keep_indices]
                matrix = matrix[keep_indices]
    elif clean_set_id:
        _, resolved_set_name = _resolve_set_card_ids(db, clean_set_id, active_languages)

    if not card_ids:
        return {
            "recognized": {
                "engine": "image_hash",
                "minimum_match": minimum_pct,
                "indexed_cards": 0,
                **({"set_id": clean_set_id, "set_name": resolved_set_name} if clean_set_id else {}),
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
    best_by_card: dict[str, tuple[int, int, int | None]] = {}
    for idx, dist_val in enumerate(best_distances.tolist()):
        score = _score_from_distance(dist_val, MAX_HAMMING_BITS)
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
                **({"set_id": clean_set_id, "set_name": resolved_set_name} if clean_set_id else {}),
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

    top_confident = len(enriched) == 1 and enriched[0].get("match_score", 0) >= max(minimum_pct, 88)
    return {
        "recognized": {
            "engine": "image_hash",
            "minimum_match": minimum_pct,
            "warped": warped,
            "indexed_cards": len(set(card_ids)),
            "name": enriched[0].get("name") if enriched else None,
            "number": enriched[0].get("number") if enriched else None,
            **({"set_id": clean_set_id, "set_name": resolved_set_name} if clean_set_id else {}),
        },
        "matches": enriched,
        "_identity_confident": top_confident,
        "_identity_decision": "image_hash_single" if top_confident else "image_hash_candidates",
    }


def analyze_lab(
    db: Session,
    data: bytes,
    *,
    expected_card_id: str | None = None,
    language: str = "auto",
    minimum: int = DEFAULT_MINIMUM_MATCH,
    limit: int = 12,
    save_last: bool = True,
) -> dict:
    """Run full diagnostic recognition for the Image Hash Lab UI & JSON export."""
    from services.card_visibility import get_configured_sync_languages
    from services.scanner_cards import enrich_scan_matches
    from services.tcgdex_languages import normalize_tcgdex_language

    if not is_available():
        raise RuntimeError("ImageHash is not installed in the running environment.")

    started = time.perf_counter()
    minimum_pct = clamp_minimum_match(minimum)
    sync_languages = get_configured_sync_languages(db)
    requested_lang = normalize_tcgdex_language(language) if language and language != "auto" else "auto"
    active_languages = [requested_lang] if requested_lang != "auto" and requested_lang in sync_languages else sync_languages

    engine = db.get_bind()
    total_catalogue_cards = (
        int(
            db.query(func.count(Card.id))
            .filter(Card.is_custom.is_not(True), Card.lang.in_(active_languages))
            .scalar()
            or 0
        )
        if active_languages
        else 0
    )

    labeled_views, warped, quad_corners, original = extract_card_views_detailed(data)
    primary_label, primary_view = labeled_views[0]
    views_by_label = dict(labeled_views)

    card_ids, variant_ids, matrix = _load_hash_matrix(engine, active_languages)
    query_by_view = [
        (v_label, compute_hashes(v_img).astype(np.uint64, copy=False))
        for v_label, v_img in labeled_views
    ]

    best_dist_per_row: np.ndarray | None = None
    best_orient_per_row: np.ndarray | None = None
    best_view_idx_per_row: np.ndarray | None = None

    if len(card_ids):
        for v_idx, (_, q_words) in enumerate(query_by_view):
            xor = np.bitwise_xor(matrix, q_words.reshape(1, 1, NUM_HASH_WORDS))
            byte_view = xor.view(np.uint8).reshape(matrix.shape[0], len(ORIENTATION_LABELS), NUM_HASH_WORDS * 8)
            dists_4 = _POPCOUNT_LUT[byte_view].sum(axis=2)  # (N, 4)
            o_idx = dists_4.argmin(axis=1)
            min_d = dists_4[np.arange(matrix.shape[0]), o_idx]
            if best_dist_per_row is None:
                best_dist_per_row = min_d
                best_orient_per_row = o_idx
                best_view_idx_per_row = np.full(matrix.shape[0], v_idx, dtype=np.int32)
            else:
                improved = min_d < best_dist_per_row
                best_dist_per_row = np.where(improved, min_d, best_dist_per_row)
                best_orient_per_row = np.where(improved, o_idx, best_orient_per_row)
                best_view_idx_per_row = np.where(improved, v_idx, best_view_idx_per_row)

    # Collapse per distinct card_id across all indexed rows (always rank ALL cards so we can see true rank even < threshold)
    best_row_for_card: dict[str, tuple[int, int]] = {}  # card_id -> (dist, row_idx)
    if best_dist_per_row is not None:
        for row_idx, dist_val in enumerate(best_dist_per_row.tolist()):
            cid = card_ids[row_idx]
            prev = best_row_for_card.get(cid)
            if prev is None or dist_val < prev[0]:
                best_row_for_card[cid] = (int(dist_val), row_idx)

    all_sorted = sorted(best_row_for_card.items(), key=lambda item: (item[1][0], item[0]))
    top_slice = all_sorted[: max(1, min(30, int(limit)))]

    def _build_entry_details(cid: str, row_idx: int, rank_1based: int) -> dict:
        o_idx = int(best_orient_per_row[row_idx])
        v_idx = int(best_view_idx_per_row[row_idx])
        v_label, q_words = query_by_view[v_idx]
        target_words = matrix[row_idx, o_idx]
        comp = _component_breakdown(target_words, q_words)
        return {
            "card_id": cid,
            "rank": rank_1based,
            "matched_variant_id": variant_ids[row_idx],
            "best_orientation": ORIENTATION_LABELS[o_idx],
            "winning_view": v_label,
            "passes_threshold": comp["overall_score"] >= minimum_pct,
            **comp,
        }

    top_details = [_build_entry_details(cid, r_idx, rank) for rank, (cid, (_, r_idx)) in enumerate(top_slice, start=1)]

    # Diagnose expected card if provided
    expected_diagnosis = None
    cleaned_expected = (expected_card_id or "").strip() or None
    if cleaned_expected:
        exp_card = db.query(Card).options(selectinload(Card.checklist_variants)).filter(Card.id == cleaned_expected).first()
        if exp_card is None:
            expected_diagnosis = {
                "card_id": cleaned_expected,
                "found_in_db": False,
                "reason": "Card ID was not found in the local database.",
            }
        else:
            store = card_image_files.for_database(db)
            local_sources = _card_image_sources(db, exp_card, store)
            in_lang = (exp_card.lang or "en") in active_languages
            in_index = cleaned_expected in best_row_for_card
            rank_pos = None
            entry_diag = None
            if in_index:
                rank_pos = next((idx for idx, (cid, _) in enumerate(all_sorted, start=1) if cid == cleaned_expected), None)
                _, r_idx = best_row_for_card[cleaned_expected]
                entry_diag = _build_entry_details(cleaned_expected, r_idx, rank_pos or 1)
            reason = None
            if not in_lang:
                reason = f"Card language '{exp_card.lang}' is not in active scan languages ({', '.join(active_languages)})."
            elif not local_sources:
                reason = "Card has no downloaded image file on disk yet (data/card-images/), so it could not be indexed."
            elif not in_index:
                reason = "Card image exists on disk, but the hash index has not been built/updated yet. Click 'Build / update hash index'."
            exp_enriched_list = enrich_scan_matches(
                db,
                [
                    {
                        "id": exp_card.id,
                        "tcg_card_id": exp_card.tcg_card_id or exp_card.id,
                        "name": exp_card.name,
                        "number": exp_card.number,
                        "lang": exp_card.lang,
                        "_lang": exp_card.lang,
                        "image": f"/api/images/card/{quote(exp_card.id, safe='')}/small",
                        "image_hd": f"/api/images/card/{quote(exp_card.id, safe='')}/large",
                    }
                ],
            )
            card_image_overrides.annotate_image_overrides(db, exp_enriched_list)
            exp_meta = exp_enriched_list[0] if exp_enriched_list else {}
            exp_img = exp_meta.get("image_override_url") or exp_meta.get("image") or f"/api/images/card/{quote(exp_card.id, safe='')}/small"
            expected_diagnosis = {
                "card_id": exp_card.id,
                "name": exp_card.name,
                "number": exp_card.number,
                "set_id": exp_card.set_id,
                "set_name": exp_meta.get("set_name") or exp_card.set_id,
                "lang": exp_card.lang or "en",
                "image": exp_img,
                "found_in_db": True,
                "in_active_languages": in_lang,
                "has_local_image": bool(local_sources),
                "local_source_keys": [sk for sk, _, _, _ in local_sources],
                "is_indexed": in_index,
                "total_ranked_cards": len(all_sorted),
                "reason": reason,
                **(entry_diag or {}),
            }

    # Enrich top candidates with full card metadata (set name, image override, etc.)
    lookup_ids = [item["card_id"] for item in top_details]
    cards_by_id = (
        {
            card.id: card
            for card in db.query(Card).filter(Card.id.in_(lookup_ids), Card.is_custom.is_not(True)).all()
        }
        if lookup_ids
        else {}
    )
    raw_candidates = []
    detail_by_cid = {item["card_id"]: item for item in top_details}
    for item in top_details:
        card = cards_by_id.get(item["card_id"])
        if card is None:
            continue
        raw_candidates.append(
            {
                "id": card.id,
                "tcg_card_id": card.tcg_card_id or card.id,
                "name": card.name,
                "number": card.number,
                "lang": card.lang,
                "_lang": card.lang,
                "image": f"/api/images/card/{quote(card.id, safe='')}/small",
                "image_hd": f"/api/images/card/{quote(card.id, safe='')}/large",
                "match_score": item["overall_score"],
                "match_kind": "image_hash",
                "hash_distance": item["total_distance"],
                "matched_variant_id": item["matched_variant_id"],
            }
        )
    enriched_candidates = enrich_scan_matches(db, raw_candidates) if raw_candidates else []
    if enriched_candidates:
        card_image_overrides.annotate_image_overrides(db, enriched_candidates)
    candidates_out = []
    for item in enriched_candidates:
        if item.get("image_override_url"):
            item["image"] = item["image_override_url"]
            item["image_hd"] = item["image_override_url"]
        diag = detail_by_cid.get(item["id"], {})
        candidates_out.append({**item, **diag})

    winning_top_view = top_details[0]["winning_view"] if top_details else primary_label
    previews = _draw_lab_previews(original, quad_corners, views_by_label.get(winning_top_view, primary_view))
    elapsed_ms = round((time.perf_counter() - started) * 1000.0, 1)

    report = {
        "created_at": dt.datetime.now(dt.timezone.utc).isoformat(),
        "schema_version": int(SCHEMA_VERSION),
        "elapsed_ms": elapsed_ms,
        "input_dimensions": {"width": original.width, "height": original.height},
        "detection": {
            "warped": warped,
            "primary_view": primary_label,
            "winning_view": winning_top_view,
            "evaluated_views": [lbl for lbl, _ in labeled_views],
            "quad_corners": [[round(float(x), 1), round(float(y), 1)] for x, y in quad_corners] if quad_corners is not None else None,
        },
        "index": {
            "indexed_cards": len(all_sorted),
            "indexed_images": len(card_ids),
            "total_catalogue_cards": total_catalogue_cards,
            "missing_local_images": max(0, total_catalogue_cards - len(all_sorted)),
            "active_languages": active_languages,
            "minimum_match": minimum_pct,
        },
        "expected_card": expected_diagnosis,
        "candidates": candidates_out,
        "previews": previews,
    }

    if save_last:
        try:
            out_path = last_lab_report_path(engine, create=True)
            out_path.write_text(json.dumps(report, indent=2), encoding="utf-8")
        except OSError as exc:
            logger.warning("Could not persist last-lab-run.json: %s", exc)

    return report


def get_last_lab_report(engine) -> dict | None:
    path = last_lab_report_path(engine, create=False)
    if not path.exists():
        return None
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
