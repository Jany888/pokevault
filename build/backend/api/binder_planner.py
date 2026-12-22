"""Binder Planner API routes (public read for published sources; admin writes)."""

from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Response, UploadFile
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from api.auth import get_current_user, get_optional_user
from database import get_db
from models import User
from services import binder_planner as service

router = APIRouter()


class LinkedSourceModel(BaseModel):
    kind: Literal["collection", "binder", "pokedex"]
    id: str


class CreatePlannerBody(BaseModel):
    name: str = Field(..., min_length=1, max_length=120)
    size_id: str = service.DEFAULT_SIZE_ID
    outer_color: str = service.DEFAULT_OUTER_COLOR
    inside_color: str = service.DEFAULT_INSIDE_COLOR
    cover_artwork_id: str | None = None
    cover_zoom: float = Field(1.0, ge=0.2, le=5.0)
    cover_offset_x: float = Field(0.0, ge=-100.0, le=100.0)
    cover_offset_y: float = Field(0.0, ge=-100.0, le=100.0)
    cover_logo_set_id: str | None = Field(None, max_length=120)
    cover_logo_url: str | None = Field(None, max_length=300)
    cover_logo_size: float = Field(55.0, ge=10.0, le=100.0)
    cover_logo_x: float = Field(0.0, ge=-50.0, le=50.0)
    cover_logo_y: float = Field(0.0, ge=-50.0, le=50.0)
    show_cover_title: bool = True
    linked_sources: list[LinkedSourceModel] = Field(..., min_length=1)


class UpdatePlannerBody(BaseModel):
    name: str | None = Field(None, min_length=1, max_length=120)
    size_id: str | None = None
    size_locked: bool | None = None
    confirm_overflow: bool = False
    outer_color: str | None = None
    inside_color: str | None = None
    cover_artwork_id: str | None = None
    cover_zoom: float | None = Field(None, ge=0.2, le=5.0)
    cover_offset_x: float | None = Field(None, ge=-100.0, le=100.0)
    cover_offset_y: float | None = Field(None, ge=-100.0, le=100.0)
    cover_logo_set_id: str | None = Field(None, max_length=120)
    cover_logo_url: str | None = Field(None, max_length=300)
    cover_logo_size: float | None = Field(None, ge=10.0, le=100.0)
    cover_logo_x: float | None = Field(None, ge=-50.0, le=50.0)
    cover_logo_y: float | None = Field(None, ge=-50.0, le=50.0)
    show_cover_title: bool | None = None
    linked_sources: list[LinkedSourceModel] | None = None
    placements: list[dict] | None = None


class CreateCustomSizeBody(BaseModel):
    name: str = Field(..., min_length=1, max_length=80)
    cols: int = Field(..., ge=1, le=8)
    rows: int = Field(..., ge=1, le=8)
    pages: int = Field(..., ge=2, le=200)


class UpdateArtworkBody(BaseModel):
    name: str | None = Field(None, max_length=120)
    group: str | None = Field(None, max_length=60)


@router.get("/pokedex-mode")
def get_pokedex_mode(db: Session = Depends(get_db)):
    return {"mode": service.get_pokedex_binder_mode(db)}


@router.get("/sizes")
def get_sizes(db: Session = Depends(get_db)):
    return {"sizes": service.list_sizes(db)}


