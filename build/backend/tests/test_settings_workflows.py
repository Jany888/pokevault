import csv
import io
import json
import logging
import sqlite3
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

from sqlalchemy.orm import sessionmaker
from sqlalchemy.exc import IntegrityError
from api import backup as backup_api
from api.catalogue_transfer import router as catalogue_router
from api.export import router as export_router
from api.settings import router as settings_router
from api.variant_artwork import router as artwork_router
from database import Base
from models import Binder, Card, CardVariant, ChecklistEntry, ImageCache, Setting, User, UserSetting
from services import artwork_history, catalogue_transfer, variant_artwork_store
from services.card_image_overrides import get_override, image_key, save_override
from services.debug_logging import RedactingFormatter
from services.sqlite_database import create_sqlite_engine, initialize_schema, pending_restore_path, validate_snapshot
from test_card_image_overrides import image_bytes
import test_pricecharting_prices as fixtures


class SettingsWorkflowTests(unittest.TestCase):
    cache = fixtures.PriceChartingTests.cache

    def setUp(self):
        fixtures.PriceChartingTests.setUp(self)
        for router, prefix in [(catalogue_router, '/api/catalogue-transfer'), (export_router, '/api/export'), (settings_router, '/api/settings'), (artwork_router, '/api/variant-artwork'), (backup_api.router, '/api/backup')]:
            self.client.app.include_router(router, prefix=prefix)
        self.path = Path(self.temp.name) / 'catalogue.sqlite3'

    def tearDown(self):
        fixtures.PriceChartingTests.tearDown(self)

    def prepare_personal_data(self):
        self.db.add_all([Card(id='private_custom', name='Secret custom card', is_custom=True, custom_owner_id=self.owner.id, lang='en'),
                         UserSetting(user_id=self.owner.id, key='pokedex:en:grouped:38', value='private progress'),
                         Setting(key='contact_info', value='private email'), Setting(key='admin_cart:1', value='private cart'),
                         ImageCache(image_key='uploaded-list-cover:1', data=b'PRIVATE COVER', content_type='image/png'),
                         ImageCache(image_key='product:custom:secret', data=b'PRIVATE PRODUCT', content_type='image/png')])
        binder = Binder(name='Private binder', user_id=self.owner.id, binder_type='binder')
        binder.checklist_entries.append(ChecklistEntry(variant=self.reverse, required_quantity=2, owned_quantity=1))
        self.db.add(binder)
        self.db.add(CardVariant(card_id=self.card.id, name='My private variation', normalized_name='private', is_custom=True, price_override=123))
        self.db.add(ImageCache(image_key=f'card:{self.card.id}:small:hash', data=b'SOURCE IMAGE', content_type='image/png'))
        variant_artwork_store.save_image(self.db, self.reverse, b'REVERSE IMAGE', 'image/png')
        save_override(self.db, self.card.id, b'MY CORRECTION', 'image/png', self.reverse.id)
        self.db.commit()

    def test_catalogue_export_is_allowlisted_and_never_contains_personal_data(self):
        self.prepare_personal_data()
        before = self.db.query(ChecklistEntry).count()
        catalogue_transfer.export_catalogue(self.engine, self.path)
        with closing(sqlite3.connect(self.path)) as source:
            self.assertEqual({row[0] for row in source.execute("SELECT name FROM sqlite_master WHERE type='table'")}, {'catalogue_manifest', 'catalogue_history', 'sets', 'cards', 'card_variants', 'price_history', 'image_cache'})
            self.assertEqual(source.execute('SELECT COUNT(*) FROM cards').fetchone()[0], 1)
            self.assertEqual(source.execute('SELECT COUNT(*) FROM card_variants WHERE is_custom=1').fetchone()[0], 0)
            self.assertEqual(source.execute('SELECT COUNT(*) FROM image_cache').fetchone()[0], 2)
            self.assertEqual(source.execute('SELECT custom_owner_id,custom_image_url FROM cards').fetchone(), (None, None))
        payload = self.path.read_bytes()
        for private in [b'Private binder', b'Secret custom card', b'private email', b'private progress', b'PRIVATE COVER', b'MY CORRECTION', b'PRIVATE PRODUCT', b'private cart', b'My private variation']:
            self.assertNotIn(private, payload)
        self.assertEqual(self.db.query(ChecklistEntry).count(), before)

    def test_catalogue_merge_remaps_variant_images_and_preserves_receiver_lists_and_prices(self):
        self.prepare_personal_data()
        catalogue_transfer.export_catalogue(self.engine, self.path, include_uploads=True)
        target = create_sqlite_engine('sqlite:///' + (Path(self.temp.name) / 'receiver.sqlite3').as_posix())
        initialize_schema(target, Base.metadata)
        try:
            with sessionmaker(bind=target)() as receiver:
                owner = User(username='receiver', hashed_password='own hash', role='admin', is_active=True)
                receiver.add(owner); receiver.flush()
                existing = Card(id=self.card.id, name='Existing corrected name', lang='en', is_custom=False, price_tcg_normal_market=7)
                receiver.add_all([existing, Card(id='local_custom', name='Local card', is_custom=True, custom_owner_id=owner.id)])
                receiver.flush()
                # Reserve different IDs before importing the source's official variants.
                receiver.add(CardVariant(id=700, card_id='local_custom', name='Local', normalized_name='local', is_custom=True))
                receiver.add(Binder(name='Receiver binder', user_id=owner.id, binder_type='binder'))
                receiver.add(UserSetting(user_id=owner.id, key='pokedex:en:grouped:38', value='keep my progress'))
                receiver.commit()
                result = catalogue_transfer.import_catalogue(receiver, self.path)
                self.assertEqual(result['cards'], 0)
                receiver.expire_all()
                self.assertEqual(receiver.get(Card, self.card.id).name, 'Existing corrected name')
                self.assertEqual(receiver.get(Card, self.card.id).price_tcg_normal_market, 7)
                self.assertEqual(receiver.query(Binder).one().name, 'Receiver binder')
                self.assertEqual(receiver.query(UserSetting).one().value, 'keep my progress')
                variant = receiver.query(CardVariant).filter_by(card_id=self.card.id, normalized_name=self.reverse.normalized_name).one()
                self.assertNotEqual(variant.id, self.reverse.id)
                self.assertEqual(get_override(receiver, self.card.id, variant.id).data, b'MY CORRECTION')
                self.assertEqual(variant_artwork_store.get_image(receiver, self.card.id, variant.id).data, b'REVERSE IMAGE')
                again = catalogue_transfer.import_catalogue(receiver, self.path)
                self.assertTrue(all(value == 0 for value in again.values()))
        finally:
            target.dispose()

    def test_catalogue_download_and_multipart_import_work_through_the_admin_api(self):
        self.prepare_personal_data()
        exported = self.client.get('/api/catalogue-transfer/download', headers=self.headers)
        self.assertEqual(exported.status_code, 200, exported.text[:200])
        self.assertEqual(exported.headers['cache-control'], 'no-store')
        self.assertNotIn(b'Private binder', exported.content)
        imported = self.client.post('/api/catalogue-transfer/import?enable_languages=false', headers=self.headers, files={'file': ('pokevault-catalogue.sqlite3', exported.content, 'application/vnd.sqlite3')})
        self.assertEqual(imported.status_code, 200, imported.text)
        self.assertEqual(imported.json()['imported']['cards'], 0)
        self.assertEqual(self.db.query(ChecklistEntry).one().owned_quantity, 1)

    def test_catalogue_import_rejects_full_backups_and_rolls_back_invalid_data(self):
        self.prepare_personal_data()
        catalogue_transfer.export_catalogue(self.engine, self.path)
        with closing(sqlite3.connect(self.path)) as source:
            source.execute('CREATE TABLE users (name)'); source.commit()
        with self.assertRaises(ValueError):
            catalogue_transfer.import_catalogue(self.db, self.path)
        self.assertEqual(self.db.query(Binder).one().name, 'Private binder')
        self.assertEqual(self.client.get('/api/catalogue-transfer/download').status_code, 401)
        self.assertEqual(self.client.post('/api/catalogue-transfer/import', files={'file': ('seed.sqlite3', b'bad')}).status_code, 401)
        invalid = self.client.post('/api/catalogue-transfer/import', files={'file': ('seed.sqlite3', b'bad')}, headers=self.headers)
        self.assertEqual(invalid.status_code, 400, invalid.text)

    def test_fresh_catalogue_import_includes_raw_history_and_failure_is_atomic(self):
        from services.collector_prices import history_key
        self.prepare_personal_data()
        self.db.add(Setting(key=history_key(self.card.id, self.reverse.normalized_name), value=json.dumps({'card_id': self.card.id, 'variant_key': self.reverse.normalized_name, 'points': [{'date': '2026-01-01', 'usd': 12, 'origin': 'TCGCollector sync'}]})))
        self.db.commit()
        catalogue_transfer.export_catalogue(self.engine, self.path, include_images=False)
        target = create_sqlite_engine('sqlite:///' + (Path(self.temp.name) / 'fresh.sqlite3').as_posix())
        initialize_schema(target, Base.metadata)
        try:
            with sessionmaker(bind=target)() as receiver:
                result = catalogue_transfer.import_catalogue(receiver, self.path)
                self.assertEqual(result['cards'], 1)
                self.assertEqual(result['catalogue_history'], 1)
                self.assertEqual(result['image_cache'], 0)
                self.assertEqual(receiver.query(Binder).count(), 0)
                self.assertEqual(receiver.query(User).count(), 0)
                self.assertEqual(receiver.query(UserSetting).count(), 0)
                self.assertEqual(json.loads(receiver.get(Setting, history_key(self.card.id, self.reverse.normalized_name)).value)['points'][0]['usd'], 12)
                with closing(sqlite3.connect(self.path)) as invalid:
                    invalid.execute("UPDATE sets SET id='new_bad_set_en'")
                    invalid.execute("UPDATE cards SET id='new_bad_card_en', name=NULL")
                    invalid.commit()
                with self.assertRaises((IntegrityError, ValueError)):
                    catalogue_transfer.import_catalogue(receiver, self.path)
                self.assertIsNone(receiver.get(fixtures.Set, 'new_bad_set_en'))
                self.assertEqual(receiver.query(Card).count(), 1)
        finally:
            target.dispose()

    def test_dismiss_upload_anywhere_and_undo_restore_artwork_and_queue_status(self):
        variant_artwork_store.save_record(self.db, self.reverse, 'review', 'Needs verification')
        self.db.commit()
        path = f'/api/variant-artwork/reviews/{self.reverse.id}'
        response = self.client.put(path, json={'action': 'dismiss'}, headers=self.headers)
        self.assertEqual(response.status_code, 200, response.text)
        history = self.client.get('/api/variant-artwork/history', headers=self.headers).json()['items']
        self.assertEqual(len(history), 1)
        self.assertEqual(self.client.post('/api/variant-artwork/history/' + history[0]['id'] + '/restore', headers=self.headers).status_code, 200)
        self.assertEqual(self.client.get('/api/variant-artwork/reviews', headers=self.headers).json()['total'], 1)
        def upload(color):
            return self.client.put(f'/api/checklists/cards/{self.card.id}/image', params={'variant_key': self.reverse.normalized_name}, files={'file': ('fixed.png', image_bytes(color), 'image/png')}, headers=self.headers)
        self.assertEqual(upload('red').status_code, 200)
        self.assertEqual(self.client.get('/api/variant-artwork/reviews', headers=self.headers).json()['total'], 0)
        with self.sessions() as db:
            red = get_override(db, self.card.id, self.reverse.id).data
        self.assertEqual(upload('blue').status_code, 200)
        latest = self.client.get('/api/variant-artwork/history', headers=self.headers).json()['items'][0]
        self.assertEqual(latest['action'], 'Upload corrected image')
        preview = '/api/variant-artwork/history/' + latest['id'] + '/image/manual'
        self.assertEqual(self.client.get(preview, headers=self.headers).content, red)
        self.assertEqual(self.client.get(preview).status_code, 401)
        self.assertEqual(self.client.post('/api/variant-artwork/history/' + latest['id'] + '/restore', headers=self.headers).status_code, 200)
        with self.sessions() as db:
            self.assertEqual(get_override(db, self.card.id, self.reverse.id).data, red)
            self.assertEqual(variant_artwork_store.record(db, self.reverse.id)['status'], 'manual')
        self.assertEqual(self.client.get('/api/variant-artwork/history').status_code, 401)

    def test_base_image_upload_resolves_all_existing_variant_reviews(self):
        for variant in self.card.checklist_variants:
            variant_artwork_store.save_record(self.db, variant, 'review', 'Check image')
        self.db.commit()
        response = self.client.put(f'/api/checklists/cards/{self.card.id}/image', files={'file': ('fixed.png', image_bytes('red'), 'image/png')}, headers=self.headers)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(self.client.get('/api/variant-artwork/reviews', headers=self.headers).json()['total'], 0)
        self.assertEqual(self.client.get('/api/variant-artwork/reviews?status=manual', headers=self.headers).json()['total'], 2)

    def test_cache_clear_removes_only_regenerable_images(self):
        self.prepare_personal_data()
        with patch('services.pokedex_images.CACHE_ROOT', Path(self.temp.name) / 'pokemon'):
            response = self.client.post('/api/backup/clear-image-cache', headers=self.headers)
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()['deleted'], 2)  # source card and product thumbnail
        self.assertEqual(response.headers['clear-site-data'], '"cache"')
        with self.sessions() as db:
            self.assertIsNotNone(get_override(db, self.card.id, self.reverse.id))
            self.assertIsNotNone(variant_artwork_store.get_image(db, self.card.id, self.reverse.id))
            self.assertIsNotNone(db.query(ImageCache).filter_by(image_key='uploaded-list-cover:1').first())
            self.assertTrue(db.query(Setting).filter(Setting.key.startswith(artwork_history.PREFIX)).count())

    def test_csv_exports_active_lists_and_missing_counts_and_guards_spreadsheet_formulas(self):
        self.prepare_personal_data()
        self.db.query(Binder).update({'name': '=UNSAFE()'})
        self.db.commit()
        response = self.client.get('/api/export/checklists.csv', headers=self.headers)
        self.assertEqual(response.status_code, 200, response.text)
        rows = list(csv.DictReader(io.StringIO(response.content.decode('utf-8-sig'))))
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]['List'], "'=UNSAFE()")
        self.assertEqual(rows[0]['Required copies'], '2')
        self.assertEqual(rows[0]['Owned copies'], '1')
        self.assertEqual(rows[0]['Missing copies'], '1')
        self.assertEqual(rows[0]['Currency'], 'USD')
        self.assertIn('EUR unit price', rows[0])

    def test_contacts_validate_and_never_expose_hidden_options(self):
        body = {'email': {'value': 'private@example.com', 'visible': False}, 'discord': {'value': 'trainer.name', 'visible': True}, 'instagram': {'value': 'https://www.instagram.com/trainer/', 'visible': True}}
        self.assertEqual(self.client.put('/api/settings/contacts', json=body).status_code, 401)
        saved = self.client.put('/api/settings/contacts', json=body, headers=self.headers)
        self.assertEqual(saved.status_code, 200, saved.text)
        public = self.client.get('/api/settings/public-contacts')
        self.assertNotIn('private@example.com', public.text)
        self.assertEqual(public.headers['cache-control'], 'no-store')
        self.assertEqual([row['kind'] for row in public.json()['contacts']], ['discord', 'instagram'])
        self.assertEqual(public.json()['contacts'][1]['href'], 'https://www.instagram.com/trainer/')
        self.assertEqual(self.client.get('/api/settings/contacts').status_code, 401)
        for bad in ['javascript:alert(1)', 'https://evil.test/account']:
            body['instagram']['value'] = bad
            self.assertEqual(self.client.put('/api/settings/contacts', json=body, headers=self.headers).status_code, 422)
        body['instagram'] = {'value': 'trainer', 'visible': False}
        body['discord']['visible'] = False
        self.client.put('/api/settings/contacts', json=body, headers=self.headers)
        self.assertEqual(self.client.get('/api/settings/public-contacts').json(), {'contacts': []})

    def test_backup_download_and_restore_keep_live_database_untouched_until_restart(self):
        self.prepare_personal_data()
        with patch.object(backup_api, 'engine', self.engine), patch.object(backup_api, 'BACKUP_DIR', self.temp.name):
            response = self.client.get('/api/backup/download', headers=self.headers)
            self.assertEqual(response.status_code, 200)
            copy = Path(self.temp.name) / 'downloaded.sqlite3'
            copy.write_bytes(response.content)
            validate_snapshot(copy, Base.metadata)
            restored = self.client.post('/api/backup/restore', headers=self.headers, files={'file': ('backup.sqlite3', response.content)})
            self.assertEqual(restored.status_code, 200, restored.text)
            self.assertTrue(restored.json()['restart_required'])
            self.assertTrue(pending_restore_path(self.engine).is_file())
            self.assertEqual(self.db.query(Binder).one().name, 'Private binder')
            self.assertEqual(self.client.post('/api/backup/restore', headers=self.headers, files={'file': ('bad.sqlite3', b'bad')}).status_code, 400)
            self.assertTrue(pending_restore_path(self.engine).is_file())

    def test_debug_events_are_admin_only_and_credentials_are_redacted(self):
        self.assertEqual(self.client.post('/api/settings/debug-event', json={'feature': 'proxy', 'status': 'completed', 'count': 2}).status_code, 401)
        with patch('services.debug_logging.is_debug_logging_enabled', return_value=True), self.assertLogs('api.settings', level='DEBUG') as captured:
            self.assertEqual(self.client.post('/api/settings/debug-event', headers=self.headers, json={'feature': 'proxy', 'status': 'completed', 'count': 2}).status_code, 200)
        self.assertIn('feature=proxy status=completed count=2', captured.output[0])
        self.assertEqual(self.client.post('/api/settings/debug-event', headers=self.headers, json={'feature': 'proxy', 'status': 'completed', 'password': 'secret'}).status_code, 422)
        record = logging.LogRecord('test', logging.DEBUG, '', 1, 'authorization: Bearer secret-token ?key=secret-value', (), None)
        rendered = RedactingFormatter('%(message)s').format(record)
        self.assertNotIn('secret-token', rendered)
        self.assertNotIn('secret-value', rendered)

    def test_debug_file_toggle_captures_application_features_and_filters_sdk_bodies(self):
        from services import debug_logging
        log = Path(self.temp.name) / 'debug.log'
        with patch.object(debug_logging, 'DEBUG_LOG_PATH', log):
            try:
                debug_logging.configure_debug_logging(True)
                logging.getLogger('api.settings').debug('Feature request: catalogue transfer completed')
                logging.getLogger('services.sync_jobs').debug('Sync progress current=4 total=10')
                logging.getLogger('api.settings').debug('authorization: Bearer secret-token')
                logging.getLogger('httpx').debug('PROVIDER_REQUEST_BODY_MUST_NOT_APPEAR')
            finally:
                debug_logging.configure_debug_logging(False)
        content = log.read_text(encoding='utf-8')
        self.assertIn('catalogue transfer completed', content)
        self.assertIn('Sync progress current=4 total=10', content)
        self.assertNotIn('secret-token', content)
        self.assertNotIn('PROVIDER_REQUEST_BODY_MUST_NOT_APPEAR', content)
        self.assertFalse(debug_logging.is_debug_logging_enabled())
        self.assertTrue(self.engine.hide_parameters)
