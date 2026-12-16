"""Binder Planner persistence, grid validation, resizing, and artwork library.

Stores planner definitions, custom sizes, and artwork metadata in existing
``Setting`` rows and uploaded artwork bytes in ``ImageCache`` so existing
SQLite databases and backups stay compatible without a schema migration.
"""

from __future__ import annotations

import datetime as dt
import io
import json
import re
import uuid

from fastapi import HTTPException
from PIL import Image, ImageOps
from sqlalchemy.orm import Session, joinedload, selectinload
from sqlalchemy.orm import Session, joinedload, selectinload

from models import Binder, Card, CardVariant, ChecklistEntry, ImageCache, Set, Setting, User
from models import Binder, Card, CardVariant, ChecklistEntry, ImageCache, Set, Setting, User

PLANNER_PREFIX = "binder_planner:item:"
ARTWORK_PREFIX = "binder_planner:artwork:"
ARTWORK_IMAGE_PREFIX = "binder-planner-artwork:"
CUSTOM_SIZES_KEY = "binder_planner_custom_sizes"

MAX_ARTWORK_BYTES = 15 * 1024 * 1024
HEX_COLOR_RE = re.compile(r"^#[0-9a-fA-F]{6}$")

BUILTIN_SIZES = (
    {"id": "2x2", "name": "2×2 (160 cards)", "cols": 2, "rows": 2, "pages": 40, "capacity": 160, "builtin": True},
    {"id": "3x3", "name": "3×3 (360 cards)", "cols": 3, "rows": 3, "pages": 40, "capacity": 360, "builtin": True},
    {"id": "4x3", "name": "4×3 (480 cards)", "cols": 4, "rows": 3, "pages": 40, "capacity": 480, "builtin": True},
    {"id": "4x3_xl", "name": "4×3 XL (624 cards)", "cols": 4, "rows": 3, "pages": 52, "capacity": 624, "builtin": True},
    {"id": "4x4", "name": "4×4 (1024 cards)", "cols": 4, "rows": 4, "pages": 64, "capacity": 1024, "builtin": True},
)

DEFAULT_SIZE_ID = "3x3"
DEFAULT_OUTER_COLOR = "#1e293b"
DEFAULT_INSIDE_COLOR = "#0f172a"

ALLOWED_SOURCE_KINDS = {"collection", "binder", "pokedex"}
POKEDEX_GENERATION_IDS = {f"gen:{i}" for i in range(1, 10)}


def _now_iso() -> str:
    return dt.datetime.now(dt.timezone.utc).isoformat()


def _validate_color(value: str | None, fallback: str) -> str:
    if not value:
        return fallback
    cleaned = str(value).strip()
    if not HEX_COLOR_RE.fullmatch(cleaned):
        raise HTTPException(422, f"Invalid color hex value: {cleaned}")
    return cleaned.lower()


def _normalize_source(source: dict) -> dict:
    kind = str(source.get("kind") or "").strip().lower()
    raw_id = str(source.get("id") or "").strip()
    if kind not in ALLOWED_SOURCE_KINDS or not raw_id:
        raise HTTPException(422, "Invalid linked source.")
    if kind == "pokedex" and raw_id != "national" and raw_id not in POKEDEX_GENERATION_IDS:
        raise HTTPException(422, "Invalid Pokedex scope. Use 'national' or 'gen:1'..'gen:9'.")
    return {"kind": kind, "id": raw_id}


def source_key(source: dict) -> str:
    return f"{source['kind']}:{source['id']}"


def list_sizes(db: Session) -> list[dict]:
    sizes = [dict(item) for item in BUILTIN_SIZES]
    row = db.get(Setting, CUSTOM_SIZES_KEY)
    if row and row.value:
        try:
            custom = json.loads(row.value)
            if isinstance(custom, list):
                for item in custom:
                    if isinstance(item, dict) and item.get("id"):
                        cols = int(item["cols"])
                        rows = int(item["rows"])
                        pages = int(item["pages"])
                        sizes.append({
                            "id": str(item["id"]),
                            "name": str(item.get("name") or f"{cols}×{rows} ({cols * rows * pages} cards)"),
                            "cols": cols,
                            "rows": rows,
                            "pages": pages,
                            "capacity": cols * rows * pages,
                            "builtin": False,
                        })
        except (ValueError, TypeError, KeyError):
            pass
    return sizes


def get_size(db: Session, size_id: str) -> dict:
    for item in list_sizes(db):
        if item["id"] == size_id:
            return item
    raise HTTPException(404, f"Unknown binder size: {size_id}")


def create_custom_size(db: Session, name: str, cols: int, rows: int, pages: int) -> dict:
    cleaned_name = str(name or "").strip()
    if not cleaned_name:
        raise HTTPException(422, "Size name is required.")
    if not (1 <= cols <= 8 and 1 <= rows <= 8):
        raise HTTPException(422, "Columns and rows must be between 1 and 8.")
    if not (2 <= pages <= 200) or pages % 2 != 0:
        raise HTTPException(422, "Pages must be an even number between 2 and 200.")

    existing_custom = [item for item in list_sizes(db) if not item["builtin"]]
    size_id = f"custom_{uuid.uuid4().hex[:10]}"
    capacity = cols * rows * pages
    entry = {
        "id": size_id,
        "name": cleaned_name,
        "cols": cols,
        "rows": rows,
        "pages": pages,
        "capacity": capacity,
        "builtin": False,
    }
    existing_custom.append(entry)
    row = db.get(Setting, CUSTOM_SIZES_KEY)
    payload = json.dumps(existing_custom)
    if row is None:
        db.add(Setting(key=CUSTOM_SIZES_KEY, value=payload))
    else:
        row.value = payload
    db.commit()
    return entry


