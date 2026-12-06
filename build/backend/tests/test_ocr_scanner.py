import asyncio
import hashlib
import io
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from PIL import Image
from sqlalchemy.orm import sessionmaker
from database import Base
from models import Card, Set, Setting, User
from services.sqlite_database import create_sqlite_engine, initialize_schema
from services import ocr_scanner as ocr
from services.card_image_files import for_database
from services.catalogue_image_downloads import image_key
from services.checklists import freeze_official_variants

def image(color):
    output = io.BytesIO(); Image.new('RGB', (160, 224), color).save(output, format='PNG'); return output.getvalue()

class OcrScannerTests(unittest.TestCase):
    def setUp(self):
        # Unit tests drive indexing synchronously; queued image/settings hooks
        # must not race temporary-database teardown or invoke real Tesseract.
        self.background = patch.object(ocr._pool, 'submit')
        self.background.start()
        self.addCleanup(self.background.stop)
        self.temp = tempfile.TemporaryDirectory()
        self.engine = create_sqlite_engine('sqlite:///' + (Path(self.temp.name) / 'test.sqlite3').as_posix())
        initialize_schema(self.engine, Base.metadata)
        self.db = sessionmaker(bind=self.engine)()
        self.user = User(username='admin', role='admin', hashed_password='unused', is_active=True)
        self.card = Card(id='card_en', name='Ninetales', number='008', lang='en', set_id='set', images_large='https://example.test/card.png', variants_normal=True, variants_reverse=True, price_trend=4)
        freeze_official_variants(self.card)
        self.db.add_all([self.user, self.card, Set(id='set_en', name='Set', tcg_set_id='set', lang='en'), Setting(key='pricing_provider', value='legacy'), Setting(key='scanner_engine', value='ocr'), Setting(key='scanner_enabled', value='true')])
        self.db.commit()
        self.png = image('red')
        self.source = image_key(self.card.id, 'large', self.card.images_large)
        for_database(self.db).write(self.source, self.png, 'image/png')
        self.connection = ocr.connect(self.engine)
        self.text = 'Ninetales\nHP 90\n008/101\nFlamethrower Fire Energy 60\nDiscard one energy'

    def tearDown(self):
        ocr._states.pop(id(self.engine), None)
        ocr._pending.pop(id(self.engine), None)
        ocr._pending_full.discard(id(self.engine))
        self.connection.close(); self.db.close(); self.engine.dispose(); self.temp.cleanup()

    def test_index_reuses_fingerprints_and_replaces_text_after_corrected_image_or_restore(self):
        with patch.object(ocr, 'extract_text', return_value=self.text) as extract:
            self.assertEqual(ocr._index_card(self.db, self.connection, self.card), (True, True))
            self.assertEqual(extract.call_count, 1)  # Same image across Normal/Reverse is OCR'd once.
            self.assertEqual(ocr._index_card(self.db, self.connection, self.card), (True, False))
            self.assertEqual(extract.call_count, 1)
        from services.card_image_overrides import save_override, remove_override
        with patch.object(ocr, 'start') as start:
            save_override(self.db, self.card.id, image('blue'), 'image/png')
            self.db.commit()
            self.assertTrue(start.called)
        with patch.object(ocr, 'extract_text', return_value='Corrected Ninetales image text'):
            self.assertEqual(ocr._index_card(self.db, self.connection, self.card), (True, True))
        self.assertIn('corrected', self.connection.execute('SELECT text FROM card_search').fetchone()[0])
        self.assertEqual(self.connection.execute('SELECT COUNT(*) FROM documents').fetchone()[0], 1)
        with patch.object(ocr, 'start'):
            remove_override(self.db, self.card.id); self.db.commit()
        with patch.object(ocr, 'extract_text', return_value=self.text): ocr._index_card(self.db, self.connection, self.card)
        self.assertNotIn('corrected', self.connection.execute('SELECT text FROM card_search').fetchone()[0])

    def test_matching_thresholds_and_batch_processing_do_not_call_ai(self):
        with patch.object(ocr, 'extract_text', return_value=self.text):
            ocr._index_card(self.db, self.connection, self.card)
            found = ocr.recognize(self.db, self.user.id, self.png)
            self.assertEqual(found['matches'][0]['id'], self.card.id)
            self.assertGreaterEqual(found['matches'][0]['match_score'], 60)
            self.assertEqual(found['matches'][0]['image'], f'/api/images/card/{self.card.id}/small')
            self.assertEqual(found['matches'][0]['image_hd'], f'/api/images/card/{self.card.id}/large')
            self.assertNotIn('variant_key', found['matches'][0])
            from services.scan_queue import default_scan_processor, default_composite_processor
            with patch('services.scan_providers.get_provider', side_effect=AssertionError('OCR must not use AI')):
                single = asyncio.run(default_scan_processor(self.db, self.user.id, self.png, 'image/png'))
                batch = asyncio.run(default_composite_processor(self.db, self.user.id, [self.png, self.png], ['image/png', 'image/png']))
            self.assertEqual(single['scanner_engine'], 'ocr')
            self.assertEqual(len(batch), 2)
            self.assertTrue(all(result['matches'][0]['match_score'] >= 60 for result in batch))
        with patch.object(ocr, 'extract_text', return_value='unrelated receipt sandwich supermarket'):
            self.assertEqual(ocr.recognize(self.db, self.user.id, self.png)['matches'], [])

    def test_cli_is_bounded_and_uses_selected_language_without_shell(self):
        import subprocess
        with patch.object(ocr.shutil, 'which', return_value='tesseract'), patch.object(ocr.subprocess, 'run', return_value=subprocess.CompletedProcess([], 0, 'Ninetales'.encode(), b'')) as run:
            self.assertEqual(ocr.extract_text(self.png, 'ja'), 'Ninetales')
            arguments = run.call_args.args[0]
            self.assertIn('jpn', arguments)
            self.assertEqual(run.call_args.kwargs['timeout'], 45)
            self.assertNotIn('shell', run.call_args.kwargs)
            tall = io.BytesIO()
            Image.new('RGB', (30, 900), 'white').save(tall, format='PNG')
            ocr.extract_text(tall.getvalue(), 'en')
            with Image.open(io.BytesIO(run.call_args.kwargs['input'])) as prepared:
                self.assertLessEqual(prepared.width, 1800)
                self.assertLessEqual(prepared.height, 2400)

    def test_index_and_recognition_follow_sync_languages_not_display_or_pinned_cards(self):
        japanese = Card(id='card_ja', name='Ninetales', number='008', lang='ja', set_id='set', images_large='https://example.test/ja.png', variants_normal=True)
        freeze_official_variants(japanese)
        self.db.add_all([japanese, Set(id='set_ja', name='Set JA', tcg_set_id='set', lang='ja'), Setting(key='card_display_languages', value='en,ja')])
        self.db.commit()
        for_database(self.db).write(image_key(japanese.id, 'large', japanese.images_large), image('blue'), 'image/png')
        with patch.object(ocr, 'extract_text', return_value=self.text) as extract:
            self.assertEqual(ocr._index_card(self.db, self.connection, japanese), (False, False))
            extract.assert_not_called()
            ocr._index_card(self.db, self.connection, self.card)
        self.db.add(Setting(key='tcgdex_sync_languages', value='en,ja'))
        with patch.object(ocr, 'start') as start:
            self.db.commit()
            start.assert_called_once_with(self.engine)
        with patch.object(ocr, 'extract_text', return_value=self.text): ocr._index_card(self.db, self.connection, japanese)
        self.assertEqual(ocr.status(self.engine)['indexed_cards'], 2)
        self.db.get(Setting, 'tcgdex_sync_languages').value = 'en'
        with patch.object(ocr, 'start'): self.db.commit()
        with patch.object(ocr, 'extract_text', return_value=self.text) as extract:
            found = ocr.recognize(self.db, self.user.id, self.png, language='ja')
            self.assertEqual({match['id'] for match in found['matches']}, {self.card.id})
            self.assertEqual(extract.call_args.args[1], 'en')
        self.assertEqual(ocr.status(self.engine)['indexed_cards'], 1)
        with patch.object(ocr, 'extract_text', side_effect=AssertionError('Disabled language must not be OCRd')):
            self.assertEqual(ocr._index_card(self.db, self.connection, japanese), (False, True))
        self.assertEqual([row[0] for row in self.connection.execute('SELECT card_id FROM card_search')], [self.card.id])

    def test_rebuild_prunes_disabled_languages_and_queues_a_full_refresh(self):
        self.connection.execute('INSERT INTO documents VALUES (?,?)', ('old', 'old OCR'))
        self.connection.execute('INSERT INTO links VALUES (?,?,?,?,?)', ('removed:default', 'removed', 'hash', 'old-source', 'old'))
        self.connection.execute('INSERT INTO card_search VALUES (?,?)', ('removed', 'old OCR'))
        self.connection.commit()
        with patch.object(ocr._pool, 'submit'):
            ocr.start(self.engine, {self.card.id})
            ocr.start(self.engine)
            self.assertIn(id(self.engine), ocr._pending_full)
        ocr._pending_full.discard(id(self.engine))
        with patch.object(ocr.shutil, 'which', return_value='tesseract'), patch.object(ocr, 'extract_text', return_value=self.text): ocr._run(self.engine, None)
        self.assertEqual({row[0] for row in self.connection.execute('SELECT card_id FROM card_search')}, {self.card.id})
        self.assertIsNone(self.connection.execute('SELECT 1 FROM documents WHERE fingerprint=?', ('old',)).fetchone())
        ocr._states.pop(id(self.engine), None)

    def test_scanner_mode_filters_stale_language_and_rejects_disabled_choice(self):
        from api.ocr_scanner import mode, save_mode, ScannerMode
        from fastapi import HTTPException
        self.db.add(Setting(key='ocr_language', value='ja'))
        self.db.commit()
        self.assertEqual(mode(self.db)['language'], 'auto')
        self.assertEqual(mode(self.db)['languages'], ['en'])
        with self.assertRaises(HTTPException) as caught: save_mode(ScannerMode(engine='ocr', language='ja'), self.db, self.user)
        self.assertEqual(caught.exception.status_code, 422)
