import copy
from contextlib import closing
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import httpx
from PIL import Image
from fastapi import HTTPException
from sqlalchemy.orm import sessionmaker

from api.images import _get_or_fetch, get_card_image
from database import Base
from models import Card, CardVariant, ImageCache, Set, Setting
from services import card_image_files as files
from services import catalogue_image_downloads as downloads
from services import artwork_history
from services import fetch_diagnostics
from services.card_image_overrides import annotate_image_overrides, get_override, save_override
from services.card_image_restore import restore_original
from services.sqlite_database import create_sqlite_engine, initialize_schema
from services.variant_artwork_store import get_image, record, save_image, update_upload_status

SMALL = 'https://static.tcgcollector.com/content/images/test-small.jpg'
LARGE = 'https://static.tcgcollector.com/content/images/test-large.jpg'


def photo(color):
    output = io.BytesIO()
    Image.new('RGB', (100, 140), color).save(output, format='PNG')
    return output.getvalue(), 'image/png'


class DiskImageTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.root = Path(self.directory.name)
        self.log_patch = patch.object(fetch_diagnostics, 'FETCH_LOG_PATH', self.root / 'failures.jsonl')
        self.log_patch.start()
        self.engine = create_sqlite_engine(f'sqlite:///{(self.root / "test.sqlite3").as_posix()}')
        initialize_schema(self.engine, Base.metadata)
        self.db = sessionmaker(bind=self.engine)()
        self.db.add_all([Setting(key='tcgdex_sync_languages', value='en,ja'), Set(id='set_en', tcg_set_id='tcgc1', name='Set', lang='en')])
        self.card = Card(id='tcgc1_en', tcg_card_id='tcgc1', set_id='tcgc1', lang='en', name='Ninetales', number='1', images_small=SMALL, images_large=LARGE, is_custom=False)
        self.card.checklist_variants = [CardVariant(name='Normal', normalized_name='normal', is_custom=False), CardVariant(name='Reverse Holo', normalized_name='reverse holo', is_custom=False)]
        self.db.add(self.card)
        self.db.commit()
        self.store = files.for_database(self.db)

    def tearDown(self):
        fetch_diagnostics.clear_fetch_failures()
        self.log_patch.stop()
        self.db.close()
        self.engine.dispose()
        self.directory.cleanup()

    def run_images(self, job=None):
        job = job or {}
        for _ in range(50):
            result = downloads.refresh_slice(self.db, job, lambda **values: job.update(values))
            if not result['more']:
                return job
        self.fail('Image job did not finish')

    def test_sync_downloads_both_sizes_and_languages_and_then_works_without_network(self):
        self.db.add(Card(id='tcgc2_ja', tcg_card_id='tcgc2', lang='ja', name='Japanese', images_small=SMALL + '?ja', images_large=LARGE + '?ja'))
        self.db.commit()
        with patch.object(downloads, 'fetch_image', return_value=photo('red')) as fetch:
            result = self.run_images()
        self.assertEqual(fetch.call_count, 4)
        self.assertEqual(result['downloaded'], 4)
        self.assertEqual(self.db.query(ImageCache).count(), 0)
        with patch.object(downloads, 'fetch_image', side_effect=AssertionError('Should use disk')), patch('api.images._client.get', side_effect=AssertionError('Should use disk')):
            self.assertEqual(self.run_images()['downloaded'], 0)
            self.assertEqual(get_card_image(self.card.id, 'small', db=self.db).body, photo('red')[0])
            self.assertEqual(get_card_image('tcgc2_ja', 'large', db=self.db).body, photo('red')[0])

    def test_existing_database_images_are_copied_to_disk_and_uploads_replace_the_displayed_image(self):
        key = downloads.image_key(self.card.id, 'small', SMALL)
        self.db.add(ImageCache(image_key=key, data=photo('red')[0], content_type='image/png'))
        self.db.commit()
        with patch('api.images._client.get', side_effect=AssertionError('Legacy cache must not download')):
            self.assertEqual(_get_or_fetch(self.db, key, SMALL), photo('red'))
        save_override(self.db, self.card.id, *photo('blue'))
        self.db.commit()
        self.assertEqual(get_card_image(self.card.id, 'small', db=self.db).body, photo('blue')[0])
        self.assertTrue(self.store.has(get_override(self.db, self.card.id).image_key))
        with patch.object(downloads, 'fetch_image', return_value=photo('green')):
            self.run_images({'replace': True})
        self.assertEqual(get_card_image(self.card.id, 'large', db=self.db).body, photo('blue')[0])

    def test_custom_and_legacy_fallback_urls_use_the_same_disk_keys_as_the_image_api(self):
        self.db.add_all([
            Card(id='custom_en', name='Custom', lang='en', is_custom=True, images_small=SMALL + '?custom'),
            Card(id='legacy_en', name='Legacy', lang='en', is_custom=False, custom_image_url=SMALL + '?fallback'),
        ])
        self.db.commit()
        with patch.object(downloads, 'fetch_image', return_value=photo('red')):
            self.run_images()
        with patch('api.images._custom_image_client.stream', side_effect=AssertionError('Must use saved files')):
            self.assertEqual(get_card_image('custom_en', 'small', db=self.db).body, photo('red')[0])
            self.assertEqual(get_card_image('legacy_en', 'large', db=self.db).body, photo('red')[0])

    def test_restore_redownloads_the_saved_urls_and_keeps_an_undo_history(self):
        save_override(self.db, self.card.id, *photo('blue'))
        self.db.commit()
        with patch.object(downloads, 'fetch_image', return_value=photo('red')) as fetch:
            restore_original(self.db, self.card)
        self.assertEqual({call.args[1] for call in fetch.call_args_list}, {SMALL, LARGE})
        self.assertIsNone(get_override(self.db, self.card.id))
        self.assertEqual(get_card_image(self.card.id, 'small', db=self.db).body, photo('red')[0])
        payload = annotate_image_overrides(self.db, [{'id': self.card.id}])[0]
        self.assertIn('?v=', payload['image_override_url'])
        self.assertFalse(payload['has_image_override'])
        entries = self.db.query(Setting).filter(Setting.key.startswith(artwork_history.PREFIX)).all()
        entry = next(json.loads(row.value) for row in entries if 'Restore original' in row.value)
        artwork_history.restore(self.db, entry)
        self.assertEqual(get_card_image(self.card.id, 'small', db=self.db).body, photo('blue')[0])
        self.assertEqual(self.card.images_small, SMALL)

    def test_failed_restore_preserves_the_current_correction(self):
        save_override(self.db, self.card.id, *photo('blue'))
        self.db.commit()
        with patch.object(downloads, 'fetch_image', side_effect=httpx.ConnectError('offline')), self.assertRaises(HTTPException) as caught:
            restore_original(self.db, self.card)
        self.assertEqual(caught.exception.status_code, 502)
        self.assertEqual(get_card_image(self.card.id, 'small', db=self.db).body, photo('blue')[0])

    def test_an_upload_made_during_restore_is_preserved(self):
        save_override(self.db, self.card.id, *photo('blue'))
        self.db.commit()
        changed = []
        def fetch(client, url):
            if not changed:
                changed.append(True)
                save_override(self.db, self.card.id, *photo('yellow'))
                self.db.commit()
            return photo('red')
        with patch.object(downloads, 'fetch_image', side_effect=fetch), self.assertRaises(HTTPException) as caught:
            restore_original(self.db, self.card)
        self.assertEqual(caught.exception.status_code, 409)
        self.assertEqual(get_card_image(self.card.id, 'small', db=self.db).body, photo('yellow')[0])

    def test_checkpoint_resumes_with_a_new_database_session_without_repeating_downloads(self):
        for number in range(2, 15):
            self.db.add(Card(id=f'tcgc{number:03}_en', name=f'Card {number}', lang='en', images_small=SMALL + f'?{number}', images_large=LARGE + f'?{number}'))
        self.db.commit()
        job = {'image_phase': 'cards'}
        with patch.object(downloads, 'fetch_image', return_value=photo('red')) as fetch:
            downloads.refresh_slice(self.db, job, lambda **values: job.update(values))
            checkpoint = copy.deepcopy(job)
            with sessionmaker(bind=self.engine)() as resumed:
                for _ in range(10):
                    result = downloads.refresh_slice(resumed, checkpoint, lambda **values: checkpoint.update(values))
                    if not result['more']:
                        break
            self.assertEqual(fetch.call_count, 28)

    def test_variant_restore_uses_original_even_with_a_default_upload_and_can_be_replaced_again(self):
        reverse = self.card.checklist_variants[1]
        save_override(self.db, self.card.id, *photo('blue'))
        save_image(self.db, reverse, *photo('green'))
        self.db.commit()
        with patch.object(downloads, 'fetch_image', return_value=photo('red')):
            restore_original(self.db, self.card, reverse)
        self.assertTrue(record(self.db, reverse.id)['use_catalogue_image'])
        self.assertIsNone(get_image(self.db, self.card.id, reverse.id))
        self.assertEqual(get_card_image(self.card.id, 'small', db=self.db, variant_id=reverse.id).body, photo('red')[0])
        self.assertEqual(get_card_image(self.card.id, 'small', db=self.db).body, photo('blue')[0])
        entry = annotate_image_overrides(self.db, [{'card': {'id': self.card.id}, 'variant_id': reverse.id}])[0]
        self.assertEqual(entry['image_source'], 'catalogue')
        self.assertIn('variant_id=', entry['image_url'])
        save_override(self.db, self.card.id, *photo('yellow'), reverse.id)
        update_upload_status(self.db, self.card, reverse)
        self.db.commit()
        self.assertEqual(get_card_image(self.card.id, 'small', db=self.db, variant_id=reverse.id).body, photo('yellow')[0])

    def test_disk_keys_cannot_escape_the_storage_directory_and_clear_preserves_corrections(self):
        self.store.write('../../original', *photo('red'))
        self.store.write('card:original', *photo('red'))
        self.store.write('uploaded-art:protected', *photo('blue'), version='current')
        self.store.write('downloaded-variant-art:protected', *photo('green'))
        self.assertEqual(self.store.read('../../original'), photo('red'))
        self.assertIsNone(self.store.read('uploaded-art:protected', version='old'))
        self.store.clear_regenerable()
        self.assertIsNone(self.store.read('card:original'))
        self.assertEqual(self.store.read('uploaded-art:protected'), photo('blue'))
        self.assertEqual(self.store.read('downloaded-variant-art:protected'), photo('green'))

    def test_rate_limit_defers_pending_images_and_a_retry_can_finish(self):
        request = httpx.Request('GET', SMALL)
        response = httpx.Response(429, headers={'Retry-After': '600'}, request=request)
        error = httpx.HTTPStatusError('rate limited', request=request, response=response)
        job = {'image_phase': 'cards'}
        with patch.object(downloads, 'fetch_image', side_effect=error), self.assertRaises(downloads.ImagesUnavailable):
            downloads.refresh_slice(self.db, job, lambda **values: job.update(values))
        self.assertNotIn('cursor', job)
        with patch.object(downloads, 'fetch_image', return_value=photo('red')):
            self.run_images(job)
        self.assertEqual(get_card_image(self.card.id, 'small', db=self.db).body, photo('red')[0])

    def test_corrupt_disk_files_are_detected_and_repaired(self):
        data, kind = photo('red')
        self.store.write('card:repair', data, kind)
        info = next(info for info in self.store.manifests() if info['key'] == 'card:repair')
        path = self.root / 'card-images' / 'blobs' / info['digest'][:2] / (info['digest'] + '.img')
        path.write_bytes(b'X' * len(data))
        self.assertIsNone(self.store.read('card:repair'))
        self.store.write('card:repair', data, kind)
        self.assertEqual(self.store.read('card:repair'), (data, kind))

    def test_fetch_rejects_invalid_types_and_logs_provider_failures(self):
        with httpx.Client(transport=httpx.MockTransport(lambda request: httpx.Response(200, headers={'content-type': 'text/html'}, text='not-an-image'))) as client:
            with self.assertRaises(ValueError):
                downloads.fetch_image(client, SMALL)

    def test_disk_images_are_included_in_catalogue_exports_and_imported_to_disk(self):
        from services.catalogue_transfer import export_catalogue, import_catalogue
        import sqlite3
        self.store.write(downloads.image_key(self.card.id, 'small', SMALL), *photo('red'))
        destination = self.root / 'catalogue.sqlite3'
        export_catalogue(self.engine, destination)
        with closing(sqlite3.connect(destination)) as exported:
            self.assertEqual(exported.execute('select count(*) from image_cache').fetchone()[0], 1)
        other = create_sqlite_engine(f'sqlite:///{(self.root / "other" / "db.sqlite3").as_posix()}')
        initialize_schema(other, Base.metadata)
        with sessionmaker(bind=other)() as db:
            import_catalogue(db, destination)
            self.assertEqual(db.query(ImageCache).count(), 0)
            self.assertEqual(files.for_database(db).read(downloads.image_key(self.card.id, 'small', SMALL)), photo('red'))
        other.dispose()