@router.post("/sizes")
def add_custom_size(
    body: CreateCustomSizeBody,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    if current_user.role != "admin":
        raise HTTPException(403, "Admin only")
    return service.create_custom_size(db, body.name, body.cols, body.rows, body.pages)


@router.delete("/sizes/{size_id}")
def remove_custom_size(
    size_id: str,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    if current_user.role != "admin":
        raise HTTPException(403, "Admin only")
    service.delete_custom_size(db, size_id)
    return {"deleted": size_id}


@router.get("/sources")
def get_linkable_sources(
    exclude_planner_id: str | None = Query(None),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    if current_user.role != "admin":
        raise HTTPException(403, "Admin only")
    return service.list_linkable_sources(db, exclude_planner_id=exclude_planner_id)


@router.get("/by-source")
def get_planner_by_source(
    kind: Literal["collection", "binder", "pokedex"] = Query(...),
    source_id: str = Query(..., min_length=1),
    db: Session = Depends(get_db),
    current_user: User | None = Depends(get_optional_user),
):
    is_admin = bool(current_user and current_user.role == "admin")
    if not is_admin and not service.source_is_public(db, kind, source_id):
        raise HTTPException(404, "Source is not public.")

    planner = service.find_planner_for_source(db, kind, source_id)
    sizes = service.list_sizes(db)
    if planner is None:
        return {"planner": None, "cards": [], "sizes": sizes, "read_only": not is_admin}

    visible_planner = dict(planner)
    if not is_admin:
        visible_planner["linked_sources"] = [
            src for src in planner.get("linked_sources", [])
            if service.source_is_public(db, src["kind"], src["id"])
        ]
    cards = service.load_source_cards(db, visible_planner["linked_sources"], is_admin=is_admin)
    return {
        "planner": visible_planner,
        "cards": cards,
        "sizes": sizes,
        "read_only": not is_admin,
    }


@router.post("/planners")
def create_planner(
    body: CreatePlannerBody,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    if current_user.role != "admin":
        raise HTTPException(403, "Admin only")
    planner = service.create_planner(
        db,
        name=body.name,
        size_id=body.size_id,
        outer_color=body.outer_color,
        inside_color=body.inside_color,
        cover_artwork_id=body.cover_artwork_id,
        cover_zoom=body.cover_zoom,
        cover_offset_x=body.cover_offset_x,
        cover_offset_y=body.cover_offset_y,
        cover_logo_set_id=body.cover_logo_set_id,
        cover_logo_url=body.cover_logo_url,
        cover_logo_size=body.cover_logo_size,
        cover_logo_x=body.cover_logo_x,
        cover_logo_y=body.cover_logo_y,
        show_cover_title=body.show_cover_title,
        linked_sources=[src.model_dump() for src in body.linked_sources],
        commit=False,
    )
    cards = service.load_source_cards(db, planner["linked_sources"], is_admin=True)
    db.commit()
    return {"planner": planner, "cards": cards, "sizes": service.list_sizes(db), "read_only": False}


@router.put("/planners/{planner_id}")
def update_planner(
    planner_id: str,
    body: UpdatePlannerBody,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    if current_user.role != "admin":
        raise HTTPException(403, "Admin only")
    updates = body.model_dump(exclude_unset=True)
    if "linked_sources" in updates and updates["linked_sources"] is not None:
        updates["linked_sources"] = [dict(src) for src in updates["linked_sources"]]
    planner = service.update_planner(db, planner_id, updates, commit=False)
    cards = service.load_source_cards(db, planner["linked_sources"], is_admin=True)
    db.commit()
    return {"planner": planner, "cards": cards, "sizes": service.list_sizes(db), "read_only": False}


@router.get("/planners/{planner_id}/resize-preview")
def get_resize_preview(
    planner_id: str,
    size_id: str = Query(...),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    if current_user.role != "admin":
        raise HTTPException(403, "Admin only")
    planner = service.get_planner(db, planner_id)
    if planner is None:
        raise HTTPException(404, "Binder planner not found.")
    size = service.get_size(db, size_id)
    preview = service.preview_resize(planner, size["cols"], size["rows"], size["pages"])
    return {
        "size": size,
        "overflow_count": preview["overflow_count"],
        "overflow_cards": preview["overflow_cards"],
        "overflow_artworks": preview["overflow_artworks"],
    }


@router.delete("/planners/{planner_id}")
def delete_planner(
    planner_id: str,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    if current_user.role != "admin":
        raise HTTPException(403, "Admin only")
    service.delete_planner(db, planner_id)
    return {"deleted": planner_id}


@router.get("/artworks")
def list_artworks(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    if current_user.role != "admin":
        raise HTTPException(403, "Admin only")
    return {"artworks": service.list_artworks(db)}


@router.post("/artworks")
async def upload_artwork(
    file: UploadFile = File(...),
    name: str | None = Form(None),
    group: str | None = Form(None),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    if current_user.role != "admin":
        raise HTTPException(403, "Admin only")
    raw = await file.read(service.MAX_ARTWORK_BYTES + 1)
    if len(raw) > service.MAX_ARTWORK_BYTES:
        raise HTTPException(400, "Artwork image exceeds the 15 MB limit.")
    return service.save_artwork(db, file.filename or "Artwork", raw, name=name, group=group)


@router.put("/artworks/{artwork_id}")
def update_artwork(
    artwork_id: str,
    body: UpdateArtworkBody,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    if current_user.role != "admin":
        raise HTTPException(403, "Admin only")
    updates = body.model_dump(exclude_unset=True)
    return service.update_artwork(db, artwork_id, updates)


@router.get("/artworks/{artwork_id}/image")
def get_artwork_image(
    artwork_id: str,
    db: Session = Depends(get_db),
):
    # Artwork IDs are unguessable UUID tokens; discovery is gated by /artworks (admin)
    # and /by-source (admin or public source), allowing <img src> tags to load without Bearer headers.
    result = service.get_artwork_image(db, artwork_id)
    if result is None:
        raise HTTPException(404, "Artwork not found.")
    data, content_type = result
    return Response(
        content=data,
        media_type=content_type,
        headers={
            "Cache-Control": "private, max-age=86400",
            "X-Content-Type-Options": "nosniff",
        },
    )


@router.delete("/artworks/{artwork_id}")
def delete_artwork(
    artwork_id: str,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    if current_user.role != "admin":
        raise HTTPException(403, "Admin only")
    service.delete_artwork(db, artwork_id)
    return {"deleted": artwork_id}
