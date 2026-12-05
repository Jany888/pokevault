import unittest
from decimal import Decimal
from unittest.mock import patch

from models import ChecklistEntry
import test_shopping_cart as cart_tests


class CartPurchaseTests(unittest.TestCase):
    cache = cart_tests.ShoppingCartTests.cache
    setUp = cart_tests.ShoppingCartTests.setUp
    tearDown = cart_tests.ShoppingCartTests.tearDown

    def buy(self, **changes):
        body = {'request_id': 'a' * 32, 'items': [{**self.item, 'buy_price': '9', 'buy_currency': 'USD'}], 'buy_percent': 85, **changes}
        return self.client.post('/api/cart/purchases', headers=self.headers, json=body)

    def test_confirmed_purchase_is_private_and_keeps_cart_and_inventory_unchanged(self):
        self.client.put('/api/cart', headers=self.headers, json={'items': [self.item], 'revision': 0})
        before = self.client.get('/api/cart', headers=self.headers).json()
        saved = self.buy()
        self.assertEqual(saved.status_code, 200, saved.text)
        data = saved.json()
        self.assertEqual(data['total_amount'], '18.0')
        self.assertEqual(data['quantity'], 2)
        self.assertEqual(data['paid_quote']['eur_quote']['amount'], 16.2)
        self.assertEqual(self.client.get('/api/cart', headers=self.headers).json(), before)
        self.assertEqual(self.db.query(ChecklistEntry).count(), 0)
        self.db.refresh(self.card)
        self.assertEqual(self.card.price_tcg_normal_market, 99999)
        self.assertEqual(self.client.get('/api/cart/purchases').status_code, 401)
        self.assertEqual(self.client.get('/api/cart/purchases/' + data['id']).status_code, 401)
        self.assertEqual(self.client.get('/api/cart/purchases', headers=self.headers).json()['total'], 1)

    def test_retrying_the_same_confirmation_cannot_record_a_duplicate(self):
        first = self.buy()
        second = self.buy()
        self.assertEqual(first.json()['id'], second.json()['id'])
        self.assertEqual(self.client.get('/api/cart/purchases', headers=self.headers).json()['total'], 1)
        changed = self.buy(items=[{**self.item, 'buy_price': '20', 'buy_currency': 'USD'}])
        self.assertEqual(changed.status_code, 409)

    def test_confirmation_cannot_silently_save_a_changed_total(self):
        self.assertEqual(self.buy(expected_total='19', expected_currency='USD').status_code, 409)
        self.assertEqual(self.client.get('/api/cart/purchases', headers=self.headers).json()['total'], 0)
        self.assertEqual(self.buy(expected_total='18', expected_currency='USD').status_code, 200)

    def test_only_available_cards_are_recorded_when_selected(self):
        items = [{**self.item, 'available': True, 'buy_price': '4', 'buy_currency': 'USD'},
                 {**self.item, 'kind': 'graded', 'quantity': 1, 'available': False, 'buy_price': '30', 'buy_currency': 'USD'}]
        response = self.buy(items=items, available_only=True)
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()['quantity'], 2)
        self.assertEqual(response.json()['paid_quote']['amount'], 8)
        self.assertEqual(len(response.json()['items']), 1)
        self.assertEqual(self.buy(request_id='b' * 32, items=[self.item], available_only=True).status_code, 422)

    def test_available_only_purchase_records_found_copies_instead_of_all_requested_copies(self):
        items = [{**self.item, 'available_quantity': 1, 'buy_price': '9', 'buy_currency': 'USD'}]
        saved = self.buy(items=items, available_only=True, expected_total='9', expected_currency='USD')
        self.assertEqual(saved.status_code, 200, saved.text)
        self.assertEqual(saved.json()['quantity'], 1)
        self.assertEqual(saved.json()['items'][0]['quantity'], 1)
        self.assertEqual(saved.json()['paid_quote']['amount'], 9)
        whole = self.buy(request_id='b' * 32, items=items, available_only=False)
        self.assertEqual(whole.json()['quantity'], 2)
        self.assertEqual(whole.json()['paid_quote']['amount'], 18)

    def test_percentage_is_applied_before_rounding_and_manual_prices_override_it(self):
        def penny(pricing, *args, **kwargs):
            return pricing.quote((Decimal('0.01'), 'USD', 'Test market'))
        items = [{**self.item, 'quantity': 3}, {**self.item, 'kind': 'graded', 'quantity': 2, 'buy_price': '5', 'buy_currency': 'USD'}]
        with patch('services.catalogue_prices.PricingContext.definition', autospec=True, side_effect=penny):
            quote = self.client.post('/api/cart/quote', json={'items': items, 'buy_percent': 70}).json()
            saved = self.buy(items=items, buy_percent=70)
        self.assertEqual(quote['purchase_total_quote']['amount'], 10.02)
        self.assertEqual(saved.status_code, 200, saved.text)
        self.assertEqual(saved.json()['paid_quote']['amount'], 10.02)
        self.assertEqual(saved.json()['items'][0]['buy_price'], '0.007')

    def test_price_edits_work_after_card_becomes_unavailable_and_keep_saved_market_values(self):
        saved = self.buy().json()
        market = saved['market_amount']
        self.card.lang = 'fr'
        self.card.is_custom = True
        self.db.commit()
        url = '/api/cart/purchases/' + saved['id'] + '/price'
        body = {'revision': 0, 'line_key': saved['items'][0]['line_key'], 'buy_price': '5', 'buy_currency': 'USD'}
        edited = self.client.patch(url, headers=self.headers, json=body)
        self.assertEqual(edited.status_code, 200, edited.text)
        self.assertEqual(edited.json()['paid_quote']['amount'], 10)
        self.assertEqual(edited.json()['market_amount'], market)
        self.assertEqual(self.client.patch(url, headers=self.headers, json=body).status_code, 409)
        body.update(revision=1, buy_price='0')
        self.assertEqual(self.client.patch(url, headers=self.headers, json=body).json()['paid_quote']['amount'], 0)

    def test_unpriced_cards_need_an_entered_price_and_zero_is_valid(self):
        with patch('services.catalogue_prices.PricingContext.definition', return_value=None):
            self.assertEqual(self.buy(items=[self.item]).status_code, 422)
            free = self.buy(items=[{**self.item, 'buy_price': '0', 'buy_currency': 'USD'}])
        self.assertEqual(free.status_code, 200, free.text)
        self.assertEqual(free.json()['paid_quote']['amount'], 0)
        self.assertEqual(free.json()['market_unpriced_quantity'], 2)

    def test_invalid_price_edits_are_rejected_without_overwriting_history(self):
        saved = self.buy().json()
        url = '/api/cart/purchases/' + saved['id'] + '/price'
        body = {'revision': 0, 'line_key': saved['items'][0]['line_key'], 'buy_currency': 'USD'}
        for amount in ('-1', 'NaN', 'Infinity', '1.12345', None):
            self.assertEqual(self.client.patch(url, headers=self.headers, json={**body, 'buy_price': amount}).status_code, 422)
        self.assertEqual(self.client.get('/api/cart/purchases/' + saved['id'], headers=self.headers).json()['total_amount'], saved['total_amount'])

    def test_quantity_edits_recalculate_totals_without_changing_unit_prices(self):
        saved = self.buy().json()
        url = '/api/cart/purchases/' + saved['id'] + '/items'
        body = {'revision': 0, 'line_key': saved['items'][0]['line_key'], 'quantity': 3}
        edited = self.client.patch(url, headers=self.headers, json=body)
        self.assertEqual(edited.status_code, 200, edited.text)
        self.assertEqual(edited.json()['quantity'], 3)
        self.assertEqual(edited.json()['paid_quote']['amount'], 27)
        self.assertEqual(edited.json()['market_quote']['amount'], 453.78)
        self.assertEqual(edited.json()['items'][0]['paid_unit'], saved['items'][0]['paid_unit'])
        self.assertEqual(self.client.patch(url, headers=self.headers, json=body).status_code, 409)
        for quantity in (0, 100, True, 1.5):
            self.assertEqual(self.client.patch(url, headers=self.headers, json={**body, 'revision': 1, 'quantity': quantity}).status_code, 422)

    def test_remove_one_card_updates_quantity_and_totals_and_preserves_current_cart(self):
        self.client.put('/api/cart', headers=self.headers, json={'items': [self.item], 'revision': 0})
        before = self.client.get('/api/cart', headers=self.headers).json()
        saved = self.buy(items=[{**self.item, 'buy_price': '9', 'buy_currency': 'USD'}, {**self.item, 'kind': 'graded', 'quantity': 1, 'buy_price': '20', 'buy_currency': 'USD'}]).json()
        response = self.client.request('DELETE', '/api/cart/purchases/' + saved['id'] + '/items', headers=self.headers,
            json={'revision': 0, 'line_key': saved['items'][0]['line_key']})
        self.assertEqual(response.status_code, 200, response.text)
        data = response.json()
        self.assertFalse(data['deleted'])
        self.assertEqual(data['purchase']['quantity'], 1)
        self.assertEqual(data['purchase']['paid_quote']['amount'], 20)
        self.assertEqual(data['purchase']['items'][0]['kind'], 'graded')
        self.assertEqual(self.client.get('/api/cart', headers=self.headers).json(), before)
        self.assertEqual(self.db.query(ChecklistEntry).count(), 0)

    def test_last_card_deletes_the_entry_and_late_confirmation_cannot_restore_it(self):
        saved = self.buy().json()
        url = '/api/cart/purchases/' + saved['id']
        response = self.client.request('DELETE', url + '/items', headers=self.headers, json={'revision': 0, 'line_key': saved['items'][0]['line_key']})
        self.assertEqual(response.status_code, 200, response.text)
        self.assertTrue(response.json()['deleted'])
        self.assertEqual(self.client.get(url, headers=self.headers).status_code, 404)
        self.assertEqual(self.client.get('/api/cart/purchases', headers=self.headers).json()['total'], 0)
        self.assertEqual(self.buy().status_code, 409)

    def test_whole_purchase_deletion_requires_admin_and_current_revision(self):
        saved = self.buy().json()
        url = '/api/cart/purchases/' + saved['id']
        self.assertEqual(self.client.delete(url, params={'revision': 0}).status_code, 401)
        self.assertEqual(self.client.delete(url, headers=self.headers, params={'revision': 1}).status_code, 409)
        self.assertEqual(self.client.get(url, headers=self.headers).status_code, 200)
        deleted = self.client.delete(url, headers=self.headers, params={'revision': 0})
        self.assertEqual(deleted.status_code, 200, deleted.text)
        self.assertTrue(deleted.json()['deleted'])
        self.assertEqual(self.client.get(url, headers=self.headers).status_code, 404)
        self.assertEqual(self.client.get('/api/cart/purchases', headers=self.headers).json()['purchases'], [])

    def test_deleted_entries_do_not_occupy_history_pages(self):
        first = self.buy().json()
        second = self.buy(request_id='b' * 32).json()
        self.client.delete('/api/cart/purchases/' + second['id'], headers=self.headers, params={'revision': 0})
        page = self.client.get('/api/cart/purchases', headers=self.headers, params={'page_size': 1}).json()
        self.assertEqual(page['total'], 1)
        self.assertEqual([purchase['id'] for purchase in page['purchases']], [first['id']])
