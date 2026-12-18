"""Durable, serialized sync queue stored in Settings; no schema migration."""

import copy
import datetime
import json
import logging
import threading
import time
import uuid
from contextlib import contextmanager
from pathlib import Path

from filelock import FileLock, Timeout
from sqlalchemy.orm import sessionmaker

from models import Setting, SyncLog
from services import tcgcollector

logger = logging.getLogger(__name__)
STATE_KEY = "sync_jobs_state"
POLICY_KEY = "sync_policy"
DEFAULT_POLICY = {"automatic_metadata": True, "discover_sets": True}
_memory_locks = {}
_memory_guard = threading.Lock()


class JobCancelled(Exception):
    pass


def _read(db, key, default):
    row = db.get(Setting, key)
    try:
        return json.loads(row.value) if row else copy.deepcopy(default)
    except (ValueError, TypeError):
        return copy.deepcopy(default)


def _write(db, key, value):
    row = db.get(Setting, key)
    if row:
        row.value = json.dumps(value)
    else:
        db.add(Setting(key=key, value=json.dumps(value)))
    db.commit()


def policy(db):
    return {**DEFAULT_POLICY, **_read(db, POLICY_KEY, {})}


def save_policy(db, values):
    previous = policy(db)
    result = {**previous, **values}
    _write(db, POLICY_KEY, result)
    from services.fetch_schedules import configuration, save
    schedules = configuration(db)
    for name, key in (("metadata", "automatic_metadata"), ("discovery", "discover_sets")):
        if previous[key] != result[key]:
            save(db, name, schedules[name]["interval_minutes"], result[key])
    disabled = {kind for kind, key in (("metadata", "automatic_metadata"), ("discovery", "discover_sets")) if not result[key]}
    if disabled:
        def stop_automatic(value):
            value["queue"] = [job for job in value["queue"] if not (job.get("automatic") and job["kind"] in disabled)]
            if value.get("active") and value["active"].get("automatic") and value["active"]["kind"] in disabled:
                value["active"]["cancel_requested"] = True
        _change(db.get_bind(), stop_automatic)
    return result


@contextmanager
def _lock(bind, purpose, *, timeout=0):
    path = bind.url.database
    if bind.dialect.name == "sqlite" and path and path != ":memory:":
        guard = FileLock(str(Path(path).resolve()) + f".sync-{purpose}.lock", timeout=timeout)
        try:
            guard.acquire()
        except Timeout:
            yield False
            return
        try:
            yield True
        finally:
            guard.release()
    else:
        with _memory_guard:
            guard = _memory_locks.setdefault((id(bind), purpose), threading.RLock())
        acquired = guard.acquire(timeout=timeout)
        try:
            yield acquired
        finally:
            if acquired:
                guard.release()


def state(db):
    db.expire_all()
    return _read(db, STATE_KEY, {"queue": [], "active": None, "last": None, "paused_until": 0})


def _ready_job_index(value, now):
    if value.get('paused_until', 0) > now:
        return None
    provider_kinds = {'variant_artwork', 'pricecharting_details', 'pricecharting_raw'}
    provider_until = max((job.get('not_before', 0) for job in value['queue']
                          if job.get('provider_reason')), default=0)
    return next((index for index, job in enumerate(value['queue'])
                 if job.get('not_before', 0) <= now
                 and (job['kind'] != 'catalogue_images' or value.get('image_paused_until', 0) <= now)
                 and (job['kind'] not in provider_kinds or provider_until <= now)), None)


def has_runnable_work(db):
    """A read-only recovery check; never fetch or rewrite idle queue state."""
    value = state(db)
    if value.get('active') or _ready_job_index(value, time.time()) is not None:
        return True
    # Legacy work can be interrupted before it has durable queue state. Keep
    # repairing its running history, as the recovery worker did previously.
    if db.query(SyncLog.id).filter(SyncLog.status == 'running').first() is not None:
        from services.sync_service import full_sync_is_running
        return not full_sync_is_running(db)
    return False


