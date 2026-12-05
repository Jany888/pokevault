import datetime
import logging
import unittest
from unittest.mock import AsyncMock, MagicMock, patch

try:
    from services.scheduler import run_background_cleanup, run_scan_queue_maintenance
    from services import provider_rate_limit

    DEPS_AVAILABLE = True
except ModuleNotFoundError:
    DEPS_AVAILABLE = False


@unittest.skipUnless(DEPS_AVAILABLE, "Scheduler dependencies are not installed")
class ScanQueueSchedulerTests(unittest.TestCase):
    def test_scan_recovery_processes_enabled_queue_without_expensive_cleanup(self):
        db = MagicMock()
        drain = AsyncMock(return_value=0)

        with patch("database.SessionLocal", return_value=db), \
                patch('services.scanner_availability.is_enabled', return_value=True), \
                patch("services.scan_queue.recover_expired_leases", return_value=0), \
                patch("services.scan_queue.purge_expired_scan_jobs") as cleanup, \
                patch("services.scan_queue.drain_scan_queue", new=drain):
            run_scan_queue_maintenance()

        cleanup.assert_not_called()
        drain.assert_awaited_once_with(max_items=50)
        db.close.assert_called_once_with()

    def test_disabled_scanner_recovery_never_claims_or_processes_jobs(self):
        db = MagicMock()
        with patch('database.SessionLocal', return_value=db), \
             patch('services.scanner_availability.is_enabled', return_value=False), \
             patch('services.scan_queue.recover_expired_leases') as recover, \
             patch('services.scan_queue.drain_scan_queue', new=AsyncMock()) as drain:
            run_scan_queue_maintenance()
        recover.assert_not_called()
        drain.assert_not_awaited()
        db.close.assert_called_once_with()

    def test_hourly_cleanup_keeps_expiry_and_quota_cleanup_without_processing_scans(self):
        db = MagicMock()
        with patch('database.SessionLocal', return_value=db), \
             patch('services.shopping_cart.purge_expired') as carts, \
             patch('services.scan_queue.purge_expired_scan_jobs', return_value=0) as scans, \
             patch('services.scan_storage.purge_orphaned_scan_directories', return_value=0) as orphans, \
             patch('services.gemini_rate_limit.purge_stale_quota_states', return_value=0) as quotas, \
             patch.object(provider_rate_limit, 'purge_stale_provider_limit_states', return_value=0) as limits, \
             patch('services.scan_queue.drain_scan_queue', new=AsyncMock()) as drain:
            run_background_cleanup()
        carts.assert_called_once_with(db)
        scans.assert_called_once_with(db)
        orphans.assert_called_once_with(db)
        quotas.assert_called_once_with()
        limits.assert_called_once_with()
        drain.assert_not_awaited()
        db.close.assert_called_once_with()

    def test_idle_job_messages_are_debug_only_but_source_runs_and_failures_remain_visible(self):
        from services.scheduler import _MaintenanceLogFilter
        check = _MaintenanceLogFilter()
        for name in ('Scan queue recovery', 'Sync queue recovery', 'Background data cleanup'):
            for message in (f'Running job "{name} (trigger: interval[0:05:00])"', f'Job "{name} (trigger: interval[0:05:00])" executed successfully'):
                record = logging.LogRecord('apscheduler.executors.default', logging.INFO, '', 0, message, (), None)
                with patch('services.debug_logging.is_debug_logging_enabled', return_value=False):
                    self.assertFalse(check.filter(record))
                with patch('services.debug_logging.is_debug_logging_enabled', return_value=True):
                    self.assertTrue(check.filter(record))
                record.levelno = logging.WARNING
                self.assertTrue(check.filter(record))
        record = logging.LogRecord('apscheduler.executors.default', logging.INFO, '', 0, 'Running job "Regular card prices (trigger: interval[0:30:00])"', (), None)
        self.assertTrue(check.filter(record))


@unittest.skipUnless(DEPS_AVAILABLE, 'Scheduler dependencies are not installed')
class RecoveryTimerTests(unittest.TestCase):
    def setUp(self):
        from apscheduler.schedulers.background import BackgroundScheduler
        from sqlalchemy import create_engine
        from sqlalchemy.orm import sessionmaker
        from sqlalchemy.pool import StaticPool
        from database import Base
        from models import Card, Setting
        from services import scheduler
        self.module = scheduler
        self.engine = create_engine('sqlite://', connect_args={'check_same_thread': False}, poolclass=StaticPool)
        Base.metadata.create_all(self.engine)
        self.sessions = sessionmaker(bind=self.engine)
        with self.sessions() as db:
            db.add_all([Card(id='existing_en', name='Pikachu'), Setting(key='price_sync_interval_minutes', value='120')])
            db.commit()
        self.timer = BackgroundScheduler()
        self.patches = [patch.object(scheduler, 'scheduler', self.timer), patch('database.SessionLocal', self.sessions)]
        for item in self.patches:
            item.start()
        scheduler.start_scheduler()
        self.timer.pause()

    def tearDown(self):
        self.timer.shutdown()
        for item in reversed(self.patches):
            item.stop()
        self.engine.dispose()

    def test_recovery_is_five_minutes_cleanup_is_hourly_and_sources_keep_their_intervals(self):
        self.assertEqual(self.timer.get_job('sync_queue_job').trigger.interval.total_seconds(), 300)
        self.assertEqual(self.timer.get_job('scan_queue_maintenance_job').trigger.interval.total_seconds(), 300)
        self.assertIsNone(self.timer.get_job('scan_queue_maintenance_job').next_run_time)
        self.assertEqual(self.timer.get_job('background_cleanup_job').trigger.interval.total_seconds(), 3600)
        self.assertEqual(self.timer.get_job('price_sync_job').trigger.interval.total_seconds(), 7200)
        self.assertEqual(self.timer.get_job('catalogue_discovery_job').trigger.interval.total_seconds(), 86400)
        self.assertEqual(self.timer.get_job('full_sync_job').trigger.interval.total_seconds(), 5 * 86400)

    def test_enabling_and_disabling_scanner_changes_only_its_recovery_job(self):
        price_next = self.timer.get_job('price_sync_job').next_run_time
        self.module.configure_scanner(True)
        next_run = self.timer.get_job('scan_queue_maintenance_job').next_run_time
        self.assertLess(abs((next_run - datetime.datetime.now(datetime.timezone.utc)).total_seconds()), 3)
        self.module.configure_scanner(False)
        self.assertIsNone(self.timer.get_job('scan_queue_maintenance_job').next_run_time)
        self.assertEqual(self.timer.get_job('price_sync_job').next_run_time, price_next)


if __name__ == "__main__":
    unittest.main()