def delete_custom_size(db: Session, size_id: str) -> None:
    if any(item["id"] == size_id for item in BUILTIN_SIZES):
        raise HTTPException(400, "Built-in binder sizes cannot be deleted.")
    existing_custom = [item for item in list_sizes(db) if not item["builtin"]]
    remaining = [item for item in existing_custom if item["id"] != size_id]
    if len(remaining) == len(existing_custom):
        raise HTTPException(404, "Custom binder size not found.")
    row = db.get(Setting, CUSTOM_SIZES_KEY)
    if row is not None:
        row.value = json.dumps(remaining)
    db.commit()


def list_planners(db: Session) -> list[dict]:
    rows = db.query(Setting).filter(Setting.key.startswith(PLANNER_PREFIX)).all()
    planners = []
    for row in rows:
        try:
            data = json.loads(row.value)
            if isinstance(data, dict) and data.get("id"):
                planners.append(data)
        except (ValueError, TypeError):
            continue
    planners.sort(key=lambda item: (item.get("created_at") or "", item.get("id") or ""))
    return planners


def get_planner(db: Session, planner_id: str) -> dict | None:
    row = db.get(Setting, PLANNER_PREFIX + planner_id)
    if row is None:
        return None
    try:
        data = json.loads(row.value)
        return data if isinstance(data, dict) else None
    except (ValueError, TypeError):
        return None


def _save_planner(db: Session, planner: dict, *, commit: bool = True) -> dict:
    planner["updated_at"] = _now_iso()
    key = PLANNER_PREFIX + planner["id"]
    row = db.get(Setting, key)
    encoded = json.dumps(planner)
    if row is None:
        db.add(Setting(key=key, value=encoded))
    else:
        row.value = encoded
    if commit:
        db.commit()
    else:
        db.flush()
    return planner


def find_planner_for_source(db: Session, kind: str, source_id: str) -> dict | None:
    target = source_key(_normalize_source({"kind": kind, "id": source_id}))
    for planner in list_planners(db):
        if any(source_key(src) == target for src in planner.get("linked_sources", [])):
            return planner
    return None


def _assert_sources_available(db: Session, sources: list[dict], *, exclude_planner_id: str | None = None) -> None:
    wanted = {source_key(src): src for src in sources}
    for planner in list_planners(db):
        if exclude_planner_id and planner["id"] == exclude_planner_id:
            continue
        for linked in planner.get("linked_sources", []):
            key = source_key(linked)
            if key in wanted:
                raise HTTPException(
                    409,
                    f"Source '{key}' is already linked to binder planner '{planner.get('name') or planner['id']}'.",
                )


def source_is_public(db: Session, kind: str, source_id: str) -> bool:
    if kind == "pokedex":
        from services import pokedex_visibility
        return pokedex_visibility.is_public(db)
    if kind == "binder":
        try:
            list_id = int(source_id)
        except ValueError:
            return False
        item = db.get(Binder, list_id)
        return bool(item and item.binder_type == "binder" and item.is_public)
    if kind == "collection":
        from services.card_visibility import get_configured_display_languages
        set_row = db.query(Set).filter(Set.id == source_id).first()
        if set_row is None:
            set_row = db.query(Set).filter(Set.tcg_set_id == source_id).first()
        set_row = db.query(Set).filter(Set.id == source_id).first()
        if set_row is None:
            set_row = db.query(Set).filter(Set.tcg_set_id == source_id).first()
        if set_row is None:
            return False
        hidden_row = db.get(Setting, "hidden_set_ids")
        try:
            hidden = set(json.loads(hidden_row.value)) if hidden_row and hidden_row.value else set()
        except (ValueError, TypeError):
            hidden = set()
        if set_row.id in hidden or set_row.tcg_set_id in hidden:
            return False
        languages = set(get_configured_display_languages(db))
        return not set_row.lang or set_row.lang in languages
    return False


def placement_cells(placement: dict, cols: int, rows: int, pages: int) -> list[tuple[int, int, int]] | None:
    """Return occupied (page, row, col) cells, or None if out of bounds."""
    try:
        page = int(placement["page"])
        row = int(placement["row"])
        col = int(placement["col"])
        span_cols = int(placement.get("span_cols", 1))
        span_rows = int(placement.get("span_rows", 1))
        span_spread = bool(placement.get("span_spread", False))
    except (KeyError, TypeError, ValueError):
        return None

    if page < 1 or page > pages or row < 0 or col < 0 or span_cols < 1 or span_rows < 1:
        return None
    if row + span_rows > rows:
        return None

    if span_spread:
        # Double-page spreads are (2,3), (4,5), ..., (pages-2, pages-1).
        if page < 2 or page >= pages or page % 2 != 0:
            return None
        if col + span_cols > cols * 2:
            return None
        cells = []
        for dr in range(span_rows):
            for dc in range(span_cols):
                abs_col = col + dc
                if abs_col < cols:
                    cells.append((page, row + dr, abs_col))
                else:
                    cells.append((page + 1, row + dr, abs_col - cols))
        return cells

    if col + span_cols > cols:
        return None
    return [(page, row + dr, col + dc) for dr in range(span_rows) for dc in range(span_cols)]


