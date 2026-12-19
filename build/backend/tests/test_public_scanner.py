"""Unit tests for the public local Image-Hash Card Scanner and admin toggle."""

import asyncio
import io
import sys
import unittest
from types import SimpleNamespace
from unittest.mock import patch

# services/auth.py uses POSIX fcntl file locking inside Linux containers; stub on Windows for unit tests.
try:
    import fcntl  # noqa: F401
except ModuleNotFoundError:
    sys.modules['fcntl'] = SimpleNamespace(LOCK_EX=2, LOCK_UN=8, flock=lambda *a, **kw: None)

from fastapi import HTTPException
from PIL import Image
from sqlalchemy.orm import sessionmaker
from starlette.datastructures import UploadFile
from starlette.requests import Request
from starlette.responses import Response

from models import Base, Setting, User
from services.catalogue_prices import public_pricing_settings
from services.scanner_availability import (
    PUBLIC_KEY,
    is_public_enabled,
    require_public_enabled,
)
from services.sqlite_database import create_sqlite_engine


def _make_png_bytes() -> bytes:
    buf = io.BytesIO()
    Image.new('RGB', (64, 90), color=(245, 200, 66)).save(buf, format='PNG')
    return buf.getvalue()


def _make_request(path: str = '/api/recognize/public', method: str = 'POST') -> Request:
    scope = {
        'type': 'http',
        'method': method,
        'path': path,
        'headers': [],
        'query_string': b'',
        'client': ('127.0.0.1', 12345),
        'server': ('testserver', 80),
        'scheme': 'http',
        'http_version': '1.1',
    }
    return Request(scope)