def _change(bind, change):
    with _lock(bind, "state", timeout=10) as acquired:
        if not acquired:
            raise RuntimeError("Sync queue is busy; try again")
        with sessionmaker(bind=bind)() as db:
            value = state(db)
            result = change(value)
            _write(db, STATE_KEY, value)
            return result


def enqueue(db, kind, *, start=True, automatic=False, **options):
    if automatic:
        from services.fetch_schedules import configuration
        key = {"catalogue": "catalogue", "discovery": "discovery", "prices": "prices", "metadata": "metadata",
               "catalogue_images": "images", "variant_artwork": "variant_images", "pricecharting_details": "graded_prices", "pricecharting_raw": "pricecharting_raw", "shop_offers": "shop_offers"}.get(kind)
        if key and not configuration(db)[key]["enabled"]:
            return {"status": "disabled"}
    for key in ("groups", "card_ids"):
        if options.get(key):
            options[key] = sorted(set(options[key]))
    task = {"kind": kind, "automatic": automatic, **options}
    signature = json.dumps(task, sort_keys=True)
    bind = db.get_bind()
    db.commit()
    def add(value):
        for job in [value.get("active"), *value["queue"]]:
            if job and job.get("signature") == signature and not job.get("cancel_requested"):
                return {"status": "queued", "job_id": job["id"], "deduplicated": True}
        if len(value["queue"]) >= 40:
            raise ValueError("The sync queue is full")
        job = {**task, "id": uuid.uuid4().hex, "signature": signature, "status": "queued", "current": 0, "total": 0,
               "created_at": datetime.datetime.now(datetime.timezone.utc).isoformat()}
        if kind == "metadata" and options.get("card_ids") or kind == 'pricecharting_raw' and not automatic:
            value["queue"].insert(0, job)
        else:
            value["queue"].append(job)
        return {"status": "queued", "job_id": job["id"]}
    result = _change(bind, add)
    logger.debug('Sync queue enqueue kind=%s job_id=%s automatic=%s deduplicated=%s set_id=%s lang=%s groups=%s replace=%s', kind, result.get('job_id'), automatic, result.get('deduplicated', False), options.get('set_id'), options.get('lang'), options.get('groups'), options.get('replace', False))
    if start:
        kick(bind)
    return result


def cancel(db, job_id):
    bind = db.get_bind()
    db.commit()
    def update(value):
        if value.get("active") and value["active"]["id"] == job_id:
            value["active"]["cancel_requested"] = True
            return {"status": "cancelling"}
        value["queue"] = [job for job in value["queue"] if job["id"] != job_id]
        return {"status": "cancelled"}
    return _change(bind, update)


def kick(bind=None):
    if bind is None:
        from database import engine
        bind = engine
    threading.Thread(target=drain, args=(bind,), daemon=True, name="catalogue-sync-worker").start()


def _queue_changed_images(db, job, card_ids, *, automatic):
    # Large initial imports use a scoped walk, avoiding SQLite's parameter limit.
    if len(card_ids) > 900 or job.get("image_scope_all"):
        options = {"set_id": job.get("set_id"), "lang": job.get("lang")}
    else:
        options = {"card_ids": card_ids}
    return enqueue(db, "catalogue_images", start=False, automatic=automatic, replace=job.get("replace", False), **options)