def validate_placements(placements: list[dict], cols: int, rows: int, pages: int) -> list[dict]:
    occupied: set[tuple[int, int, int]] = set()
    cleaned: list[dict] = []
    for raw in placements:
        if not isinstance(raw, dict):
            raise HTTPException(422, "Invalid placement item.")
        kind = raw.get("type")
        if kind not in {"card", "artwork"}:
            raise HTTPException(422, "Placement type must be 'card' or 'artwork'.")
        cells = placement_cells(raw, cols, rows, pages)
        if cells is None:
            raise HTTPException(422, "Placement falls outside binder page bounds.")
        if any(cell in occupied for cell in cells):
            raise HTTPException(409, "Placement overlaps an already occupied binder slot.")
        occupied.update(cells)

        item = {
            "id": str(raw.get("id") or f"pl_{uuid.uuid4().hex[:10]}"),
            "type": kind,
            "page": int(raw["page"]),
            "row": int(raw["row"]),
            "col": int(raw["col"]),
            "span_cols": int(raw.get("span_cols", 1)),
            "span_rows": int(raw.get("span_rows", 1)),
            "span_spread": bool(raw.get("span_spread", False)),
        }
        if kind == "card":
            if item["span_cols"] != 1 or item["span_rows"] != 1 or item["span_spread"]:
                raise HTTPException(422, "Card placements must occupy a single 1×1 slot.")
            card_ref = raw.get("card_ref")
            if not isinstance(card_ref, dict) or not card_ref.get("item_key"):
                raise HTTPException(422, "Card placement requires card_ref.item_key.")
            item["card_ref"] = {
                "source_kind": str(card_ref.get("source_kind") or ""),
                "source_id": str(card_ref.get("source_id") or ""),
                "item_key": str(card_ref["item_key"]),
                "card_id": card_ref.get("card_id"),
                "variant_key": card_ref.get("variant_key"),
                "variant_name": card_ref.get("variant_name"),
                "pokedex_entry_id": card_ref.get("pokedex_entry_id"),
                "is_placeholder": bool(card_ref.get("is_placeholder", False)),
                "name": str(card_ref.get("name") or ""),
                "number": card_ref.get("number"),
                "image": card_ref.get("image"),
            }
        else:
            artwork_id = str(raw.get("artwork_id") or "").strip()
            if not artwork_id:
                raise HTTPException(422, "Artwork placement requires artwork_id.")
            zoom = float(raw.get("zoom", 1.0))
            offset_x = float(raw.get("offset_x", 0.0))
            offset_y = float(raw.get("offset_y", 0.0))
            aspect_ratio = raw.get("aspect_ratio")
            aspect_ratio = raw.get("aspect_ratio")
            item["artwork_id"] = artwork_id
            item["zoom"] = max(0.2, min(5.0, round(zoom, 3)))
            item["zoom"] = max(0.2, min(5.0, round(zoom, 3)))
            item["offset_x"] = max(-100.0, min(100.0, round(offset_x, 2)))
            item["offset_y"] = max(-100.0, min(100.0, round(offset_y, 2)))
            if aspect_ratio is not None:
                try:
                    ar = float(aspect_ratio)
                    if 0.05 <= ar <= 20.0:
                        item["aspect_ratio"] = round(ar, 5)
                except (TypeError, ValueError):
                    pass
            if aspect_ratio is not None:
                try:
                    ar = float(aspect_ratio)
                    if 0.05 <= ar <= 20.0:
                        item["aspect_ratio"] = round(ar, 5)
                except (TypeError, ValueError):
                    pass
        cleaned.append(item)
    return cleaned


def preview_resize(planner: dict, new_cols: int, new_rows: int, new_pages: int) -> dict:
    kept: list[dict] = []
    overflow_cards = 0
    overflow_artworks = 0
    for item in planner.get("placements", []):
        if placement_cells(item, new_cols, new_rows, new_pages) is not None:
            kept.append(item)
        else:
            if item.get("type") == "card":
                overflow_cards += 1
            else:
                overflow_artworks += 1
    return {
        "kept": kept,
        "overflow_count": overflow_cards + overflow_artworks,
        "overflow_cards": overflow_cards,
        "overflow_artworks": overflow_artworks,
    }


def get_pokedex_binder_mode(db: Session) -> str:
    row = db.get(Setting, "pokedex_binder_mode")
    value = str(row.value).strip().lower() if row and row.value else "per_generation"
    return value if value in {"per_generation", "national"} else "per_generation"


def get_pokedex_binder_mode(db: Session) -> str:
    row = db.get(Setting, "pokedex_binder_mode")
    value = str(row.value).strip().lower() if row and row.value else "per_generation"
    return value if value in {"per_generation", "national"} else "per_generation"


def create_planner(
    db: Session,
    *,
    name: str,
    linked_sources: list[dict],
    size_id: str = DEFAULT_SIZE_ID,
    outer_color: str = DEFAULT_OUTER_COLOR,
    inside_color: str = DEFAULT_INSIDE_COLOR,
    cover_artwork_id: str | None = None,
    show_cover_title: bool = True,
    commit: bool = True,
) -> dict:
    sources = []
    seen: set[str] = set()
    for raw in linked_sources:
        norm = _normalize_source(raw)
        key = source_key(norm)
        if key not in seen:
            seen.add(key)
            sources.append(norm)
    if not sources:
        raise HTTPException(422, "At least one linked source is required.")
    _assert_sources_available(db, sources)

    cleaned_cover = str(cover_artwork_id).strip() if cover_artwork_id else None
    if cleaned_cover and db.get(Setting, ARTWORK_PREFIX + cleaned_cover) is None:
        raise HTTPException(404, "Selected cover artwork not found.")

    cleaned_cover = str(cover_artwork_id).strip() if cover_artwork_id else None
    if cleaned_cover and db.get(Setting, ARTWORK_PREFIX + cleaned_cover) is None:
        raise HTTPException(404, "Selected cover artwork not found.")

    size = get_size(db, size_id)
    now = _now_iso()
    planner = {
        "id": f"bp_{uuid.uuid4().hex[:12]}",
        "name": str(name or "").strip() or "Binder Planner",
        "size_id": size["id"],
        "cols": size["cols"],
        "rows": size["rows"],
        "pages": size["pages"],
        "size_locked": True,
        "outer_color": _validate_color(outer_color, DEFAULT_OUTER_COLOR),
        "inside_color": _validate_color(inside_color, DEFAULT_INSIDE_COLOR),
        "cover_artwork_id": cleaned_cover,
        "show_cover_title": bool(show_cover_title),
        "cover_artwork_id": cleaned_cover,
        "show_cover_title": bool(show_cover_title),
        "linked_sources": sources,
        "placements": [],
        "created_at": now,
        "updated_at": now,
    }
    return _save_planner(db, planner, commit=commit)