class PublicScannerTests(unittest.TestCase):
    def setUp(self):
        self.engine = create_sqlite_engine('sqlite:///:memory:')
        Base.metadata.create_all(self.engine)
        self.Session = sessionmaker(bind=self.engine)
        with self.Session() as db:
            db.add(User(
                username='admin',
                hashed_password='not-a-real-hash',
                role='admin',
            ))
            db.commit()

    def tearDown(self):
        self.engine.dispose()

    def test_public_scanner_defaults_enabled_and_can_be_disabled(self):
        with self.Session() as db:
            self.assertTrue(is_public_enabled(db))
            require_public_enabled(db)  # Should not raise
            self.assertEqual(public_pricing_settings(db)['public_scanner_enabled'], 'true')

            db.add(Setting(key=PUBLIC_KEY, value='false'))
            db.commit()

            self.assertFalse(is_public_enabled(db))
            self.assertEqual(public_pricing_settings(db)['public_scanner_enabled'], 'false')
            with self.assertRaises(HTTPException) as ctx:
                require_public_enabled(db)
            self.assertEqual(ctx.exception.status_code, 403)

    def test_all_public_tool_toggles_exposed_and_configurable(self):
        from api.settings import ADMIN_ONLY_KEYS, DEFAULT_SETTINGS, PUBLIC_TOOL_SETTING_KEYS

        with self.Session() as db:
            pricing = public_pricing_settings(db)
            for key in PUBLIC_TOOL_SETTING_KEYS:
                self.assertIn(key, ADMIN_ONLY_KEYS)
                self.assertEqual(DEFAULT_SETTINGS[key], 'true')
                self.assertEqual(pricing[key], 'true')

            db.add(Setting(key='public_binder_planner_enabled', value='false'))
            db.add(Setting(key='public_trade_calculator_enabled', value='false'))
            db.add(Setting(key='public_logo_generator_enabled', value='false'))
            db.commit()

            updated = public_pricing_settings(db)
            self.assertEqual(updated['public_binder_planner_enabled'], 'false')
            self.assertEqual(updated['public_trade_calculator_enabled'], 'false')
            self.assertEqual(updated['public_logo_generator_enabled'], 'false')
            self.assertEqual(updated['public_proxies_enabled'], 'true')

    def test_public_scanner_mode_toggle_and_status_endpoint(self):
        from api.scanner_mode import PublicScannerToggle, get_public_scanner_status, set_public_scanner

        with self.Session() as db:
            admin = db.query(User).first()
            with patch('services.image_hash_scanner.status', return_value={'available': True, 'indexed_cards': 42}):
                initial = get_public_scanner_status(db=db)
                self.assertTrue(initial['enabled'])
                self.assertTrue(initial['available'])
                self.assertEqual(initial['indexed_cards'], 42)

                updated = set_public_scanner(PublicScannerToggle(enabled=False), db=db, user=admin)
                self.assertFalse(updated['public_enabled'])

                disabled = get_public_scanner_status(db=db)
                self.assertFalse(disabled['enabled'])

                reenabled = set_public_scanner(PublicScannerToggle(enabled=True), db=db, user=admin)
                self.assertTrue(reenabled['public_enabled'])

    def test_public_recognize_always_uses_local_image_hash_never_ai(self):
        from api.recognize import recognize_card_public

        with self.Session() as db:
            # Even when admin scanner is disabled and configured to paid AI,
            # public endpoint MUST strictly use local image_hash only.
            db.add(Setting(key='scanner_enabled', value='false'))
            db.add(Setting(key='scanner_engine', value='ai'))
            db.add(Setting(key=PUBLIC_KEY, value='true'))
            db.commit()

            upload = UploadFile(filename='card.png', file=io.BytesIO(_make_png_bytes()))
            fake_result = {
                'recognized': {'name': 'Pikachu', 'language': 'en'},
                'matches': [{'id': 'card-1', 'name': 'Pikachu', 'match_score': 92}],
                'engine': 'image_hash',
            }
            resp = Response()

            with patch('services.image_hash_scanner.is_available', return_value=True), \
                 patch('services.image_hash_scanner.recognize', return_value=fake_result) as mock_hash, \
                 patch('services.card_availability.annotate_availability') as mock_avail:
                result = asyncio.run(recognize_card_public(
                    request=_make_request(),
                    response=resp,
                    file=upload,
                    language='auto',
                    db=db,
                ))

            mock_hash.assert_called_once()
            self.assertEqual(result['engine'], 'image_hash')
            self.assertEqual(len(result['matches']), 1)
            self.assertEqual(resp.headers.get('Cache-Control'), 'no-store')
            # Availability must be annotated with public=True (no private shops or admin collection).
            mock_avail.assert_called_once()
            _, kwargs = mock_avail.call_args
            self.assertTrue(kwargs.get('public'))

    def test_public_recognize_blocks_when_disabled(self):
        from api.recognize import recognize_card_public

        with self.Session() as db:
            db.add(Setting(key=PUBLIC_KEY, value='false'))
            db.commit()

            upload = UploadFile(filename='card.png', file=io.BytesIO(_make_png_bytes()))
            with self.assertRaises(HTTPException) as ctx:
                asyncio.run(recognize_card_public(
                    request=_make_request(),
                    response=Response(),
                    file=upload,
                    language='auto',
                    db=db,
                ))
            self.assertEqual(ctx.exception.status_code, 403)

    def test_public_routes_allowlisted_in_auth_guard(self):
        from api.auth import require_admin_api_access

        with self.Session() as db:
            # Public endpoints pass without any bearer token
            self.assertIsNone(require_admin_api_access(_make_request('/api/settings/public-scanner', 'GET'), token=None, db=db))
            self.assertIsNone(require_admin_api_access(_make_request('/api/recognize/public', 'POST'), token=None, db=db))
            # Admin endpoints reject unauthenticated requests
            with self.assertRaises(HTTPException) as ctx1:
                require_admin_api_access(_make_request('/api/recognize', 'POST'), token=None, db=db)
            self.assertEqual(ctx1.exception.status_code, 401)
            with self.assertRaises(HTTPException) as ctx2:
                require_admin_api_access(_make_request('/api/settings/scanner/public', 'PUT'), token=None, db=db)
            self.assertEqual(ctx2.exception.status_code, 401)

    def test_public_recognize_forwards_set_id_hint(self):
        from api.recognize import recognize_card_public

        with self.Session() as db:
            upload = UploadFile(filename='card.png', file=io.BytesIO(_make_png_bytes()))
            fake_result = {
                'recognized': {'name': 'Pikachu', 'language': 'en', 'set_id': 'sv3_en'},
                'matches': [{'id': 'sv3-25_en', 'name': 'Pikachu', 'match_score': 96}],
            }
            with patch('services.image_hash_scanner.is_available', return_value=True), \
                 patch('services.image_hash_scanner.recognize', return_value=fake_result) as mock_hash, \
                 patch('services.card_availability.annotate_availability'):
                result = asyncio.run(recognize_card_public(
                    request=_make_request(),
                    response=Response(),
                    file=upload,
                    language='en',
                    set_id='sv3_en',
                    db=db,
                ))

            mock_hash.assert_called_once()
            _, kwargs = mock_hash.call_args
            self.assertEqual(kwargs.get('set_id'), 'sv3_en')
            self.assertEqual(result['recognized']['set_id'], 'sv3_en')

    def test_image_hash_recognize_filters_matrix_by_set_id(self):
        import numpy as np
        from models import Card, Set
        from services import image_hash_scanner

        with self.Session() as db:
            db.add_all([
                Set(id='sv3_en', tcg_set_id='sv3', name='Obsidian Flames', abbreviation='OBF', lang='en'),
                Set(id='sv3pt5_en', tcg_set_id='sv3pt5', name='Scarlet & Violet 151', abbreviation='MEW', lang='en'),
                Card(id='sv3-25_en', tcg_card_id='sv3-25', name='Pikachu', set_id='sv3', number='025', lang='en', is_custom=False),
                Card(id='sv3pt5-25_en', tcg_card_id='sv3pt5-25', name='Pikachu', set_id='sv3pt5', number='025', lang='en', is_custom=False),
            ])
            db.commit()

            # Construct a synthetic 2-row hash matrix where sv3pt5 is an exact 0-distance match
            # and sv3 is also a valid match — filtering to sv3_en must return ONLY sv3-25_en!
            query_vec = np.zeros(image_hash_scanner.NUM_HASH_WORDS, dtype=np.uint64)
            sv3_row = np.zeros((len(image_hash_scanner.ORIENTATION_LABELS), image_hash_scanner.NUM_HASH_WORDS), dtype=np.uint64)
            sv3_row[:, 0] = np.uint64(1)  # 1 bit away (>99% match)
            sv3pt5_row = np.zeros((len(image_hash_scanner.ORIENTATION_LABELS), image_hash_scanner.NUM_HASH_WORDS), dtype=np.uint64)
            matrix = np.stack([sv3pt5_row, sv3_row], axis=0)
            card_ids = ['sv3pt5-25_en', 'sv3-25_en']
            variant_ids = [None, None]

            img = Image.new('RGB', (160, 224), color=(245, 200, 66))
            with patch.object(image_hash_scanner, 'is_available', return_value=True), \
                 patch.object(image_hash_scanner, '_load_hash_matrix', return_value=(card_ids, variant_ids, matrix)), \
                 patch.object(image_hash_scanner, 'extract_card_views', return_value=([img], True)), \
                 patch.object(image_hash_scanner, 'compute_hashes', return_value=query_vec), \
                 patch('services.scanner_cards.enrich_scan_matches', side_effect=lambda _db, rows: rows), \
                 patch('services.card_image_overrides.annotate_image_overrides'):
                res = image_hash_scanner.recognize(db, 1, _make_png_bytes(), language='en', minimum=75, set_id='sv3_en')

            self.assertEqual([m['id'] for m in res['matches']], ['sv3-25_en'])
            self.assertEqual(res['recognized']['set_id'], 'sv3_en')
            self.assertEqual(res['recognized']['set_name'], 'Obsidian Flames')
            self.assertEqual(res['recognized']['indexed_cards'], 1)


if __name__ == '__main__':
    unittest.main()
