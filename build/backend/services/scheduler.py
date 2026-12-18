from apscheduler.schedulers.background import BackgroundScheduler
from apscheduler.triggers.interval import IntervalTrigger
import logging
import datetime

logger = logging.getLogger(__name__)
# Give the persistent scan queue a short recovery window without changing other jobs.
scheduler = BackgroundScheduler()
_SCAN_QUEUE_MISFIRE_GRACE_SECONDS = 60
_QUEUE_RECOVERY_MINUTES = 5
_CLEANUP_INTERVAL_HOURS = 1


class _MaintenanceLogFilter(logging.Filter):
    """Keep idle scheduler bookkeeping in debug mode, preserving real errors."""

    def filter(self, record):
        if record.levelno != logging.INFO:
            return True
        names = ('Scan queue recovery', 'Sync queue recovery', 'Background data cleanup')
        if not any(f'"{name} (' in record.getMessage() for name in names):
            return True
        from services.debug_logging import is_debug_logging_enabled
        return is_debug_logging_enabled()


logging.getLogger('apscheduler.executors.default').addFilter(_MaintenanceLogFilter())

_DEFAULT_FULL_SYNC_DAYS = 5
_DEFAULT_PRICE_SYNC_MINUTES = 30


def _get_full_sync_interval_days() -> int:
    """Read full sync interval from DB settings."""
    try:
        from database import SessionLocal
        from models import Setting
        with SessionLocal() as db:
            row = db.query(Setting).filter(Setting.key == "full_sync_interval_days").first()
            if row:
                return int(row.value)
    except Exception:
        pass
    return _DEFAULT_FULL_SYNC_DAYS


def _get_price_sync_interval_minutes() -> int:
    """Read price sync interval from DB settings."""
    try:
        from database import SessionLocal
        from models import Setting
        with SessionLocal() as db:
            row = db.query(Setting).filter(Setting.key == "price_sync_interval_minutes").first()
            if row:
                return int(row.value)
    except Exception:
        pass
    return _DEFAULT_PRICE_SYNC_MINUTES


def _enqueue_sync(kind, **options):
    from database import SessionLocal
    from services.sync_jobs import enqueue
    with SessionLocal() as db:
        from models import User
        if db.query(User.id).filter(User.role == "admin", User.is_active.is_(True)).first() is None:
            return {"status": "setup_required"}
        return enqueue(db, kind, **options)


def run_full_sync():
    return _run_scheduled("catalogue")


def run_price_sync():
    return _run_scheduled("prices")


def run_catalogue_discovery():
    return _run_scheduled("discovery")


def run_metadata_sync():
    return _run_scheduled("metadata")


def run_graded_price_sync():
    return _run_scheduled("graded_prices")


def run_pricecharting_raw_sync():
    return _run_scheduled('pricecharting_raw')


def run_image_sync():
    return _run_scheduled("images")


def run_variant_image_sync():
    return _run_scheduled("variant_images")


def run_shop_offers_sync():
    return _run_scheduled("shop_offers")


def _run_scheduled(key):
    from database import SessionLocal
    from models import User
    from services.fetch_schedules import submit, configuration
    from services.fetch_schedule_state import triggered
    with SessionLocal() as db:
        if db.query(User.id).filter(User.role == "admin", User.is_active.is_(True)).first() is None:
            return {"status": "setup_required"}
        result = submit(db, key, automatic=True, start=False)
        if result.get('status') in {'queued', 'empty'}:
            triggered(db, key, configuration(db)[key]['interval_minutes'], result)
            db.commit()
        if result.get('status') == 'queued':
            from services.sync_jobs import kick
            kick(db.get_bind())
        return result


def configure_schedule(key, interval_minutes, enabled, *, next_run_at=None):
    """Update just this source's timer; preserve all other next-run times."""
    if not scheduler.running:
        return
    from services.fetch_schedules import DEFINITIONS
    timer = DEFINITIONS[key][4]
    if scheduler.get_job(timer) is not None:
        scheduler.reschedule_job(timer, trigger=IntervalTrigger(minutes=interval_minutes))
        scheduler.modify_job(timer, next_run_time=(next_run_at or datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(minutes=interval_minutes)) if enabled else None)


def resume_sync_queue():
    """Recover ready work without starting an idle or cooling-down worker."""
    from services.sync_jobs import has_runnable_work, kick
    from database import SessionLocal
    with SessionLocal() as db:
        if has_runnable_work(db):
            kick(db.get_bind())


def configure_scanner(enabled):
    """Pause disabled scanner polling; promptly resume after its setting commits."""
    if not scheduler.running or scheduler.get_job('scan_queue_maintenance_job') is None:
        return
    scheduler.modify_job('scan_queue_maintenance_job', next_run_time=(
        datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(seconds=1)
        if enabled else None
    ))


def run_scan_queue_maintenance():
    """Recover and process enabled scans; filesystem cleanup runs hourly."""
    import asyncio

    from database import SessionLocal
    from services.scanner_availability import is_enabled
    from services.scan_queue import drain_scan_queue, recover_expired_leases

    db = SessionLocal()
    try:
        if not is_enabled(db):
            return
        recovered = recover_expired_leases(db)
        if recovered:
            logger.info('Scan queue recovered %s interrupted lease(s)', recovered)
    except Exception:
        db.rollback()
        logger.exception('Scan queue recovery failed')
    finally:
        db.close()

    try:
        asyncio.run(drain_scan_queue(max_items=50))
    except Exception:
        logger.exception("Scan queue processing failed")