def update_planner(db: Session, planner_id: str, updates: dict, *, commit: bool = True) -> dict:
    planner = get_planner(db, planner_id)
    if planner is None:
        raise HTTPException(404, "Binder planner not found.")

    if "name" in updates and updates["name"] is not None:
        cleaned = str(updates["name"]).strip()
        if cleaned:
            planner["name"] = cleaned
    if "outer_color" in updates and updates["outer_color"] is not None:
        planner["outer_color"] = _validate_color(updates["outer_color"], planner.get("outer_color", DEFAULT_OUTER_COLOR))
    if "inside_color" in updates and updates["inside_color"] is not None:
        planner["inside_color"] = _validate_color(updates["inside_color"], planner.get("inside_color", DEFAULT_INSIDE_COLOR))
    if "cover_artwork_id" in updates:
        raw_cover = updates["cover_artwork_id"]
        cleaned_cover = str(raw_cover).strip() if raw_cover else None
        if cleaned_cover and db.get(Setting, ARTWORK_PREFIX + cleaned_cover) is None:
            raise HTTPException(404, "Selected cover artwork not found.")
        planner["cover_artwork_id"] = cleaned_cover
    if "show_cover_title" in updates and updates["show_cover_title"] is not None:
        planner["show_cover_title"] = bool(updates["show_cover_title"])
    if "cover_artwork_id" in updates:
        raw_cover = updates["cover_artwork_id"]
        cleaned_cover = str(raw_cover).strip() if raw_cover else None
        if cleaned_cover and db.get(Setting, ARTWORK_PREFIX + cleaned_cover) is None:
            raise HTTPException(404, "Selected cover artwork not found.")
        planner["cover_artwork_id"] = cleaned_cover
    if "show_cover_title" in updates and updates["show_cover_title"] is not None:
        planner["show_cover_title"] = bool(updates["show_cover_title"])
    if "size_locked" in updates and updates["size_locked"] is not None:
        planner["size_locked"] = bool(updates["size_locked"])

    if "linked_sources" in updates and updates["linked_sources"] is not None:
        sources = []
        seen: set[str] = set()
        for raw in updates["linked_sources"]:
            norm = _normalize_source(raw)
            key = source_key(norm)
            if key not in seen:
                seen.add(key)
                sources.append(norm)
        if not sources:
            raise HTTPException(422, "At least one linked source is required.")
        _assert_sources_available(db, sources, exclude_planner_id=planner_id)
        planner["linked_sources"] = sources

    if "size_id" in updates and updates["size_id"] is not None and updates["size_id"] != planner["size_id"]:
        if planner.get("size_locked", True):
            raise HTTPException(409, "Unlock binder size before changing dimensions.")
        new_size = get_size(db, updates["size_id"])
        check = preview_resize(planner, new_size["cols"], new_size["rows"], new_size["pages"])
        if check["overflow_count"] > 0 and not updates.get("confirm_overflow", False):
            raise HTTPException(
                409,
                {
                    "code": "resize_overflow",
                    "message": f"Resizing will move {check['overflow_count']} placed item(s) back to the unplaced tray.",
                    "overflow_count": check["overflow_count"],
                    "overflow_cards": check["overflow_cards"],
                    "overflow_artworks": check["overflow_artworks"],
                },
            )
        planner["size_id"] = new_size["id"]
        planner["cols"] = new_size["cols"]
        planner["rows"] = new_size["rows"]
        planner["pages"] = new_size["pages"]
        planner["placements"] = check["kept"]

    if "placements" in updates and updates["placements"] is not None:
        planner["placements"] = validate_placements(
            updates["placements"],
            int(planner["cols"]),
            int(planner["rows"]),
            int(planner["pages"]),
        )

    return _save_planner(db, planner, commit=commit)


def delete_planner(db: Session, planner_id: str) -> None:
    row = db.get(Setting, PLANNER_PREFIX + planner_id)
    if row is None:
        raise HTTPException(404, "Binder planner not found.")
    db.delete(row)
    db.commit()


def list_artworks(db: Session) -> list[dict]:
    rows = db.query(Setting).filter(Setting.key.startswith(ARTWORK_PREFIX)).all()
    items = []
    for row in rows:
        try:
            meta = json.loads(row.value)
            if isinstance(meta, dict) and meta.get("id"):
                items.append({
                    **meta,
                    "image_url": f"/api/binder-planner/artworks/{meta['id']}/image",
                })
        except (ValueError, TypeError):
            continue
    items.sort(key=lambda item: item.get("created_at") or "", reverse=True)
    return items


