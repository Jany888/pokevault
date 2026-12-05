import datetime as dt
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch
from types import SimpleNamespace

from apscheduler.schedulers.background import BackgroundScheduler
from apscheduler.triggers.interval import IntervalTrigger
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.orm import sessionmaker

from api.auth import get_current_user
from api.sync import router
from database import Base, get_db
from models import Card, Setting, SyncLog, User
from services import fetch_schedules as schedules, sync_jobs
from services import scheduler as timers
from services.pricecharting_prices import cache_age
from services import fetch_schedule_state as runtime
from services.sqlite_database import create_sqlite_engine, initialize_schema


class FetchScheduleTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.engine = create_sqlite_engine(f'sqlite:///{(Path(self.directory.name) / "existing.sqlite3").as_posix()}')
        initialize_schema(self.engine, Base.metadata)
        self.sessions = sessionmaker(bind=self.engine)
        self.db = self.sessions()
        self.admin = User(username='admin', hashed_password='unused', role='admin', is_active=True)
        self.db.add_all([self.admin, Setting(key='price_sync_interval_minutes', value='1440'), Setting(key='full_sync_interval_days', value='5'), Setting(key='tcgdex_sync_languages', value='en')])
        self.db.commit()
        self.timer = BackgroundScheduler()
        self.timer_patch = patch.object(timers, 'scheduler', self.timer)
        self.timer_patch.start()
        app = FastAPI()
        app.include_router(router, prefix='/api/sync')
        app.dependency_overrides[get_db] = lambda: self.db
        app.dependency_overrides[get_current_user] = lambda: self.admin
        self.client = TestClient(app)
        self.kick = patch.object(sync_jobs, 'kick')
        self.kick.start()

    def tearDown(self):
        if self.timer.running:
            self.timer.shutdown()
        self.kick.stop()
        self.client.close()
        self.timer_patch.stop()
        self.db.close()
        self.engine.dispose()
        self.directory.cleanup()

    def boot_at(self, now):
        if self.timer.running:
            self.timer.shutdown()
        self.timer_patch.stop()
        self.timer = BackgroundScheduler()
        self.timer_patch = patch.object(timers, 'scheduler', self.timer)
        self.timer_patch.start()
        clock = SimpleNamespace(datetime=Mock(wraps=dt.datetime), timedelta=dt.timedelta, timezone=dt.timezone)
        clock.datetime.now.return_value = now
        start = self.timer.start
        with patch('database.SessionLocal', self.sessions), patch.object(timers, 'datetime', clock), patch.object(self.timer, 'start', side_effect=lambda: start(paused=True)):
            timers.start_scheduler()

    def test_daily_deadlines_survive_repeated_restarts_and_overdue_jobs_catch_up_once(self):
        first = dt.datetime(2030, 1, 1, tzinfo=dt.timezone.utc)
        self.boot_at(first)
        expected = first + dt.timedelta(days=1)
        for hours in [2, 18, 23]:
            self.boot_at(first + dt.timedelta(hours=hours))
            self.assertEqual(self.timer.get_job('price_sync_job').next_run_time, expected)
            self.assertEqual(self.timer.get_job('graded_price_sync_job').next_run_time, expected)
        overdue = first + dt.timedelta(days=2)
        self.boot_at(overdue)
        self.assertEqual(self.timer.get_job('price_sync_job').next_run_time, overdue)
        self.assertTrue(self.timer.get_job('price_sync_job').coalesce)
        self.assertIsNone(self.timer.get_job('price_sync_job').misfire_grace_time)
        runtime.triggered(self.db, 'prices', 1440, {'status': 'queued', 'job_id': 'existing'}, now=overdue)
        self.db.commit()
        self.boot_at(overdue + dt.timedelta(hours=2))
        self.assertEqual(self.timer.get_job('price_sync_job').next_run_time, overdue + dt.timedelta(days=1))

    def test_upgrade_recovers_stale_price_deadlines_from_existing_success_data(self):
        old = dt.datetime(2026, 11, 22, 8, 58)
        self.db.add_all([Card(id='existing_en', name='Pikachu', last_price_sync_success_at=old),
                         SyncLog(started_at=old, finished_at=old, status='success', sync_type='price'),
                         Setting(key='pc_price_product:cached', value='{"full_checked_at":"2026-11-22T08:58:00Z"}')])
        self.db.commit()
        now = dt.datetime(2030, 1, 1, tzinfo=dt.timezone.utc)
        self.boot_at(now)
        self.assertEqual(self.timer.get_job('price_sync_job').next_run_time, now)
        self.assertEqual(self.timer.get_job('graded_price_sync_job').next_run_time, now)
        self.assertEqual(self.db.query(Card).count(), 1)

    def test_timer_submission_persists_deadline_before_starting_work(self):
        before = dt.datetime.now(dt.timezone.utc)
        with patch('database.SessionLocal', self.sessions):
            result = timers.run_price_sync()
        self.db.expire_all()
        saved = runtime.read(self.db, 'prices')
        self.assertEqual(saved['last_result'], 'queued')
        self.assertEqual(saved['last_job_id'], result['job_id'])
        self.assertGreaterEqual(runtime.timestamp(saved['next_run_at']), before + dt.timedelta(days=1))
        after = saved['next_run_at']
        schedules.submit(self.db, 'prices', automatic=False)
        self.assertEqual(runtime.read(self.db, 'prices')['next_run_at'], after)

    def test_scheduled_graded_refresh_does_not_skip_a_day_at_the_cache_boundary(self):
        from services import pricecharting_prices as pc
        job = {'card_ids': ['existing_en'], 'graded_only': True, 'schedule_run': True,
               'created_at': '2026-11-30T08:00:00+00:00'}
        with patch.object(pc, 'update_prices', return_value=[]) as update, patch.object(pc.website, 'check_available'):
            pc.refresh_details_slice(self.db, job, lambda **values: None)
        self.assertEqual(update.call_args.kwargs['refresh'], job['created_at'])

    def test_legacy_intervals_are_preserved_and_discovery_defaults_to_24_hours(self):
        rows = schedules.configuration(self.db)
        self.assertEqual(rows['catalogue']['interval_minutes'], 7200)
        self.assertEqual(rows['prices']['interval_minutes'], 1440)
        self.assertEqual(rows['graded_prices']['interval_minutes'], 1440)
        self.assertEqual(rows['metadata']['interval_minutes'], 2)
        self.assertEqual(rows['discovery']['interval_minutes'], 1440)
        self.assertFalse(rows['variant_images']['enabled'])
        self.assertEqual(self.db.query(User).count(), 1)

    def test_saving_reschedules_only_its_own_live_timer_and_preserves_units(self):
        now = dt.datetime.now(dt.timezone.utc)
        for row in schedules.configuration(self.db).values():
            self.timer.add_job(lambda: None, trigger=IntervalTrigger(minutes=row['interval_minutes']), id=row['timer_id'], next_run_time=now + dt.timedelta(minutes=row['interval_minutes']))
        self.timer.start(paused=True)
        unchanged = self.timer.get_job('full_sync_job').next_run_time
        response = self.client.put('/api/sync/schedules/discovery', json={'unit': 'hours', 'amount': 24, 'enabled': True})
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(self.timer.get_job('catalogue_discovery_job').trigger.interval.total_seconds(), 86400)
        self.assertEqual(self.timer.get_job('full_sync_job').next_run_time, unchanged)
        row = next(row for row in response.json()['schedules'] if row['id'] == 'discovery')
        self.assertEqual((row['unit'], row['amount']), ('hours', 24))
        self.assertIsNotNone(row['next_run_at'])
        with self.sessions() as db:
            self.assertEqual(schedules.configuration(db)['discovery']['unit'], 'hours')

    def test_intervals_validate_units_bounds_and_admin_access(self):
        for body in ({'unit': 'hours', 'amount': 25, 'enabled': True}, {'unit': 'days', 'amount': 31, 'enabled': True},
                     {'unit': 'hours', 'amount': 0, 'enabled': True}, {'unit': 'minutes', 'amount': 1, 'enabled': True},
                     {'unit': 'hours', 'amount': True, 'enabled': True}, {'unit': 'hours', 'amount': 1, 'enabled': 'true'}):
            with self.subTest(body=body):
                self.assertEqual(self.client.put('/api/sync/schedules/discovery', json=body).status_code, 422)
        self.assertEqual(self.client.put('/api/sync/schedules/missing', json={'unit': 'hours', 'amount': 1, 'enabled': True}).status_code, 404)
        self.admin.role = 'trainer'
        self.assertEqual(self.client.get('/api/sync/schedules').status_code, 403)
        self.assertEqual(self.client.post('/api/sync/schedules/prices/run').status_code, 403)

    def test_run_now_works_when_disabled_without_changing_the_interval(self):
        schedules.save(self.db, 'discovery', 2880, False)
        self.assertEqual(schedules.submit(self.db, 'discovery', automatic=True), {'status': 'disabled'})
        result = self.client.post('/api/sync/schedules/discovery/run')
        self.assertEqual(result.status_code, 200, result.text)
        queued, = sync_jobs.state(self.db)['queue']
        self.assertEqual(queued['kind'], 'discovery')
        self.assertFalse(queued['automatic'])
        self.assertEqual(schedules.configuration(self.db)['discovery']['interval_minutes'], 2880)
        self.assertFalse(schedules.configuration(self.db)['discovery']['enabled'])

    def test_cancel_queued_job_keeps_its_schedule_and_other_sources(self):
        before = schedules.configuration(self.db)
        details = schedules.submit(self.db, 'metadata', automatic=True)
        prices = schedules.submit(self.db, 'prices', automatic=True)
        response = self.client.delete('/api/sync/jobs/' + details['job_id'])
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()['status'], 'cancelled')
        queued = self.client.get('/api/sync/status').json()['jobs']['queue']
        self.assertEqual([job['id'] for job in queued], [prices['job_id']])
        self.assertEqual(schedules.configuration(self.db), before)

    def test_cancel_active_job_exposes_stopping_state_without_erasing_its_progress(self):
        details = schedules.submit(self.db, 'metadata', automatic=True)
        def start(state):
            state['active'] = state['queue'].pop(0)
            state['active'].update(status='running', current=12, total=40)
        sync_jobs._change(self.engine, start)
        response = self.client.delete('/api/sync/jobs/' + details['job_id'])
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()['status'], 'cancelling')
        active = self.client.get('/api/sync/status').json()['jobs']['active']
        self.assertTrue(active['cancel_requested'])
        self.assertEqual((active['current'], active['total']), (12, 40))
        self.assertTrue(schedules.configuration(self.db)['metadata']['enabled'])

    def test_cancellation_requires_admin_authentication(self):
        job = schedules.submit(self.db, 'metadata')
        self.admin.role = 'trainer'
        self.assertEqual(self.client.delete('/api/sync/jobs/' + job['job_id']).status_code, 403)
        del self.client.app.dependency_overrides[get_current_user]
        self.assertEqual(self.client.delete('/api/sync/jobs/' + job['job_id']).status_code, 401)
        self.assertEqual(sync_jobs.state(self.db)['queue'][0]['id'], job['job_id'])

    def test_disabling_discovery_does_not_disable_full_catalogue_sync(self):
        sync_jobs.save_policy(self.db, {'discover_sets': False, 'automatic_metadata': True})
        self.assertFalse(schedules.configuration(self.db)['discovery']['enabled'])
        self.assertTrue(schedules.configuration(self.db)['catalogue']['enabled'])
        self.assertEqual(schedules.submit(self.db, 'catalogue', automatic=True)['status'], 'queued')

    def test_disabling_automatic_fetching_keeps_manual_jobs(self):
        schedules.submit(self.db, 'metadata', automatic=True)
        schedules.submit(self.db, 'metadata')
        schedules.save(self.db, 'metadata', 60, False)
        remaining, = sync_jobs.state(self.db)['queue']
        self.assertFalse(remaining['automatic'])

    def test_discovery_does_not_queue_prices_or_full_image_work(self):
        schedules.submit(self.db, 'discovery', automatic=True)
        with patch('services.sync_service.perform_full_sync', return_value={'status': 'success'}) as catalogue, \
             patch('services.catalogue_image_downloads.refresh_slice') as images, \
             patch('services.catalogue_price_sync.refresh_slice') as prices:
            sync_jobs.drain(self.engine)
        self.assertTrue(catalogue.call_args.kwargs['catalogue_only'])
        self.assertEqual(catalogue.call_args.kwargs['sync_type'], 'discovery')
        images.assert_not_called()
        prices.assert_not_called()
        self.assertEqual(sync_jobs.state(self.db)['queue'], [])

    def test_empty_metadata_pass_does_not_start_image_downloads(self):
        schedules.submit(self.db, 'metadata', automatic=True)
        with patch('services.catalogue_sync.refresh_slice', return_value={'more': False, 'image_card_ids': []}), \
             patch('services.catalogue_image_downloads.refresh_slice') as images:
            sync_jobs.drain(self.engine)
        images.assert_not_called()

    def test_new_image_links_queue_only_the_affected_cards(self):
        schedules.submit(self.db, 'metadata', automatic=True)
        with patch('services.catalogue_sync.refresh_slice', return_value={'more': False, 'image_card_ids': ['new_en']}), \
             patch('services.catalogue_image_downloads.refresh_slice', return_value={'more': False}) as images:
            sync_jobs.drain(self.engine)
        images.assert_called_once()
        self.assertEqual(images.call_args.args[1]['card_ids'], ['new_en'])

    def test_graded_cache_and_schedule_are_independent_from_regular_prices(self):
        schedules.save(self.db, 'graded_prices', 720, True)
        self.assertEqual(cache_age(self.db), dt.timedelta(hours=12))
        self.assertEqual(schedules.configuration(self.db)['prices']['interval_minutes'], 1440)
        response = self.client.post('/api/sync/reschedule-prices', json={'interval_minutes': 60})
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(schedules.configuration(self.db)['prices']['interval_minutes'], 60)
        self.assertEqual(cache_age(self.db), dt.timedelta(hours=12))

    def test_catalogue_only_sync_never_calls_the_legacy_price_step(self):
        from services.sync_service import perform_full_sync
        with patch('services.pokemon_api.get_all_sets', return_value=[]), \
             patch('services.sync_service._sync_set_card_catalogue', return_value={'sets_refreshed': 0, 'complete_sets_refreshed': 0, 'complete_sets_skipped': 0, 'image_card_ids': []}), \
             patch('services.sync_service._price_sync_plan', side_effect=AssertionError('Discovery must not fetch prices')), \
             patch('services.sync_service.take_portfolio_snapshot') as snapshot:
            result = perform_full_sync(self.db, catalogue_only=True, sync_type='discovery')
        self.assertEqual(result['status'], 'success')
        self.assertEqual(self.db.query(SyncLog).one().sync_type, 'discovery')
        snapshot.assert_not_called()

    def test_scheduled_regular_prices_do_not_queue_graded_guides(self):
        from services.catalogue_price_sync import refresh_slice
        with patch('services.catalogue_price_sync.queue_graded_prices') as graded, \
             patch('services.sync_service.take_portfolio_snapshot'), patch('services.sync_service.check_wishlist_alerts'):
            refresh_slice(self.db, {'created_at': dt.datetime.now(dt.timezone.utc).isoformat(), 'automatic': True}, lambda **values: None)
        graded.assert_not_called()