def drain(bind):
    with _lock(bind, "worker") as acquired:
        if not acquired:
            return
        def recover(value):
            if value.get("active"):
                job = value.pop("active")
                if not job.get("cancel_requested"):
                    job["status"] = "queued"
                    value["queue"].insert(0, job)
                value["active"] = None
        _change(bind, recover)
        with sessionmaker(bind=bind)() as db:
            from services.sync_service import full_sync_is_running
            if not full_sync_is_running(db):
                db.query(SyncLog).filter(SyncLog.status == "running").update({SyncLog.status: "error", SyncLog.finished_at: datetime.datetime.utcnow(),
                    SyncLog.error_message: "Interrupted before completion; queued sync work resumes after restart."})
                db.commit()
        while True:
            def take(value):
                ready = _ready_job_index(value, time.time())
                if ready is None:
                    return None
                job = value["queue"].pop(ready)
                job.pop("not_before", None)
                job.pop("error", None)
                if job.pop("provider_reason", None):
                    job.pop("error", None)
                job.pop("provider_status", None)
                job.update(status="running", started_at=datetime.datetime.now(datetime.timezone.utc).isoformat())
                value["active"] = job
                return copy.deepcopy(job)
            job = _change(bind, take)
            if job is None:
                return
            logger.debug('Sync job started kind=%s job_id=%s current=%s total=%s', job['kind'], job['id'], job.get('current'), job.get('total'))
            def progress(**values):
                job.update(values)
                logger.debug('Sync progress kind=%s job_id=%s counters=%s', job['kind'], job['id'], {key: value for key, value in values.items() if key in {'current', 'total', 'downloaded', 'reviewed', 'failed', 'updated', 'processed', 'excluded', 'set_index', 'set_total'}})
                def update(value):
                    active = value.get("active")
                    if active and active.get("cancel_requested"):
                        raise JobCancelled()
                    if active:
                        active.update(values)
                _change(bind, update)
            try:
                with sessionmaker(bind=bind, autoflush=False)() as db:
                    from services.sync_service import perform_full_sync, perform_price_sync
                    from services.catalogue_sync import refresh_slice
                    # Only the worker owns a job now: stale process-local history
                    # rows from a restart cannot imply that a second job is alive.
                    if job["kind"] in {"catalogue", "discovery"}:
                        result = perform_full_sync(db, force_catalogue=job.get("replace", False), set_id=job.get("set_id"), lang=job.get("lang"), progress=progress,
                                                   catalogue_only=True, sync_type="discovery" if job["kind"] == "discovery" else "full")
                        manual_full = job["kind"] == "catalogue" and not job.get("automatic") and not job.get("schedule_run")
                        if manual_full and result.get("status") != "skipped":
                            enqueue(db, "catalogue_images", start=False, set_id=job.get("set_id"), lang=job.get("lang"), replace=job.get("replace", False))
                        elif result.get("image_card_ids"):
                            _queue_changed_images(db, job, result["image_card_ids"], automatic=True)
                        if job.get("refresh_variant_artwork") and result.get("status") != "skipped":
                            # Persist the follow-up before marking the catalogue job
                            # complete, so a restart cannot lose the image phase.
                            progress(message="Catalogue updated; queuing reverse holo images")
                            enqueue(db, "variant_artwork", start=False, set_id=job.get("set_id"), lang=job.get("lang"),
                                    replace=True, refresh_index=True, include_standard=False)
                    elif job["kind"] == "prices":
                        from services import pricecharting_prices
                        provider = db.get(Setting, 'pricing_provider')
                        if pricecharting_prices.enabled(db) or provider is None or provider.value != 'legacy':
                            from services.catalogue_price_sync import refresh_slice as price_slice
                            result = price_slice(db, job, progress)
                        else:
                            checked_after = datetime.datetime.fromisoformat(job["created_at"]).replace(tzinfo=None)
                            result = perform_price_sync(db, force=job.get("replace", False), set_id=job.get("set_id"), lang=job.get("lang"), all_cards=job.get("all_cards", False), checked_after=checked_after, progress=progress)
                    elif job["kind"] == "variant_artwork":
                        from services.variant_artwork import refresh_slice as artwork_slice
                        result = artwork_slice(db, job, progress)
                    elif job["kind"] == "pricecharting_details":
                        from services.pricecharting_prices import refresh_details_slice
                        result = refresh_details_slice(db, job, progress)
                    elif job['kind'] == 'pricecharting_raw':
                        from services.pricecharting_raw_sync import refresh_slice as raw_slice
                        result = raw_slice(db, job, progress)
                    elif job["kind"] == "catalogue_images":
                        from services.catalogue_image_downloads import refresh_slice as image_slice
                        result = image_slice(db, job, progress)
                    elif job["kind"] == "shop_offers":
                        from services.shop_sync import refresh_slice as shop_slice
                        result = shop_slice(db, job, progress)
                    else:
                        result = refresh_slice(db, job, progress)
                        if job["kind"] == "metadata" and not result.get("more"):
                            if not job.get("automatic") and job.get("replace") and "images" in job.get("groups", []):
                                enqueue(db, "catalogue_images", start=False, set_id=job.get("set_id"), lang=job.get("lang"), replace=True)
                            elif result.get("image_card_ids"):
                                _queue_changed_images(db, job, result["image_card_ids"], automatic=bool(job.get("automatic")))
                def finish(value):
                    if value.get("active", {}).get("cancel_requested"):
                        job["status"] = "cancelled"
                    elif result.get("more"):
                        job.update(result, status="queued")
                        value["queue"].append(job)
                    else:
                        job.update(status="complete_with_errors" if result.get("failed") else "complete", result=result, finished_at=datetime.datetime.now(datetime.timezone.utc).isoformat())
                        value["last"] = job
                    value["active"] = None
                _change(bind, finish)
                logger.debug('Sync slice finished kind=%s job_id=%s more=%s failed=%s', job['kind'], job['id'], result.get('more', False), result.get('failed', 0))
                if job["kind"] == "catalogue" and not job.get("automatic") and not job.get("schedule_run"):
                    with sessionmaker(bind=bind)() as db:
                        from services import pricecharting_prices
                        provider = db.get(Setting, 'pricing_provider')
                        if pricecharting_prices.enabled(db) or provider is None or provider.value != 'legacy':
                            enqueue(db, "prices", start=False, all_cards=True, set_id=job.get("set_id"), lang=job.get("lang"))
                        enqueue(db, "metadata", start=False, automatic=True, groups=["metadata", "images", "variants"])
            except JobCancelled:
                def cancelled(value):
                    job.update(status="cancelled")
                    value.update(active=None, last=job)
                _change(bind, cancelled)
            except Exception as exc:
                from services.catalogue_image_downloads import ImagesUnavailable
                if isinstance(exc, ImagesUnavailable):
                    def defer_images(value):
                        if value.get("active", {}).get("cancel_requested"):
                            job.update(status="cancelled")
                            value.update(active=None, last=job)
                            return
                        job.update(status="waiting", message=str(exc), error=str(exc), not_before=exc.retry_at)
                        value.update(active=None, last=copy.deepcopy(job), image_paused_until=exc.retry_at)
                        value["queue"].append(job)
                    _change(bind, defer_images)
                    logger.warning("Image download job deferred: %s", exc)
                    continue
                from services.pricecharting_artwork import PriceChartingBlocked
                if isinstance(exc, PriceChartingBlocked):
                    def defer_provider(value):
                        if value.get("active", {}).get("cancel_requested"):
                            job.update(status="cancelled")
                            value.update(active=None, last=job)
                            return
                        job.update(status="waiting", message=str(exc), error=str(exc),
                                   not_before=exc.retry_at, provider_reason=exc.reason, provider_status=exc.status,
                                   retries=job.get("retries", 0) + 1)
                        value.update(active=None, last=copy.deepcopy(job))
                        value["queue"].append(job)
                    _change(bind, defer_provider)
                    logger.warning("PriceCharting job deferred: %s", exc)
                    continue  # TCGCollector and metadata work can still proceed.
                logger.exception("Sync job %s failed", job["kind"])
                def failed(value):
                    job.update(status="waiting", error=str(exc), retries=job.get("retries", 0) + 1)
                    value.update(active=None, last=copy.deepcopy(job))
                    if isinstance(exc, tcgcollector.CollectorUnavailable) or job["retries"] <= 3:
                        value["queue"].append(job)
                        value["paused_until"] = time.time() + max(60, tcgcollector.cooldown_seconds())
                    else:
                        job["status"] = "error"
                        value["last"] = job
                _change(bind, failed)
                return
