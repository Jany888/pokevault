from fastapi import APIRouter, HTTPException, Depends, BackgroundTasks
from api.auth import get_current_user
from sqlalchemy.orm import Session
from database import get_db
from models import SyncLog, User
from services.sync_service import full_sync_is_running, perform_sync, perform_price_sync
import datetime
import logging
from typing import Literal
from pydantic import BaseModel, ConfigDict, Field, StrictBool, StrictInt

router = APIRouter()
logger = logging.getLogger(__name__)

_sync_running = False
_price_sync_running = False


class SyncJobRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: Literal["catalogue", "discovery", "prices", "metadata", "catalogue_images", "pricecharting_raw"]
    set_id: str | None = Field(None, max_length=255)
    lang: str | None = Field(None, max_length=10)
    groups: list[Literal["metadata", "images", "variants"]] = Field(default_factory=lambda: ["metadata", "images", "variants"], min_length=1, max_length=3)
    replace: StrictBool = False


class SyncPolicyRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    automatic_metadata: StrictBool
    discover_sets: StrictBool


class FetchScheduleRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    unit: Literal["hours", "days", "minutes"]
    amount: StrictInt = Field(ge=1, le=43200)
    enabled: StrictBool


@router.get("/schedules")
def get_fetch_schedules(db=Depends(get_db), current_user: User = Depends(get_current_user)):
    _admin(current_user)
    from services.fetch_schedules import describe
    return describe(db)


@router.put("/schedules/{key}")
def save_fetch_schedule(key: str, body: FetchScheduleRequest, db=Depends(get_db), current_user: User = Depends(get_current_user)):
    _admin(current_user)
    from services.fetch_schedules import DEFINITIONS, configuration, save, describe
    if key not in DEFINITIONS:
        raise HTTPException(404, "Unknown fetch schedule")
    existing = configuration(db)[key]["interval_minutes"]
    maximum = {"hours": 24, "days": 30, "minutes": max(59, existing)}[body.unit]
    if body.amount > maximum or body.unit == "minutes" and (key not in {"prices", "graded_prices", "metadata"} or existing % 60 == 0 or body.amount > 59 and body.amount != existing):
        raise HTTPException(422, "Choose 1–24 hours or 1–30 days; existing minute-based intervals are also supported")
    save(db, key, body.amount * {"hours": 60, "days": 1440, "minutes": 1}[body.unit], body.enabled, unit=body.unit, amount=body.amount)
    return describe(db)


@router.post("/schedules/{key}/run")
def run_fetch_schedule(key: str, background_tasks: BackgroundTasks, db=Depends(get_db), current_user: User = Depends(get_current_user)):
    _admin(current_user)
    from services.fetch_schedules import submit
    from services.sync_jobs import kick
    try:
        result = submit(db, key)
    except ValueError as error:
        raise HTTPException(422, str(error)) from None
    background_tasks.add_task(kick, db.get_bind())
    return result