def run_background_cleanup():
    """Expire shared carts/scans and clean local upload/quota files hourly."""
    from database import SessionLocal
    from services.gemini_rate_limit import purge_stale_quota_states
    from services.provider_rate_limit import purge_stale_provider_limit_states
    from services.scan_queue import purge_expired_scan_jobs
    from services.scan_storage import purge_orphaned_scan_directories
    from services.shopping_cart import purge_expired
    from services.catalogue_export_jobs import cleanup as cleanup_catalogue_exports

    db = SessionLocal()
    try:
        purge_expired(db)
        cleanup_catalogue_exports(db.get_bind())
        removed = purge_expired_scan_jobs(db)
        orphans = purge_orphaned_scan_directories(db)
        stale_quotas = purge_stale_quota_states()
        stale_provider_limits = purge_stale_provider_limit_states()
        if removed or orphans or stale_quotas or stale_provider_limits:
            logger.info(
                "Background cleanup expired %s scan job(s), "
                "removed %s orphaned upload directory/directories, and purged %s "
                "inactive Gemini quota state(s) and %s provider limit state(s)",
                removed,
                orphans,
                stale_quotas,
                stale_provider_limits,
            )
    except Exception:
        db.rollback()
        logger.exception("Background data cleanup failed")
    finally:
        db.close()


def run_pokedex_metadata_backfill():
    """Legacy startup hook now uses small, coordinated metadata batches."""
    return run_metadata_sync()


# Keep legacy alias
def run_sync():
    """Legacy alias for run_full_sync."""
    run_full_sync()


def start_scheduler():
    """Start independent data-source schedules and lightweight queue recovery."""
    if not scheduler.running:
        now_utc = datetime.datetime.now(datetime.timezone.utc)

        # Only run full sync immediately on first boot if DB has no cards
        from database import SessionLocal
        from models import Card
        from services.fetch_schedules import configuration
        from services.fetch_schedule_state import prepare
        from services.scanner_availability import is_enabled
        with SessionLocal() as db:
            needs_initial_sync = db.query(Card).count() == 0
            schedules = configuration(db)
            scanner_enabled = is_enabled(db)
            deadlines = {key: prepare(db, key, value['interval_minutes'], now=now_utc,
                                      immediate=key == 'catalogue' and needs_initial_sync) for key, value in schedules.items()}
            db.commit()
        callbacks = {"catalogue": run_full_sync, "discovery": run_catalogue_discovery, "prices": run_price_sync,
                     "pricecharting_raw": run_pricecharting_raw_sync,
                     "graded_prices": run_graded_price_sync, "metadata": run_metadata_sync,
                     "images": run_image_sync, "variant_images": run_variant_image_sync,
                     "shop_offers": run_shop_offers_sync}
        for key, value in schedules.items():
            first = max(now_utc, deadlines[key])
            scheduler.add_job(callbacks[key], trigger=IntervalTrigger(minutes=value["interval_minutes"], start_date=first),
                              id=value["timer_id"], name=value["label"], replace_existing=True,
                              next_run_time=first if value["enabled"] else None, coalesce=True, misfire_grace_time=None)

        scheduler.add_job(
            run_scan_queue_maintenance,
            trigger=IntervalTrigger(minutes=_QUEUE_RECOVERY_MINUTES),
            id="scan_queue_maintenance_job",
            name="Scan queue recovery",
            replace_existing=True,
            next_run_time=now_utc + datetime.timedelta(seconds=45) if scanner_enabled else None,
            misfire_grace_time=_SCAN_QUEUE_MISFIRE_GRACE_SECONDS,
            coalesce=True,
        )

        scheduler.add_job(resume_sync_queue, trigger=IntervalTrigger(minutes=_QUEUE_RECOVERY_MINUTES), id="sync_queue_job",
                          name='Sync queue recovery', replace_existing=True,
                          next_run_time=now_utc + datetime.timedelta(seconds=5), coalesce=True)
        scheduler.add_job(run_background_cleanup, trigger=IntervalTrigger(hours=_CLEANUP_INTERVAL_HOURS),
                          id='background_cleanup_job', name='Background data cleanup', replace_existing=True,
                          next_run_time=now_utc + datetime.timedelta(hours=_CLEANUP_INTERVAL_HOURS), coalesce=True)

        scheduler.start()
        logger.info("Fetching schedules loaded: %s", {key: {"minutes": value["interval_minutes"], "enabled": value["enabled"]} for key, value in schedules.items()})
    else:
        logger.info("Scheduler already running")


def stop_scheduler():
    """Stop the background scheduler."""
    if scheduler.running:
        scheduler.shutdown()
        logger.info("Scheduler stopped")


def reschedule_full_sync(interval_days: int):
    """Reschedule the full sync job with a new interval."""
    if scheduler.running:
        scheduler.reschedule_job(
            "full_sync_job",
            trigger=IntervalTrigger(days=interval_days),
        )
        logger.info(f"Full sync rescheduled to every {interval_days} days")


def reschedule_price_sync(interval_minutes: int):
    """Reschedule the price sync job with a new interval."""
    if scheduler.running:
        scheduler.reschedule_job(
            "price_sync_job",
            trigger=IntervalTrigger(minutes=interval_minutes),
        )
        logger.info(f"Price sync rescheduled to every {interval_minutes} minutes")
