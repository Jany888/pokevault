import json
import unittest
from unittest.mock import patch
from models import Binder, Card, Setting, User
from services import pricecharting_prices as pc
from services.sqlite_database import create_snapshot
import test_pricecharting_prices as fixtures
URL = fixtures.URL


class ManualGradedPriceTests(unittest.TestCase):
    setUp = fixtures.PriceChartingTests.setUp
    tearDown = fixtures.PriceChartingTests.tearDown

    def slab(self):
        pc.save_match(self.db, self.card, self.reverse, {'url': URL, 'title': 'Ninetales Reverse Holo #8'})
        pc.write(self.db, pc.PRODUCT_PREFIX + pc.digest(URL), {'url': URL, 'prices': {'Ungraded': '5', 'PSA 10': '90'}, 'checked_at': pc.now(), 'full_checked_at': pc.now()})
        binder = Binder(name='My slabs', user_id=self.owner.id, binder_type='graded', is_public=True)
        self.db.add(binder); self.db.commit()
        body = {'card_id': self.card.id, 'variant_key': self.reverse.normalized_name, 'company': 'PSA', 'grade': '10', 'quantity': 2}
        response = self.client.post(f'/api/graded/lists/{binder.id}/cards', headers=self.headers, json=body)
        self.assertEqual(response.status_code, 200, response.text)
        return binder.id, response.json()['id'], body

    def test_manual_price_is_local_to_one_slab_survives_refresh_and_notes_edits_and_resets(self):
        list_id, entry_id, body = self.slab()
        url = f'/api/graded/lists/{list_id}/cards/{entry_id}/price'
        with patch('services.sync_jobs.enqueue', side_effect=AssertionError('Manual prices must not enqueue source requests')):
            response = self.client.patch(url, headers=self.headers, json={'amount': '123.45', 'currency': 'USD'})
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()['price'], 123.45)
        self.assertTrue(response.json()['price_is_manual'])
        self.assertEqual(response.json()['raw_price_quote']['amount'], 5)
        self.assertEqual(response.json()['price_quote']['eur_quote']['amount'], 111.11)
        pc.write(self.db, pc.PRODUCT_PREFIX + pc.digest(URL), {'url': URL, 'prices': {'Ungraded': '5', 'PSA 10': '999'}, 'checked_at': pc.now()}); self.db.commit()
        edited = self.client.put(f'/api/graded/lists/{list_id}/cards/{entry_id}', headers=self.headers, json={**body, 'notes': 'New note'})
        self.assertEqual(edited.status_code, 200, edited.text)
        self.assertEqual(edited.json()['price'], 123.45)
        detail = self.client.get(f'/api/checklists/lists/{list_id}').json()
        self.assertEqual(detail['list']['owned_value'], 246.90)
        self.assertEqual(detail['entries'][0]['notes'], '')
        self.assertTrue(detail['entries'][0]['price_is_manual'])
        response = self.client.patch(url, headers=self.headers, json={'amount': None})
        self.assertEqual(response.status_code, 200, response.text)
        self.assertFalse(response.json()['price_is_manual'])
        self.assertEqual(response.json()['price'], 999)
        self.assertEqual(self.db.get(Card, self.card.id).price_tcg_normal_market, 99999)

    def test_price_endpoint_is_admin_only_graded_only_and_validates_amount_and_currency(self):
        list_id, entry_id, body = self.slab()
        url = f'/api/graded/lists/{list_id}/cards/{entry_id}/price'
        self.assertEqual(self.client.patch(url, json={'amount': 5, 'currency': 'USD'}).status_code, 401)
        for patch_body in [{'amount': -1, 'currency': 'USD'}, {'amount': 'NaN', 'currency': 'USD'}, {'amount': 'Infinity', 'currency': 'USD'}, {'amount': 10}, {'amount': 10, 'currency': 'BADCODE'}, {'amount': '1.23456', 'currency': 'USD'}]:
            response = self.client.patch(url, headers=self.headers, json=patch_body)
            self.assertEqual(response.status_code, 422, response.text)
        self.assertEqual(self.client.patch(url, headers=self.headers, json={'amount': 0, 'currency': 'EUR'}).status_code, 200)
        binder = self.db.get(Binder, list_id); binder.binder_type = 'binder'; self.db.commit()
        self.assertEqual(self.client.patch(url, headers=self.headers, json={'amount': 5, 'currency': 'USD'}).status_code, 422)

    def test_card_editor_saves_price_and_record_together_and_exposes_both_prices(self):
        list_id, entry_id, body = self.slab()
        url = f'/api/graded/lists/{list_id}/cards/{entry_id}'
        with patch('services.sync_jobs.enqueue', side_effect=AssertionError('Manual price saves must not fetch')):
            response = self.client.put(url, headers=self.headers, json={**body, 'notes': 'Card show', 'quantity': 3,
                                      'manual_price': '123.45', 'manual_currency': 'USD'})
        self.assertEqual(response.status_code, 200, response.text)
        saved = response.json()
        self.assertEqual((saved['notes'], saved['quantity'], saved['price']), ('Card show', 3, 123.45))
        self.assertEqual(saved['fetched_price_quote']['amount'], 90)
        self.assertEqual(saved['fetched_price_quote']['eur_quote']['amount'], 81)
        self.assertEqual(saved['price_quote']['eur_quote']['amount'], 111.11)
        detail = self.client.get(f'/api/checklists/lists/{list_id}', headers=self.headers).json()
        self.assertEqual(detail['entries'][0]['fetched_price_quote']['amount'], 90)
        self.assertEqual(detail['list']['owned_value'], 370.35)
        self.assertNotIn('fetched_price_quote', self.client.get(f'/api/checklists/lists/{list_id}').json()['entries'][0])
        reset = self.client.put(url, headers=self.headers, json={**body, 'manual_price': None})
        self.assertEqual(reset.status_code, 200, reset.text)
        self.assertFalse(reset.json()['price_is_manual'])
        self.assertEqual(reset.json()['price'], 90)
        self.assertEqual(reset.json()['fetched_price_quote']['amount'], 90)

    def test_card_editor_rejects_invalid_prices_without_changing_the_card(self):
        list_id, entry_id, body = self.slab()
        url = f'/api/graded/lists/{list_id}/cards/{entry_id}'
        for value in ({'manual_price': '-1', 'manual_currency': 'USD'}, {'manual_price': 'NaN', 'manual_currency': 'USD'},
                      {'manual_price': '1.23456', 'manual_currency': 'USD'}, {'manual_price': 10},
                      {'manual_price': 10, 'manual_currency': 'INVALID'}):
            response = self.client.put(url, headers=self.headers, json={**body, 'notes': 'Must not save', **value})
            self.assertEqual(response.status_code, 422, response.text)
        row = self.client.get(f'/api/checklists/lists/{list_id}', headers=self.headers).json()['entries'][0]
        self.assertEqual(row['notes'], '')
        self.assertFalse(row['price_is_manual'])
        response = self.client.put(url, headers=self.headers, json={**body, 'manual_price': 0, 'manual_currency': 'USD'})
        self.assertEqual(response.status_code, 200, response.text)
        self.assertTrue(response.json()['price_is_manual'])
        self.assertEqual(response.json()['price'], 0)

    def test_new_slab_can_set_manual_price_when_no_fetched_grade_is_available(self):
        list_id, entry_id, body = self.slab()
        with patch('services.sync_jobs.enqueue', side_effect=AssertionError('Manual price saves must not fetch')):
            response = self.client.post(f'/api/graded/lists/{list_id}/cards', headers=self.headers,
                                       json={**body, 'company': 'ACE', 'manual_price': '75', 'manual_currency': 'USD'})
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()['company'], 'ACE')
        self.assertEqual(response.json()['price'], 75)
        self.assertIsNone(response.json()['fetched_price_quote'])

    def test_manual_price_is_portable_and_a_changed_grading_condition_drops_the_override(self):
        list_id, entry_id, body = self.slab()
        url = f'/api/graded/lists/{list_id}/cards/{entry_id}/price'
        self.client.patch(url, headers=self.headers, json={'amount': '25', 'currency': 'EUR'})
        snapshot = create_snapshot(self.engine, __import__('pathlib').Path(self.temp.name) / 'portable.sqlite3')
        from contextlib import closing
        import sqlite3
        with closing(sqlite3.connect(snapshot)) as copied:
            data = json.loads(copied.execute('select value from settings where key=?', ('graded_card:' + str(entry_id),)).fetchone()[0])
        self.assertEqual((data['manual_price'], data['manual_currency']), ('25', 'EUR'))
        response = self.client.put(f'/api/graded/lists/{list_id}/cards/{entry_id}', headers=self.headers, json={**body, 'company': 'CGC'})
        self.assertEqual(response.status_code, 200, response.text)
        self.assertFalse(response.json()['price_is_manual'])