@router.get("/coverage")
def get_coverage(set_id: str | None = None, lang: str | None = None, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    _admin(current_user)
    from services.catalogue_sync import coverage
    from services.sync_jobs import policy
    return {**coverage(db, set_id=set_id, lang=lang), "policy": policy(db)}


@router.put("/policy")
def update_sync_policy(body: SyncPolicyRequest, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    _admin(current_user)
    from services.sync_jobs import save_policy
    return save_policy(db, body.model_dump())


@router.post("/jobs")
def create_sync_job(body: SyncJobRequest, background_tasks: BackgroundTasks, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    _admin(current_user)
    from models import Set
    from services.card_visibility import get_configured_sync_languages
    languages = get_configured_sync_languages(db)
    if body.lang and body.lang not in languages:
        raise HTTPException(status_code=422, detail="Choose an enabled card language")
    if body.kind == 'pricecharting_raw' and body.lang and body.lang not in {'en', 'ja'}:
        raise HTTPException(422, 'PriceCharting RAW matching currently supports English and Japanese')
    if body.set_id:
        row = db.get(Set, body.set_id)
        if not row or not (row.tcg_set_id or "").startswith("tcgc") or row.lang not in languages:
            raise HTTPException(status_code=422, detail="Choose a collection in an enabled card language")
        if body.kind == 'pricecharting_raw' and row.lang not in {'en', 'ja'}:
            raise HTTPException(422, 'Choose an English or Japanese PriceCharting collection')
    return _submit(background_tasks, db, current_user, body.kind, all_cards=body.kind == "prices", **body.model_dump(exclude={"kind"}))


@router.delete("/jobs/{job_id}")
def cancel_sync_job(job_id: str, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    _admin(current_user)
    from services.sync_jobs import cancel
    return cancel(db, job_id)


def _ensure_utc_z(dt) -> str:
    """Convert a datetime to ISO string with Z suffix (UTC marker)."""
    if dt is None:
        return None
    # If naive (no tzinfo), treat as UTC
    if dt.tzinfo is None:
        return dt.strftime('%Y-%m-%dT%H:%M:%SZ')
    # If aware, convert to UTC
    utc_dt = dt.astimezone(datetime.timezone.utc)
    return utc_dt.strftime('%Y-%m-%dT%H:%M:%SZ')


def _sync_log_payload(sync_log: SyncLog | None):
    if not sync_log:
        return None
    return {
        "status": sync_log.status,
        "started_at": _ensure_utc_z(sync_log.started_at),
        "finished_at": _ensure_utc_z(sync_log.finished_at),
        "cards_updated": sync_log.cards_updated,
        "sets_updated": sync_log.sets_updated,
        "sync_type": sync_log.sync_type,
        "error_message": sync_log.error_message,
    }


def _admin(user):
    if user.role != "admin":
        raise HTTPException(status_code=403, detail="Admin access required")


def _submit(background_tasks, db, current_user, kind, **options):
    _admin(current_user)
    from services.sync_jobs import enqueue, kick
    if kind == "catalogue":
        options["refresh_variant_artwork"] = True
    try:
        result = enqueue(db, kind, start=False, **options)
    except ValueError as error:
        raise HTTPException(status_code=409, detail=str(error)) from None
    background_tasks.add_task(kick, db.get_bind())
    return {**result, "message": "Sync queued"}


@router.post("/")
def trigger_sync(background_tasks: BackgroundTasks, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    return _submit(background_tasks, db, current_user, "catalogue")


@router.post("/prices")
def trigger_price_sync(background_tasks: BackgroundTasks, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    return _submit(background_tasks, db, current_user, "prices")


@router.post("/prices/all")
def trigger_all_price_sync(background_tasks: BackgroundTasks, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    return _submit(background_tasks, db, current_user, "prices", replace=True)


@router.post("/reschedule-full")
def reschedule_full_sync(
    body: dict,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Reschedule the full sync job. Body: {"interval_days": 5}"""
    if current_user.role != "admin":
        raise HTTPException(status_code=403, detail="Admin access required")
    try:
        interval_days = int(body.get("interval_days", 5))
        from services.fetch_schedules import configuration, save
        save(db, "catalogue", interval_days * 1440, configuration(db)["catalogue"]["enabled"])
    except (TypeError, ValueError):
        raise HTTPException(422, "Choose a full-sync interval between 1 and 30 days") from None
    return {"message": f"Full sync rescheduled to every {interval_days} days"}


@router.post("/reschedule-prices")
def reschedule_price_sync(
    body: dict,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Reschedule the price sync job. Body: {"interval_minutes": 30}"""
    _admin(current_user)
    try:
        interval_minutes = int(body.get("interval_minutes", 30))
        from services.fetch_schedules import configuration, save
        save(db, "prices", interval_minutes, configuration(db)["prices"]["enabled"])
    except (TypeError, ValueError):
        raise HTTPException(422, "Choose a price interval between 1 minute and 30 days") from None
    return {"message": f"Price sync rescheduled to every {interval_minutes} minutes"}


@router.get("/status")
def get_sync_status(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Get sync status and history."""
    global _sync_running, _price_sync_running
    from services.sync_jobs import state
    queue_state = state(db)
    active = queue_state.get("active") or {}
    pending = [active, *queue_state.get("queue", [])]
    artwork_pending = any(job.get("kind") == "variant_artwork" for job in pending)

    last_sync = db.query(SyncLog).order_by(SyncLog.started_at.desc()).first()
    last_full_sync = db.query(SyncLog).filter(SyncLog.sync_type == "full").order_by(SyncLog.started_at.desc()).first()
    last_price_sync = db.query(SyncLog).filter(SyncLog.sync_type == "price").order_by(SyncLog.started_at.desc()).first()
    recent_syncs = db.query(SyncLog).order_by(SyncLog.started_at.desc()).limit(10).all()

    history = [
        {
            "id": s.id,
            "started_at": _ensure_utc_z(s.started_at),
            "finished_at": _ensure_utc_z(s.finished_at),
            "cards_updated": s.cards_updated,
            "sets_updated": s.sets_updated,
            "status": s.status,
            "error_message": s.error_message,
            "sync_type": s.sync_type,
        }
        for s in recent_syncs
    ]

    return {
        "is_running": _sync_running or full_sync_is_running(db) or any(job.get("kind") in {"catalogue", "discovery", "catalogue_images", "variant_artwork"} for job in pending),
        "is_variant_artwork_running": artwork_pending,
        "is_price_sync_running": _price_sync_running or active.get("kind") in {"prices", "pricecharting_raw", "pricecharting_details"},
        "jobs": queue_state,
        "last_sync": _sync_log_payload(last_sync),
        "last_full_sync": _sync_log_payload(last_full_sync),
        "last_price_sync": _sync_log_payload(last_price_sync),
        "history": history,
    }
