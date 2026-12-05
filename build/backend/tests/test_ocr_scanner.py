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
