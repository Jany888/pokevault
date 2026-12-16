import io
import sqlite3
import tempfile
import time
import unittest
from pathlib import Path
from contextlib import closing
from unittest.mock import patch
from fastapi import Depends, FastAPI
from fastapi.testclient import TestClient
from PIL import Image, ImageDraw
from api.auth import require_admin_api_access
from api.settings import router as settings_router
from api.catalogue_transfer import router as transfer_router
from database import Base, get_db
from models import Card, Set, Setting, User
from services.checklists import freeze_official_variants
from services.sqlite_database import create_sqlite_engine, initialize_schema
from services.auth import create_access_token
from services import catalogue_export_jobs as exports

class ScannerModeExportTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.engine = create_sqlite_engine('sqlite:///' + (Path(self.temp.name) / 'test.sqlite3').as_posix())
        initialize_schema(self.engine, Base.metadata)
        from sqlalchemy.orm import sessionmaker
        self.db = sessionmaker(bind=self.engine)()
        self.user = User(username='admin', role='admin', hashed_password='unused', is_active=True)
        self.card = Card(id='card_en', name='Ninetales', number='008', lang='en', set_id='set', images_large='https://example.test/card.png', variants_normal=True, variants_reverse=True, price_trend=4)
        freeze_official_variants(self.card)
        self.db.add_all([self.user, self.card, Set(id='set_en', name='Set', tcg_set_id='set', lang='en'), Setting(key='pricing_provider', value='legacy'), Setting(key='scanner_enabled', value='true')])
        self.db.commit()

    def tearDown(self):
        self.db.close()
        self.engine.dispose()
        self.temp.cleanup()

    def client(self):
        app = FastAPI(dependencies=[Depends(require_admin_api_access)])
        app.include_router(settings_router, prefix='/api/settings')
        app.include_router(transfer_router, prefix='/api/catalogue-transfer')
        from sqlalchemy.orm import sessionmaker
        def db():
            with sessionmaker(bind=self.engine)() as session: yield session
        app.dependency_overrides[get_db] = db
        return TestClient(app)

    def test_scanner_mode_is_admin_only_and_keeps_ai_credentials(self):
        from models import UserSetting
        self.db.add(UserSetting(user_id=self.user.id, key='gemini_api_key', value='private-example-key'))
        self.db.commit()
        headers = {'Authorization': 'Bearer ' + create_access_token({'sub': str(self.user.id), 'role': 'admin'})}
        with self.client() as client, patch('services.scheduler.configure_scanner'):
            self.assertEqual(client.get('/api/settings/scanner/mode').status_code, 401)
            self.assertEqual(client.post('/api/settings/scanner/image-hash/index').status_code, 401)
            for engine in ('ai', 'image_hash'):
                result = client.put('/api/settings/scanner/mode', headers=headers, json={'engine': engine, 'language': 'auto', 'minimum_match': 75})
                self.assertEqual(result.status_code, 200, result.text)
                body = result.json()
                self.assertEqual(body['engine'], engine)
                self.assertTrue(body['enabled'])
                self.assertEqual(body['minimum_match'], 75)
                self.assertEqual(body['recommended_minimum_match'], 75)
            self.db.expire_all()
            self.assertEqual(self.db.query(UserSetting).filter_by(key='gemini_api_key').one().value, 'private-example-key')
            self.assertEqual(client.put('/api/settings/scanner/mode', headers=headers, json={'engine': 'image_hash', 'minimum_match': 20}).status_code, 422)
            self.assertEqual(client.put('/api/settings/scanner/mode', headers=headers, json={'engine': 'ocr'}).status_code, 422)

    def test_image_hash_lab_endpoints_are_admin_only_and_return_diagnostics(self):
        from services import card_image_files, image_hash_scanner
        from services.catalogue_image_downloads import image_key as catalogue_image_key

        img = Image.new('RGB', (250, 350), (240, 230, 200))
        draw = ImageDraw.Draw(img)
        draw.rectangle([18, 36, 232, 180], fill=(210, 60, 40))
        draw.ellipse([50, 210, 190, 320], fill=(40, 90, 200))
        buf = io.BytesIO()
        img.save(buf, format='PNG')
        png_bytes = buf.getvalue()

        store = card_image_files.for_database(self.db)
        store.write(catalogue_image_key(self.card.id, 'large', self.card.images_large), png_bytes, 'image/png')
        image_hash_scanner.index_cards_now(self.db)

        headers = {'Authorization': 'Bearer ' + create_access_token({'sub': str(self.user.id), 'role': 'admin'})}
        with self.client() as client:
            self.assertEqual(client.get('/api/settings/scanner/image-hash/lab/latest').status_code, 401)
            self.assertEqual(
                client.post('/api/settings/scanner/image-hash/lab', files={'file': ('card.png', png_bytes, 'image/png')}).status_code,
                401,
            )

            res = client.post(
                '/api/settings/scanner/image-hash/lab',
                headers=headers,
                data={'expected_card_id': self.card.id, 'language': 'auto', 'minimum_match': '75', 'save_last': 'true'},
                files={'file': ('card.png', png_bytes, 'image/png')},
            )
            self.assertEqual(res.status_code, 200, res.text)
            payload = res.json()
            self.assertEqual(payload['schema_version'], 2)
            self.assertEqual(payload['expected_card']['card_id'], self.card.id)
            self.assertEqual(payload['expected_card']['rank'], 1)
            self.assertEqual(payload['candidates'][0]['id'], self.card.id)

            latest = client.get('/api/settings/scanner/image-hash/lab/latest', headers=headers)
            self.assertEqual(latest.status_code, 200, latest.text)
            self.assertEqual(latest.json()['report']['expected_card']['card_id'], self.card.id)

    def test_background_export_progress_and_owner_guard_deliver_a_valid_catalogue(self):
        job = exports.start(self.engine, self.user.id, include_images=False)
        self.assertIn(job['status'], {'queued', 'running'})
        end = time.monotonic() + 10
        while time.monotonic() < end:
            value = exports.status(self.engine, job['id'], self.user.id)
            if value['status'] in {'ready', 'failed'}: break
            time.sleep(.02)
        self.assertEqual(value['status'], 'ready', value)
        self.assertEqual(value['percent'], 100)
        with closing(sqlite3.connect(exports.root(self.engine) / (job['id'] + '.sqlite3'))) as connection:
            self.assertEqual(connection.execute('SELECT COUNT(*) FROM cards').fetchone()[0], 1)
            self.assertNotIn('users', {row[0] for row in connection.execute("SELECT name FROM sqlite_master WHERE type='table'")})
        headers = {'Authorization': 'Bearer ' + create_access_token({'sub': str(self.user.id), 'role': 'admin'})}
        with self.client() as client:
            path = '/api/catalogue-transfer/exports/' + job['id']
            self.assertEqual(client.get(path).status_code, 401)
            response = client.get(path + '/download', headers=headers)
            self.assertEqual(response.status_code, 200, response.text[:40])
            self.assertTrue(response.content.startswith(b'SQLite format 3'))
            self.assertEqual(client.get('/api/catalogue-transfer/exports/not-a-job', headers=headers).status_code, 404)

    def test_failed_background_export_reports_failure_instead_of_waiting_for_download(self):
        with patch.object(exports, 'export_catalogue', side_effect=ValueError('Catalogue exceeds 2 GiB. Export without cached artwork.')):
            job = exports.start(self.engine, self.user.id, include_images=False)
            end = time.monotonic() + 10
            while time.monotonic() < end:
                value = exports.status(self.engine, job['id'], self.user.id)
                if value['status'] == 'failed': break
                time.sleep(.02)
            self.assertEqual(value['status'], 'failed')
            self.assertIn('without cached artwork', value['error'])