def save_artwork(db: Session, filename: str, raw_bytes: bytes) -> dict:
    if not raw_bytes:
        raise HTTPException(400, "Uploaded artwork is empty.")
    if len(raw_bytes) > MAX_ARTWORK_BYTES:
        raise HTTPException(400, "Artwork image exceeds the 15 MB limit.")
    try:
        with Image.open(io.BytesIO(raw_bytes)) as opened:
            img = ImageOps.exif_transpose(opened)
            if img.mode not in ("RGB", "RGBA"):
                img = img.convert("RGBA" if "A" in img.getbands() else "RGB")
            width, height = img.size
            if width < 16 or height < 16:
                raise HTTPException(400, "Artwork image is too small.")
            fmt = "PNG" if img.mode == "RGBA" else "JPEG"
            content_type = "image/png" if fmt == "PNG" else "image/jpeg"
            out = io.BytesIO()
            if fmt == "PNG":
                img.save(out, format="PNG", optimize=True)
            else:
                img.save(out, format="JPEG", quality=92)
            encoded = out.getvalue()
    except HTTPException:
        raise
    except Exception:
        raise HTTPException(400, "Unsupported or corrupted image file.") from None

    artwork_id = f"art_{uuid.uuid4().hex}"
    artwork_id = f"art_{uuid.uuid4().hex}"
    name = (filename or "Artwork").rsplit("/", 1)[-1].rsplit("\\", 1)[-1]
    name = re.sub(r"\.[^.]+$", "", name).strip() or "Artwork"
    meta = {
        "id": artwork_id,
        "name": name[:120],
        "content_type": content_type,
        "width": width,
        "height": height,
        "bytes": len(encoded),
        "created_at": _now_iso(),
    }
    db.add(ImageCache(image_key=ARTWORK_IMAGE_PREFIX + artwork_id, data=encoded, content_type=content_type, cached_at=dt.datetime.utcnow()))
    db.add(Setting(key=ARTWORK_PREFIX + artwork_id, value=json.dumps(meta)))
    db.commit()
    return {**meta, "image_url": f"/api/binder-planner/artworks/{artwork_id}/image"}


def get_artwork_image(db: Session, artwork_id: str) -> tuple[bytes, str] | None:
    row = db.query(ImageCache).filter(ImageCache.image_key == ARTWORK_IMAGE_PREFIX + artwork_id).first()
    if row is None or not row.data:
        return None
    return bytes(row.data), row.content_type or "image/png"


def artwork_is_public(db: Session, artwork_id: str) -> bool:
    for planner in list_planners(db):
        used_in_placements = any(
            item.get("type") == "artwork" and item.get("artwork_id") == artwork_id
            for item in planner.get("placements", [])
        )
        used_as_cover = planner.get("cover_artwork_id") == artwork_id
        if not used_in_placements and not used_as_cover:
        used_in_placements = any(
            item.get("type") == "artwork" and item.get("artwork_id") == artwork_id
            for item in planner.get("placements", [])
        )
        used_as_cover = planner.get("cover_artwork_id") == artwork_id
        if not used_in_placements and not used_as_cover:
            continue
        if any(source_is_public(db, src["kind"], src["id"]) for src in planner.get("linked_sources", [])):
            return True
    return False


def delete_artwork(db: Session, artwork_id: str) -> None:
    meta_row = db.get(Setting, ARTWORK_PREFIX + artwork_id)
    if meta_row is None:
        raise HTTPException(404, "Artwork not found.")
    db.delete(meta_row)
    db.query(ImageCache).filter(ImageCache.image_key == ARTWORK_IMAGE_PREFIX + artwork_id).delete(synchronize_session=False)
    for planner in list_planners(db):
        before = planner.get("placements", [])
        after = [item for item in before if not (item.get("type") == "artwork" and item.get("artwork_id") == artwork_id)]
        cover_cleared = planner.get("cover_artwork_id") == artwork_id
        if len(after) != len(before) or cover_cleared:
        cover_cleared = planner.get("cover_artwork_id") == artwork_id
        if len(after) != len(before) or cover_cleared:
            planner["placements"] = after
            if cover_cleared:
                planner["cover_artwork_id"] = None
            if cover_cleared:
                planner["cover_artwork_id"] = None
            row = db.get(Setting, PLANNER_PREFIX + planner["id"])
            if row is not None:
                planner["updated_at"] = _now_iso()
                row.value = json.dumps(planner)
    db.commit()


def list_linkable_sources(db: Session, *, exclude_planner_id: str | None = None) -> dict:
    """Return available Collections, Binders, and Pokedex scopes plus which planner (if any) claims each."""
    claimed: dict[str, dict] = {}
    for planner in list_planners(db):
        if exclude_planner_id and planner["id"] == exclude_planner_id:
            continue
        for src in planner.get("linked_sources", []):
            claimed[source_key(src)] = {"id": planner["id"], "name": planner.get("name") or "Binder Planner"}

    from services.card_visibility import get_configured_display_languages
    languages = set(get_configured_display_languages(db))
    collections = []
    for set_row in db.query(Set).order_by(Set.release_date.desc(), Set.name.asc()).all():
        if set_row.lang and languages and set_row.lang not in languages:
            continue
        key = f"collection:{set_row.id}"
        collections.append({
            "kind": "collection",
            "id": set_row.id,
            "name": f"{set_row.name} ({(set_row.lang or 'en').upper()})",
            "lang": set_row.lang or "en",
            "claimed_by": claimed.get(key),
        })

    binders = []
    for item in db.query(Binder).filter(Binder.binder_type == "binder").order_by(Binder.name.asc()).all():
        key = f"binder:{item.id}"
        binders.append({
            "kind": "binder",
            "id": str(item.id),
            "name": item.name,
            "claimed_by": claimed.get(key),
        })

    gen_names = [
        (1, "Kanto"), (2, "Johto"), (3, "Hoenn"), (4, "Sinnoh"), (5, "Unova"),
        (6, "Kalos"), (7, "Alola"), (8, "Galar"), (9, "Paldea"),
    ]
    pokedex_scopes = [
        {"kind": "pokedex", "id": "national", "name": "National Pokédex", "claimed_by": claimed.get("pokedex:national")},
        *[
            {"kind": "pokedex", "id": f"gen:{gid}", "name": f"Gen {gid} · {region}", "claimed_by": claimed.get(f"pokedex:gen:{gid}")}
            for gid, region in gen_names
        ],
    ]
    return {"collections": collections, "binders": binders, "pokedex": pokedex_scopes}


