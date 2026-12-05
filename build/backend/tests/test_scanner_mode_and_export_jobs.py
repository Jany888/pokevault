import sqlite3
import time
import unittest
from contextlib import closing
from unittest.mock import patch
from fastapi import Depends, FastAPI
from fastapi.testclient import TestClient
from api.auth import require_admin_api_access
from api.settings import router as settings_router
from api.catalogue_transfer import router as transfer_router
from database import get_db
from services.auth import create_access_token
from services import catalogue_export_jobs as exports
import test_ocr_scanner as fixtures

class ScannerModeExportTests(unittest.TestCase):
    setUp = fixtures.OcrScannerTests.setUp
    tearDown = fixtures.OcrScannerTests.tearDown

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
            self.assertEqual(client.post('/api/settings/scanner/ocr/index').status_code, 401)
            for engine in ('ai', 'ocr'):
                result = client.put('/api/settings/scanner/mode', headers=headers, json={'engine': engine, 'language': 'ja', 'minimum_match': 65})
                self.assertEqual(result.status_code, 200, result.text)
                self.assertEqual(result.json(), {'engine': engine, 'enabled': True, 'language': 'ja', 'minimum_match': 65})
            self.db.expire_all()
            self.assertEqual(self.db.query(UserSetting).filter_by(key='gemini_api_key').one().value, 'private-example-key')
            self.assertEqual(client.put('/api/settings/scanner/mode', headers=headers, json={'engine': 'ocr', 'minimum_match': 20}).status_code, 422)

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
