import io
import sqlite3
import unittest
from contextlib import closing
from pathlib import Path

from PIL import Image
from models import Binder, ImageCache
from services.sqlite_database import create_snapshot
import test_manual_graded_prices as fixtures


class GradedRecordTests(unittest.TestCase):
    setUp = fixtures.ManualGradedPriceTests.setUp
    tearDown = fixtures.ManualGradedPriceTests.tearDown
    slab = fixtures.ManualGradedPriceTests.slab
    def test_purchase_cost_is_private_separate_from_valuation_and_survives_older_edits(self):
        list_id, entry_id, body = self.slab()
        url = f'/api/graded/lists/{list_id}/cards/{entry_id}'
        result = self.client.put(url, headers=self.headers, json={**body, 'purchase_cost': '17.25', 'purchase_currency': 'USD'})
        self.assertEqual(result.status_code, 200, result.text)
        self.assertEqual(result.json()['purchase_cost'], '17.25')
        self.assertEqual(result.json()['price'], 90)
        result = self.client.put(url, headers=self.headers, json={**body, 'notes': 'Edited by an older client'})
        self.assertEqual(result.json()['purchase_cost'], '17.25')
        public = self.client.get(f'/api/checklists/lists/{list_id}').json()
        self.assertEqual(public['list']['owned_value'], 180)
        for key in ('purchase_cost', 'purchase_currency', 'purchase_cost_quote'):
            self.assertNotIn(key, public['entries'][0])
        for amount in ('-1', 'NaN', 'Infinity', '1.23456'):
            self.assertEqual(self.client.put(url, headers=self.headers, json={**body, 'purchase_cost': amount, 'purchase_currency': 'USD'}).status_code, 422)

    def test_slab_photos_normalize_backup_revoke_public_access_and_never_change_artwork(self):
        list_id, entry_id, body = self.slab()
        output = io.BytesIO()
        photo = Image.new('RGB', (1500, 2000), 'red')
        exif = Image.Exif(); exif[270] = 'private metadata'
        photo.save(output, format='JPEG', exif=exif)
        base = f'/api/graded/lists/{list_id}/cards/{entry_id}/photos/'
        for side in ('front', 'back'):
            response = self.client.put(base + side, headers=self.headers, files={'file': ('photo.jpg', output.getvalue(), 'image/jpeg')})
            self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(self.client.put(base + 'front', files={'file': ('x.jpg', output.getvalue())}).status_code, 401)
        response = self.client.get(base + 'front')
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.headers['cache-control'], 'no-store')
        normalized = Image.open(io.BytesIO(response.content))
        self.assertEqual(normalized.size, (1050, 1400))
        self.assertFalse(normalized.getexif())
        detail = self.client.get(f'/api/checklists/lists/{list_id}').json()['entries'][0]
        self.assertEqual(set(detail['slab_photos']), {'front', 'back'})
        self.assertNotIn('slab_photos', detail['card'])
        snapshot = create_snapshot(self.engine, Path(self.temp.name) / 'slab-backup.sqlite3')
        with closing(sqlite3.connect(snapshot)) as copied:
            self.assertEqual(copied.execute("select count(*) from image_cache where image_key like 'uploaded-slab-photo:%'").fetchone()[0], 2)
        from services.catalogue_transfer import _image_key
        self.assertIsNone(_image_key(f'uploaded-slab-photo:{entry_id}:front', set(), set(), set(), True, set()))
        binder = self.db.get(Binder, list_id); binder.is_public = False; self.db.commit()
        self.assertEqual(self.client.get(base + 'front').status_code, 404)
        self.assertEqual(self.client.get(base + 'front', headers=self.headers).status_code, 200)
        self.assertEqual(self.client.put(base + 'front', headers=self.headers, files={'file': ('x.txt', b'not an image')}).status_code, 422)
        self.assertEqual(self.client.get(base + 'side', headers=self.headers).status_code, 422)
        self.client.delete(f'/api/graded/lists/{list_id}/cards/{entry_id}', headers=self.headers)
        self.db.expire_all()
        self.assertEqual(self.db.query(ImageCache).filter(ImageCache.image_key.startswith('uploaded-slab-photo:')).count(), 0)