def load_source_cards(db: Session, sources: list[dict], *, is_admin: bool) -> list[dict]:
    """Build the read-only card pool (with live owned status) from all linked sources."""
    from urllib.parse import quote
    from services import pokedex as pokedex_service
    from services import card_image_overrides

    pool: list[dict] = []
    for src in sources:
        kind = src["kind"]
        source_id = src["id"]
        if not is_admin and not source_is_public(db, kind, source_id):
            continue

        if kind == "collection":
            from services.card_numbers import natural_card_number_key
            from services.checklists import collection_cards, variant_options
            from services.collection_hidden_cards import hidden_key, hidden_keys

            set_row = db.query(Set).filter(Set.id == source_id).first()
            if set_row is None:
                set_row = db.query(Set).filter(Set.tcg_set_id == source_id).first()
            from services.card_numbers import natural_card_number_key
            from services.checklists import collection_cards, variant_options
            from services.collection_hidden_cards import hidden_key, hidden_keys

            set_row = db.query(Set).filter(Set.id == source_id).first()
            if set_row is None:
                set_row = db.query(Set).filter(Set.tcg_set_id == source_id).first()
            if set_row is None:
                continue
            label = f"{set_row.name} ({(set_row.lang or 'en').upper()})"
            owner = db.query(User).filter(User.role == "admin").order_by(User.id.asc()).first()
            collection_query = db.query(Binder).filter(
            owner = db.query(User).filter(User.role == "admin").order_by(User.id.asc()).first()
            collection_query = db.query(Binder).filter(
                Binder.binder_type == "collection",
                Binder.catalogue_set_id == set_row.id,
            )
            if owner is not None:
                collection_query = collection_query.filter(Binder.user_id == owner.id)
            collection_list = collection_query.first()
            stored_entries: dict[tuple[str, str], ChecklistEntry] = {}
            )
            if owner is not None:
                collection_query = collection_query.filter(Binder.user_id == owner.id)
            collection_list = collection_query.first()
            stored_entries: dict[tuple[str, str], ChecklistEntry] = {}
            if collection_list is not None:
                entry_rows = (
                    db.query(ChecklistEntry)
                    .options(joinedload(ChecklistEntry.variant).joinedload(CardVariant.card))
                entry_rows = (
                    db.query(ChecklistEntry)
                    .options(joinedload(ChecklistEntry.variant).joinedload(CardVariant.card))
                    .filter(ChecklistEntry.binder_id == collection_list.id)
                    .all()
                )
                for entry in entry_rows:
                    if entry.variant is not None:
                        stored_entries[(entry.variant.card_id, entry.variant.normalized_name)] = entry

            hidden = hidden_keys(db, owner.id) if owner is not None else set()
            cards = collection_cards(db, set_row)
            if not cards:
                target_set_id = set_row.tcg_set_id or set_row.id
                fallback_query = (
                    db.query(Card)
                    .options(selectinload(Card.checklist_variants), joinedload(Card.set_ref))
                    .filter(Card.set_id == target_set_id, Card.is_custom.is_not(True))
                )
                if set_row.lang:
                    fallback_query = fallback_query.filter(Card.lang == set_row.lang)
                cards = fallback_query.all()
                if not cards and target_set_id != set_row.id:
                    cards = (
                        db.query(Card)
                        .options(selectinload(Card.checklist_variants), joinedload(Card.set_ref))
                        .filter(Card.set_id == set_row.id, Card.is_custom.is_not(True))
                        .all()
                    )

            cards.sort(key=lambda card_obj: (natural_card_number_key(card_obj.number), str(card_obj.id or "")))
                for entry in entry_rows:
                    if entry.variant is not None:
                        stored_entries[(entry.variant.card_id, entry.variant.normalized_name)] = entry

            hidden = hidden_keys(db, owner.id) if owner is not None else set()
            cards = collection_cards(db, set_row)
            if not cards:
                target_set_id = set_row.tcg_set_id or set_row.id
                fallback_query = (
                    db.query(Card)
                    .options(selectinload(Card.checklist_variants), joinedload(Card.set_ref))
                    .filter(Card.set_id == target_set_id, Card.is_custom.is_not(True))
                )
                if set_row.lang:
                    fallback_query = fallback_query.filter(Card.lang == set_row.lang)
                cards = fallback_query.all()
                if not cards and target_set_id != set_row.id:
                    cards = (
                        db.query(Card)
                        .options(selectinload(Card.checklist_variants), joinedload(Card.set_ref))
                        .filter(Card.set_id == set_row.id, Card.is_custom.is_not(True))
                        .all()
                    )

            cards.sort(key=lambda card_obj: (natural_card_number_key(card_obj.number), str(card_obj.id or "")))
            items = []
            emitted_pairs: set[tuple[str, str]] = set()
            emitted_pairs: set[tuple[str, str]] = set()
            for card in cards:
                options = list(variant_options(card, collection_set=set_row))
                # Also include any stored entry variants on this card that were enrolled directly in the collection
                existing_opt_keys = {opt["key"] for opt in options}
                for (cid, vkey), entry in stored_entries.items():
                    if cid == card.id and vkey not in existing_opt_keys and entry.variant is not None:
                        options.append({
                            "key": vkey,
                            "name": entry.variant.name,
                            "is_custom": bool(entry.variant.is_custom),
                            "variant_id": entry.variant_id,
                        })
                        existing_opt_keys.add(vkey)
                if not options:
                    options = [{"key": "normal", "name": "Normal", "is_custom": False, "variant_id": None}]
                legacy_assigned = False
                for option in options:
                    if option.get("is_custom") and (card.id, option["key"]) not in stored_entries:
                        continue
                    emitted_pairs.add((card.id, option["key"]))
                    is_hidden = hidden_key(
                        set_row.id,
                        collection_list.id if collection_list is not None else None,
                        card.id,
                        option["key"],
                    ) in hidden
                    entry = stored_entries.get((card.id, option["key"]))
                    owned_qty = int(entry.owned_quantity or 0) if entry is not None else 0
                    legacy_item_key = None
                    if not is_hidden and not legacy_assigned:
                        legacy_item_key = f"collection:{set_row.id}:{card.id}"
                        legacy_assigned = True
                    variant_id = option.get("variant_id") or (entry.variant_id if entry is not None else None)
                    item = {
                        "id": card.id,
                        "source_kind": "collection",
                        "source_id": set_row.id,
                        "source_label": label,
                        "item_key": f"collection:{set_row.id}:{card.id}:{option['key']}",
                        "legacy_item_key": legacy_item_key,
                        "card_id": card.id,
                        "variant_key": option["key"],
                        "variant_name": option["name"],
                        "is_custom_variant": bool(option.get("is_custom")),
                        "is_hidden": is_hidden,
                        "pokedex_entry_id": None,
                        "is_placeholder": False,
                        "name": card.name,
                        "number": card.number,
                        "lang": card.lang or "en",
                        "image": f"/api/images/card/{quote(card.id, safe='')}/small",
                        "owned": owned_qty > 0,
                        "owned_quantity": owned_qty,
                    }
                    if variant_id is not None:
                        item["variant_id"] = variant_id
                    items.append(item)

            # Include any extra enrolled collection entries (e.g. special/subset/custom cards attached to this collection)
            extra_entries = [
                entry for pair, entry in stored_entries.items()
                if pair not in emitted_pairs and entry.variant is not None and entry.variant.card is not None
            ]
            extra_entries.sort(
                key=lambda entry: (
                    natural_card_number_key(entry.variant.card.number),
                    str(entry.variant.card_id or ""),
                    int(entry.id or 0),
                )
            )
            for entry in extra_entries:
                card = entry.variant.card
                vkey = entry.variant.normalized_name
                is_hidden = hidden_key(
                    set_row.id,
                    collection_list.id if collection_list is not None else None,
                    card.id,
                    vkey,
                ) in hidden
                owned_qty = int(entry.owned_quantity or 0)
                options = list(variant_options(card, collection_set=set_row))
                # Also include any stored entry variants on this card that were enrolled directly in the collection
                existing_opt_keys = {opt["key"] for opt in options}
                for (cid, vkey), entry in stored_entries.items():
                    if cid == card.id and vkey not in existing_opt_keys and entry.variant is not None:
                        options.append({
                            "key": vkey,
                            "name": entry.variant.name,
                            "is_custom": bool(entry.variant.is_custom),
                            "variant_id": entry.variant_id,
                        })
                        existing_opt_keys.add(vkey)
                if not options:
                    options = [{"key": "normal", "name": "Normal", "is_custom": False, "variant_id": None}]
                legacy_assigned = False
                for option in options:
                    if option.get("is_custom") and (card.id, option["key"]) not in stored_entries:
                        continue
                    emitted_pairs.add((card.id, option["key"]))
                    is_hidden = hidden_key(
                        set_row.id,
                        collection_list.id if collection_list is not None else None,
                        card.id,
                        option["key"],
                    ) in hidden
                    entry = stored_entries.get((card.id, option["key"]))
                    owned_qty = int(entry.owned_quantity or 0) if entry is not None else 0
                    legacy_item_key = None
                    if not is_hidden and not legacy_assigned:
                        legacy_item_key = f"collection:{set_row.id}:{card.id}"
                        legacy_assigned = True
                    variant_id = option.get("variant_id") or (entry.variant_id if entry is not None else None)
                    item = {
                        "id": card.id,
                        "source_kind": "collection",
                        "source_id": set_row.id,
                        "source_label": label,
                        "item_key": f"collection:{set_row.id}:{card.id}:{option['key']}",
                        "legacy_item_key": legacy_item_key,
                        "card_id": card.id,
                        "variant_key": option["key"],
                        "variant_name": option["name"],
                        "is_custom_variant": bool(option.get("is_custom")),
                        "is_hidden": is_hidden,
                        "pokedex_entry_id": None,
                        "is_placeholder": False,
                        "name": card.name,
                        "number": card.number,
                        "lang": card.lang or "en",
                        "image": f"/api/images/card/{quote(card.id, safe='')}/small",
                        "owned": owned_qty > 0,
                        "owned_quantity": owned_qty,
                    }
                    if variant_id is not None:
                        item["variant_id"] = variant_id
                    items.append(item)

            # Include any extra enrolled collection entries (e.g. special/subset/custom cards attached to this collection)
            extra_entries = [
                entry for pair, entry in stored_entries.items()
                if pair not in emitted_pairs and entry.variant is not None and entry.variant.card is not None
            ]
            extra_entries.sort(
                key=lambda entry: (
                    natural_card_number_key(entry.variant.card.number),
                    str(entry.variant.card_id or ""),
                    int(entry.id or 0),
                )
            )
            for entry in extra_entries:
                card = entry.variant.card
                vkey = entry.variant.normalized_name
                is_hidden = hidden_key(
                    set_row.id,
                    collection_list.id if collection_list is not None else None,
                    card.id,
                    vkey,
                ) in hidden
                owned_qty = int(entry.owned_quantity or 0)
                items.append({
                    "id": card.id,
                    "variant_id": entry.variant_id,
                    "variant_id": entry.variant_id,
                    "source_kind": "collection",
                    "source_id": set_row.id,
                    "source_label": label,
                    "item_key": f"collection:{set_row.id}:{card.id}:{vkey}",
                    "legacy_item_key": None,
                    "item_key": f"collection:{set_row.id}:{card.id}:{vkey}",
                    "legacy_item_key": None,
                    "card_id": card.id,
                    "variant_key": vkey,
                    "variant_name": entry.variant.name,
                    "is_custom_variant": bool(entry.variant.is_custom),
                    "is_hidden": is_hidden,
                    "variant_key": vkey,
                    "variant_name": entry.variant.name,
                    "is_custom_variant": bool(entry.variant.is_custom),
                    "is_hidden": is_hidden,
                    "pokedex_entry_id": None,
                    "is_placeholder": False,
                    "name": card.name,
                    "number": card.number,
                    "lang": card.lang or "en",
                    "image": f"/api/images/card/{quote(card.id, safe='')}/small",
                    "owned": owned_qty > 0,
                    "owned_quantity": owned_qty,
                })


            card_image_overrides.annotate_image_overrides(db, items)
            for item in items:
                override_url = item.get("image_url") or item.get("image_override_url")
                if override_url:
                    item["image"] = override_url
                for transient in ("id", "image_url", "image_override_url", "has_image_override", "has_downloaded_image", "image_source"):
                    item.pop(transient, None)
                override_url = item.get("image_url") or item.get("image_override_url")
                if override_url:
                    item["image"] = override_url
                for transient in ("id", "image_url", "image_override_url", "has_image_override", "has_downloaded_image", "image_source"):
                    item.pop(transient, None)
                pool.append(item)

        elif kind == "binder":
            from services.checklist_quantities import required_quantity as entry_required_quantity
            from services.trade_binders import is_trade_binder
            try:
                list_id = int(source_id)
            except ValueError:
                continue
            binder = db.get(Binder, list_id)
            if binder is None or binder.binder_type != "binder":
                continue
            trade = is_trade_binder(binder)
            rows = (
                db.query(ChecklistEntry, CardVariant, Card)
                .join(CardVariant, CardVariant.id == ChecklistEntry.variant_id)
                .join(Card, Card.id == CardVariant.card_id)
                .filter(ChecklistEntry.binder_id == binder.id)
                .order_by(ChecklistEntry.id.asc())
                .all()
            )
            items = []
            for entry, variant, card in rows:
                owned_qty = int(entry.owned_quantity or 0)
                req_qty = int(entry_required_quantity(entry) or 1)
                is_owned = owned_qty > 0 if trade else (owned_qty >= req_qty and owned_qty > 0)
                items.append({
                    "id": card.id,
                    "source_kind": "binder",
                    "source_id": str(binder.id),
                    "source_label": binder.name,
                    "item_key": f"binder:{binder.id}:{entry.id}",
                    "card_id": card.id,
                    "variant_id": variant.id,
                    "variant_id": variant.id,
                    "variant_key": variant.normalized_name,
                    "variant_name": variant.name,
                    "is_custom_variant": bool(variant.is_custom),
                    "is_hidden": False,
                    "pokedex_entry_id": None,
                    "is_placeholder": False,
                    "name": card.name,
                    "number": card.number,
                    "lang": card.lang or "en",
                    "image": f"/api/images/card/{quote(card.id, safe='')}/small",
                    "owned": is_owned,
                    "owned_quantity": owned_qty,
                })
            card_image_overrides.annotate_image_overrides(db, items)
            for item in items:
                override_url = item.get("image_url") or item.get("image_override_url")
                if override_url:
                    item["image"] = override_url
                for transient in ("id", "image_url", "image_override_url", "has_image_override", "has_downloaded_image", "image_source"):
                    item.pop(transient, None)
                override_url = item.get("image_url") or item.get("image_override_url")
                if override_url:
                    item["image"] = override_url
                for transient in ("id", "image_url", "image_override_url", "has_image_override", "has_downloaded_image", "image_source"):
                    item.pop(transient, None)
                pool.append(item)

        elif kind == "pokedex":
            from services import pokedex_visibility
            gen = int(source_id.split(":", 1)[1]) if source_id.startswith("gen:") else None
            owner = db.query(User).filter(User.role == "admin").order_by(User.id.asc()).first() or db.query(User).order_by(User.id.asc()).first()
            if owner is None:
                continue
            language = pokedex_visibility.default_language(db) if hasattr(pokedex_visibility, "default_language") else "en"
            data = pokedex_service.aggregate_pokedex(db, owner.id, language=language, generation=gen)
            label = f"Gen {gen} Pokédex" if gen else "National Pokédex"
            for entry in data.get("entries", []):
                preferred = entry.get("preferred_card")
                has_preferred = bool(preferred and preferred.get("id"))
                image_url = (
                    (preferred.get("image_override_url") or f"/api/images/card/{quote(preferred['id'], safe='')}/small")
                    if has_preferred
                    else entry.get("artwork_url") or entry.get("sprite_url")
                )
                owned_cards = int(entry.get("owned_cards") or 0)
                pool.append({
                    "source_kind": "pokedex",
                    "source_id": source_id,
                    "source_label": label,
                    "item_key": f"pokedex:{source_id}:{entry['entry_id']}",
                    "card_id": preferred["id"] if has_preferred else None,
                    "variant_key": None,
                    "variant_name": preferred.get("variant") if has_preferred else None,
                    "pokedex_entry_id": entry["entry_id"],
                    "is_placeholder": not has_preferred,
                    "name": entry.get("name_en") or entry.get("entry_id"),
                    "number": entry.get("display_number"),
                    "lang": (preferred.get("lang") if has_preferred else language) or "en",
                    "image": image_url,
                    "owned": bool(entry.get("preferred_card_owned")) or owned_cards > 0,
                    "owned_quantity": owned_cards,
                })

    return pool
