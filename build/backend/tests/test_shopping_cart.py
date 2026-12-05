import datetime as dt
import json
import unittest
from unittest.mock import patch

from slowapi import _rate_limit_exceeded_handler
from slowapi.errors import RateLimitExceeded
from slowapi.middleware import SlowAPIMiddleware
from sqlalchemy import inspect
from sqlalchemy.orm import sessionmaker

from api.shopping_cart import router, limiter
from models import Card, Setting, Binder, ChecklistEntry
from services import shopping_cart as cart
from services.sqlite_database import create_snapshot, create_sqlite_engine, initialize_schema
from database import Base
import test_pricecharting_prices as pricing_tests


class ShoppingCartTests(unittest.TestCase):
    cache = pricing_tests.PriceChartingTests.cache

    def setUp(self):
        pricing_tests.PriceChartingTests.setUp(self)
        limiter._storage.reset()
        self.client.app.include_router(router, prefix='/api/cart')
        self.client.app.state.limiter = limiter
        self.client.app.add_exception_handler(RateLimitExceeded, _rate_limit_exceeded_handler)
        self.client.app.add_middleware(SlowAPIMiddleware)
        self.cache()
        self.item = {'card_id': self.card.id, 'variant_key': self.reverse.normalized_name, 'quantity': 2, 'kind': 'raw'}

    def tearDown(self):
        pricing_tests.PriceChartingTests.tearDown(self)

    def test_buy_percentage_scales_the_precise_total_once_and_keeps_manual_buy_prices(self):
        from decimal import Decimal
        def penny(pricing, *args, **kwargs):
            return pricing.quote((Decimal('0.01'), 'USD', 'Test market'))
        item = {**self.item, 'quantity': 3, 'available': True, 'buy_price': '5', 'buy_currency': 'USD'}
        with patch('services.catalogue_prices.PricingContext.definition', autospec=True, side_effect=penny):
            response = self.client.post('/api/cart/quote', json={'items': [item], 'buy_percent': 70})
        self.assertEqual(response.status_code, 200, response.text)
        data = response.json()
        self.assertEqual(data['total_quote']['amount'], .03)
        self.assertEqual(data['buy_at_quote']['amount'], .02)  # .03 * 70%, not 3 individually rounded .007 prices.
        self.assertEqual(data['available_buy_at_quote']['amount'], .02)
        self.assertEqual(data['buy_total_quote']['amount'], 15)
        self.assertEqual(data['buy_at_quote']['eur_quote']['amount'], .02)
        self.assertEqual(data['items'][0]['buy_price'], '5')

    def test_percentage_choices_persist_in_admin_carts_and_shared_snapshots(self):
        for percent in (70, 75, 80, 85, 90, 95, 100):
            self.assertEqual(self.client.post('/api/cart/quote', json={'items': [self.item], 'buy_percent': percent}).status_code, 200)
        for percent in (0, 50, 71, 101, 'invalid', None):
            self.assertEqual(self.client.post('/api/cart/quote', json={'items': [self.item], 'buy_percent': percent}).status_code, 422)
        result = self.client.put('/api/cart', headers=self.headers, json={'items': [self.item], 'revision': 0, 'buy_percent': 85})
        self.assertEqual(result.status_code, 200, result.text)
        # Older callers that only change items must preserve the saved percentage.
        self.client.put('/api/cart', headers=self.headers, json={'items': [self.item], 'revision': 1})
        self.assertEqual(self.client.get('/api/cart', headers=self.headers).json()['buy_percent'], 85)
        shared = self.client.post('/api/cart/shares', json={'items': [self.item], 'buy_percent': 75}).json()
        self.assertEqual(self.client.get('/api/cart/shares/' + shared['token']).json()['buy_percent'], 75)
        self.assertEqual(self.client.get('/api/cart', headers=self.headers).json()['buy_percent'], 85)

    def test_scanner_matches_use_current_catalogue_details_and_prices_without_rewriting_recognition(self):
        from services.scanner_cards import enrich_scan_matches
        from models import Set
        self.db.get(Set, 'set_en').release_date = '2006-11-08'
        self.db.commit()
        source = [{'id': self.card.id, 'name': 'AI read'}, {'id': 'not-imported', 'price_quote': {'amount': 999}}]
        matches = enrich_scan_matches(self.db, source)
        self.assertEqual(matches[0]['name'], 'Ninetales')
        self.assertEqual(matches[0]['lang'], 'en')
        self.assertEqual(matches[0]['set_ref']['release_date'], '2006-11-08')
        self.assertEqual(matches[0]['price_quote']['currency'], 'USD')
        self.assertIn('eur_quote', matches[0]['price_quote'])
        self.assertEqual(matches[0]['catalogue_card_id'], self.card.id)
        self.assertTrue(matches[0]['can_add_to_cart'])
        self.assertFalse(matches[1]['can_add_to_cart'])
        self.assertIsNone(matches[1]['price_quote'])
        self.assertEqual(source[0]['name'], 'AI read')
        self.assertEqual(source[1]['price_quote']['amount'], 999)

    def test_guest_and_non_admin_tokens_cannot_use_the_scanner(self):
        from api.recognize import router as recognize_router
        from api.scan_jobs import router as scan_router
        from services.auth import create_access_token
        self.client.app.include_router(recognize_router, prefix='/api/cards')
        self.client.app.include_router(scan_router, prefix='/api/cards')
        other_role = {'Authorization': 'Bearer ' + create_access_token({'sub': str(self.owner.id), 'role': 'user'})}
        with patch('api.recognize.get_provider') as provider, patch('services.scan_queue.drain_scan_queue') as queue:
            for headers in ({}, other_role):
                self.assertEqual(self.client.get('/api/cards/recognize/jobs', headers=headers).status_code, 401)
                self.assertEqual(self.client.post('/api/cards/recognize', headers=headers, files={'file': ('card.jpg', b'image', 'image/jpeg')}).status_code, 401)
                self.assertEqual(self.client.post('/api/cards/recognize/jobs', headers=headers, files={'files': ('card.jpg', b'image', 'image/jpeg')}).status_code, 401)
        provider.assert_not_called()
        queue.assert_not_called()

    def test_buy_prices_are_cart_only_and_available_totals_remain_device_local(self):
        before = self.client.post('/api/cart/quote', json={'items': [self.item]}).json()
        items = [{**self.item, 'buy_price': '12.50', 'buy_currency': 'USD'},
                 {**self.item, 'kind': 'graded', 'quantity': 1, 'buy_price': '20', 'buy_currency': 'USD', 'available': True}]
        result = self.client.post('/api/cart/quote', json={'items': items})
        self.assertEqual(result.status_code, 200, result.text)
        data = result.json()
        self.assertEqual(data['items'][0]['price_quote'], before['items'][0]['price_quote'])
        self.assertEqual(data['items'][0]['buy_price_quote']['amount'], 12.5)
        self.assertEqual(data['items'][0]['buy_total_quote']['amount'], 25)
        self.assertEqual(data['buy_total_quote']['amount'], 45)
        self.assertEqual(data['buy_total_quote']['eur_quote']['amount'], 40.5)
        self.assertEqual(data['available_buy_quote']['amount'], 20)
        self.db.refresh(self.card)
        self.assertEqual(self.card.price_tcg_normal_market, 99999)
        self.assertEqual(self.db.query(ChecklistEntry).count(), 0)

    def test_buy_currency_is_preserved_when_the_display_currency_changes(self):
        def rates(source, target, **kwargs):
            units = {'EUR': 1, 'USD': 2, 'JPY': 100}
            rate = units[target] / units[source]
            return {'bank_buy_rate': rate, 'bank_sell_rate': rate, 'provider': 'SLSP', 'provider_date': '2026-11-20', 'stale': False, 'rate_label': 'Test'}
        item = {**self.item, 'buy_price': '12.5', 'buy_currency': 'EUR'}
        with patch('services.catalogue_prices.conversion_rates', side_effect=rates):
            usd = self.client.post('/api/cart/quote', json={'items': [item]}).json()
            self.assertEqual(usd['buy_total_quote']['amount'], 50)
            self.assertEqual(usd['buy_total_quote']['eur_quote']['amount'], 25)
            self.db.get(Setting, 'currency').value = 'JPY'
            self.db.commit()
            yen = self.client.post('/api/cart/quote', json={'items': [item]}).json()
        self.assertEqual(yen['items'][0]['buy_price'], '12.5')
        self.assertEqual(yen['items'][0]['buy_currency'], 'EUR')
        self.assertEqual(yen['items'][0]['buy_price_quote']['currency'], 'JPY')
        self.assertEqual(yen['buy_total_quote']['amount'], 2500)
        self.assertEqual(yen['buy_total_quote']['eur_quote']['amount'], 25)
        self.assertEqual(yen['items'][0]['price_quote']['currency'], 'JPY')
        self.assertIn('eur_quote', yen['items'][0]['price_quote'])

    def test_buy_prices_survive_admin_save_and_shared_snapshots(self):
        item = {**self.item, 'buy_price': '0', 'buy_currency': 'USD'}
        saved = self.client.put('/api/cart', headers=self.headers, json={'revision': 0, 'items': [item]})
        self.assertEqual(saved.status_code, 200, saved.text)
        reread = self.client.get('/api/cart', headers=self.headers).json()['items'][0]
        self.assertEqual((reread['buy_price'], reread['buy_currency']), ('0', 'USD'))
        shared = self.client.post('/api/cart/shares', json={'items': [item]}).json()
        copy = self.client.get('/api/cart/shares/' + shared['token']).json()['items'][0]
        self.assertEqual((copy['buy_price'], copy['buy_currency']), ('0', 'USD'))
        zero = self.client.post('/api/cart/quote', json={'items': [item]}).json()
        self.assertEqual(zero['buy_total_quote']['amount'], 0)
        self.assertEqual(zero['buy_unset_quantity'], 0)
        unset = self.client.post('/api/cart/quote', json={'items': [self.item]}).json()
        self.assertIsNone(unset['buy_total_quote'])
        self.assertEqual(unset['buy_unset_quantity'], 2)

    def test_invalid_buy_prices_are_rejected_and_duplicate_lines_keep_an_entered_price(self):
        for fields in ({'buy_price': '-1', 'buy_currency': 'USD'}, {'buy_price': 'NaN', 'buy_currency': 'USD'},
                       {'buy_price': 'Infinity', 'buy_currency': 'USD'}, {'buy_price': '1000000000', 'buy_currency': 'USD'},
                       {'buy_price': '0.00001', 'buy_currency': 'USD'}, {'buy_price': '1'}, {'buy_price': '1', 'buy_currency': 'invalid'}):
            with self.subTest(fields=fields):
                response = self.client.post('/api/cart/quote', json={'items': [{**self.item, **fields}]})
                self.assertEqual(response.status_code, 422, response.text)
        data = self.client.post('/api/cart/quote', json={'items': [{**self.item, 'buy_price': '5', 'buy_currency': 'USD'}, self.item]}).json()
        self.assertEqual(len(data['items']), 1)
        self.assertEqual(data['items'][0]['quantity'], 4)
        self.assertEqual(data['buy_total_quote']['amount'], 20)

    def test_failed_buy_conversion_does_not_display_a_zero_cost_and_keeps_the_eur_value(self):
        from services.exchange_rates import ExchangeRateUnavailable
        def rates(source, target, **kwargs):
            if source != target:
                raise ExchangeRateUnavailable('Rate unavailable')
            return {'bank_buy_rate': 1, 'bank_sell_rate': 1, 'provider': 'SLSP', 'provider_date': None, 'stale': False, 'rate_label': 'Test'}
        with patch('services.catalogue_prices.conversion_rates', side_effect=rates):
            data = self.client.post('/api/cart/quote', json={'items': [{**self.item, 'buy_price': '10', 'buy_currency': 'EUR'}]}).json()
        self.assertIsNone(data['buy_total_quote']['amount'])
        self.assertIsNone(data['items'][0]['buy_total_quote']['amount'])
        self.assertEqual(data['buy_total_quote']['eur_quote']['amount'], 20)
        self.assertEqual(data['buy_unconverted_quantity'], 2)

    def test_guest_quote_uses_exact_raw_or_grade_prices_and_never_changes_inventory(self):
        response = self.client.post('/api/cart/quote', json={'items': [self.item, {**self.item, 'kind': 'graded', 'company': 'PSA', 'grade': '10', 'quantity': 1, 'available': True}]})
        self.assertEqual(response.status_code, 200, response.text)
        data = response.json()
        self.assertEqual(data['items'][0]['price_quote']['source_amount'], 151.26)
        self.assertEqual(data['items'][1]['price_quote']['source_amount'], 33433)
        self.assertEqual(data['total_quote']['amount'], 33735.52)
        self.assertEqual(data['total_quote']['eur_quote']['amount'], 30361.97)
        self.assertEqual(data['available_quote']['amount'], 33433)
        self.assertEqual(self.db.query(Binder).count(), 0)
        self.assertEqual(self.db.query(ChecklistEntry).count(), 0)
        self.assertIsNone(self.db.get(Setting, cart.ADMIN_PREFIX + str(self.owner.id)))

    def test_partial_available_quantities_control_totals_without_becoming_persistent(self):
        item = {**self.item, 'available_quantity': 1, 'buy_price': '5', 'buy_currency': 'USD'}
        response = self.client.post('/api/cart/quote', json={'items': [item], 'buy_percent': 70})
        self.assertEqual(response.status_code, 200, response.text)
        quote = response.json()
        self.assertEqual(quote['items'][0]['available_quantity'], 1)
        self.assertTrue(quote['items'][0]['available'])
        self.assertEqual(quote['total_quote']['amount'], 302.52)
        self.assertEqual(quote['available_quote']['amount'], 151.26)
        self.assertEqual(quote['purchase_total_quote']['amount'], 10)
        self.assertEqual(quote['available_purchase_quote']['amount'], 5)
        self.assertEqual(quote['available_buy_quote']['amount'], 5)
        self.assertEqual(quote['available_buy_at_quote']['amount'], 105.88)
        combined = self.client.post('/api/cart/quote', json={'items': [item, {**self.item, 'quantity': 1, 'available': True}]}).json()
        self.assertEqual(combined['items'][0]['quantity'], 3)
        self.assertEqual(combined['items'][0]['available_quantity'], 2)
        saved = self.client.put('/api/cart', headers=self.headers, json={'items': [item], 'revision': 0})
        self.assertEqual(saved.status_code, 200, saved.text)
        self.assertEqual(saved.json()['items'][0]['available_quantity'], 0)
        link = self.client.post('/api/cart/shares', json={'items': [item]}).json()
        self.assertEqual(self.client.get('/api/cart/shares/' + link['token']).json()['items'][0]['available_quantity'], 0)
        for count in [-1, 3, 1.5, True]:
            invalid = self.client.post('/api/cart/quote', json={'items': [{**item, 'available_quantity': count}]})
            self.assertEqual(invalid.status_code, 422, invalid.text)

    def test_private_admin_cart_is_permanent_and_stale_updates_do_not_overwrite(self):
        self.assertEqual(self.client.get('/api/cart').status_code, 401)
        self.assertEqual(self.client.put('/api/cart', json={'items': [self.item], 'revision': 0}).status_code, 401)
        before = self.client.get('/api/cart', headers=self.headers).json()
        self.assertEqual(before, {'items': [], 'revision': 0, 'buy_percent': 100})
        saved = self.client.put('/api/cart', headers=self.headers, json={'items': [self.item], 'revision': 0})
        self.assertEqual(saved.status_code, 200, saved.text)
        self.assertEqual(saved.json()['revision'], 1)
        stale = self.client.put('/api/cart', headers=self.headers, json={'items': [], 'revision': 0})
        self.assertEqual(stale.status_code, 409)
        current = self.client.get('/api/cart', headers=self.headers).json()
        self.assertEqual(current['items'][0]['quantity'], 2)
        with self.sessions() as reopened:
            self.assertEqual(cart.admin_cart(reopened, self.owner.id), current)
        self.assertEqual(self.client.put('/api/cart', headers=self.headers, json={'items': [], 'revision': 1}).status_code, 200)

    def test_available_marks_are_quote_only_and_never_saved_or_shared(self):
        body = {'items': [{**self.item, 'available': True}]}
        response = self.client.put('/api/cart', headers=self.headers, json={**body, 'revision': 0})
        self.assertEqual(response.status_code, 200, response.text)
        self.assertFalse(response.json()['items'][0]['available'])
        stored = json.loads(self.db.get(Setting, cart.ADMIN_PREFIX + str(self.owner.id)).value)
        self.assertFalse(stored['items'][0]['available'])
        shared = self.client.post('/api/cart/shares', json=body).json()
        snapshot = self.client.get('/api/cart/shares/' + shared['token']).json()
        self.assertFalse(snapshot['items'][0]['available'])
        # A link created by the previous app revision remains readable, without
        # importing someone else's availability marks.
        legacy = {**snapshot, 'items': body['items']}
        self.db.get(Setting, cart.SHARE_PREFIX + shared['token']).value = json.dumps(legacy)
        self.db.commit()
        self.assertFalse(self.client.get('/api/cart/shares/' + shared['token']).json()['items'][0]['available'])
        self.assertGreater(self.client.post('/api/cart/quote', json=body).json()['available_quote']['amount'], 0)
    def test_share_snapshots_expiry_guest_readonly_access_and_admin_cart_isolation(self):
        self.client.put('/api/cart', headers=self.headers, json={'items': [self.item], 'revision': 0})
        guest = self.client.post('/api/cart/shares', json={'items': [{**self.item, 'quantity': 1}]} )
        self.assertEqual(guest.status_code, 200, guest.text)
        value = guest.json()
        self.assertEqual(len(value['token']), 32)
        self.assertIsNotNone(value['expires_at'])
        shared = self.client.get('/api/cart/shares/' + value['token'])
        self.assertEqual(shared.status_code, 200, shared.text)
        self.assertEqual(shared.headers['cache-control'], 'no-store')
        self.assertEqual(shared.json()['items'][0]['quantity'], 1)
        self.assertEqual(self.client.put('/api/cart/shares/' + value['token'], json={'items': [], 'revision': 0}).status_code, 403)
        self.assertEqual(self.client.get('/api/cart/shares/' + 'x' * 32).status_code, 404)
        permanent = self.client.post('/api/cart/shares', headers=self.headers, json={'items': [self.item]}).json()
        self.assertIsNone(permanent['expires_at'])
        self.client.get('/api/cart/shares/' + value['token'], headers=self.headers)
        self.assertEqual(self.client.get('/api/cart', headers=self.headers).json()['items'][0]['quantity'], 2)
        stored = self.db.get(Setting, cart.SHARE_PREFIX + value['token'])
        old = json.loads(stored.value)
        old['expires_at'] = (dt.datetime.now(dt.timezone.utc) - dt.timedelta(seconds=1)).isoformat()
        stored.value = json.dumps(old)
        self.db.commit()
        self.assertEqual(self.client.get('/api/cart/shares/' + value['token']).status_code, 404)
        self.assertEqual(self.client.get('/api/cart/shares/' + permanent['token']).status_code, 200)

    def test_shared_history_records_creator_without_exposing_identity_in_public_links(self):
        admin = self.client.post('/api/cart/shares', headers=self.headers, json={'items': [self.item]}).json()
        guest = self.client.post('/api/cart/shares', json={'items': [self.item]}).json()
        self.owner.username = 'renamed'
        self.db.commit()
        result = self.client.get('/api/cart/shared-history', headers=self.headers, params={'sort': 'creator_asc'})
        self.assertEqual(result.status_code, 200, result.text)
        self.assertEqual(result.headers['cache-control'], 'no-store')
        rows = result.json()['carts']
        self.assertEqual([(row['creator_name'], row['creator_type'], row['quantity']) for row in rows], [('admin', 'admin', 2), ('Guest', 'guest', 2)])
        self.assertFalse(rows[0]['expired'])
        self.assertGreater(rows[0]['storage_bytes'], 0)
        self.assertEqual(self.client.get('/api/cart/shared-history', headers=self.headers, params={'creator': 'guest'}).json()['carts'][0]['token'], guest['token'])
        self.assertNotIn('creator', self.client.get('/api/cart/shares/' + admin['token']).json())
        detail = self.client.get('/api/cart/shared-history/' + admin['token'], headers=self.headers)
        self.assertEqual(detail.status_code, 200, detail.text)
        self.assertEqual(detail.json()['items'][0]['card']['name'], self.card.name)
        self.assertIsNotNone(detail.json()['total_quote'])
        for path in ('/api/cart/shared-history', '/api/cart/shared-history/' + admin['token']):
            self.assertEqual(self.client.get(path).status_code, 401)
        self.assertEqual(self.client.delete('/api/cart/shared-history/' + admin['token']).status_code, 401)
        self.assertEqual(self.client.get('/api/cart/shared-history', headers=self.headers, params={'sort': 'invalid'}).status_code, 422)

    def test_shared_history_pages_sorts_legacy_records_and_never_prices_unopened_carts(self):
        for index in range(45):
            value = {'items': [self.item], 'created_at': f'2026-11-{1 + index // 3:02d}T12:{index % 3:02d}:00+00:00', 'expires_at': None if index % 2 else '2099-01-01T00:00:00+00:00'}
            self.db.add(Setting(key=cart.SHARE_PREFIX + str(index).zfill(32), value=json.dumps(value)))
        self.db.add(Setting(key=cart.SHARE_PREFIX + 'broken', value='not json'))
        self.db.commit()
        with patch.object(cart, 'quote', side_effect=AssertionError('History listing must not price carts')):
            first = self.client.get('/api/cart/shared-history', headers=self.headers).json()
            second = self.client.get('/api/cart/shared-history', headers=self.headers, params={'page': 2}).json()
            oldest = self.client.get('/api/cart/shared-history', headers=self.headers, params={'sort': 'oldest'}).json()
            by_creator = self.client.get('/api/cart/shared-history', headers=self.headers, params={'sort': 'creator_desc', 'page_size': 50}).json()
        self.assertEqual(first['total'], 45)
        self.assertEqual(len(first['carts']), 20)
        self.assertFalse({row['token'] for row in first['carts']} & {row['token'] for row in second['carts']})
        self.assertEqual(first['carts'][0]['token'], str(44).zfill(32))
        self.assertEqual(oldest['carts'][0]['token'], str(0).zfill(32))
        self.assertEqual(by_creator['carts'][0]['creator_name'], 'Guest')
        self.assertEqual(by_creator['carts'][-1]['creator_name'], 'Admin')
        self.assertTrue(all(not row['creator_recorded'] for row in first['carts']))

    def test_delete_shared_history_revokes_link_removes_expiry_and_preserves_own_cart(self):
        guest = self.client.post('/api/cart/shares', json={'items': [self.item]}).json()
        self.client.put('/api/cart', headers=self.headers, json={'items': [self.item], 'revision': 0})
        self.db.add(Setting(key='cart_purchase:keep', value='{}'))
        self.db.commit()
        result = self.client.delete('/api/cart/shared-history/' + guest['token'], headers=self.headers)
        self.assertEqual(result.status_code, 200, result.text)
        self.assertTrue(result.json()['deleted'])
        self.assertEqual(self.client.get('/api/cart/shares/' + guest['token']).status_code, 404)
        self.assertEqual(self.client.get('/api/cart/shared-history/' + guest['token'], headers=self.headers).status_code, 404)
        self.assertEqual(self.db.query(Setting).filter(Setting.key.startswith(cart.EXPIRY_PREFIX), Setting.value == guest['token']).count(), 0)
        self.assertIsNotNone(self.db.get(Setting, 'cart_purchase:keep'))
        self.assertEqual(self.client.get('/api/cart', headers=self.headers).json()['items'][0]['quantity'], 2)

    def test_expired_cart_can_be_inspected_and_deleted_by_admin_only(self):
        guest = self.client.post('/api/cart/shares', json={'items': [self.item]}).json()
        stored = self.db.get(Setting, cart.SHARE_PREFIX + guest['token'])
        value = json.loads(stored.value)
        value['expires_at'] = '2000-01-01T00:00:00+00:00'
        stored.value = json.dumps(value)
        self.db.commit()
        self.assertEqual(self.client.get('/api/cart/shares/' + guest['token']).status_code, 404)
        detail = self.client.get('/api/cart/shared-history/' + guest['token'], headers=self.headers).json()
        self.assertTrue(detail['expired'])
        self.assertEqual(detail['quantity'], 2)
        self.assertEqual(self.client.delete('/api/cart/shared-history/' + guest['token'], headers=self.headers).status_code, 200)

    def test_editable_cart_supports_public_edits_clear_refill_and_shared_available_counts(self):
        response = self.client.post('/api/cart/shares', json={'items': [self.item], 'editable': True, 'availability_mode': 'shared'})
        self.assertEqual(response.status_code, 200, response.text)
        token = response.json()['token']
        url = '/api/cart/shares/' + token
        original = self.client.get(url).json()
        self.assertTrue(original['editable'])
        self.assertEqual(original['revision'], 0)
        self.assertEqual(original['availability_mode'], 'shared')
        items = [{**self.item, 'quantity': 4, 'available_quantity': 2}]
        saved = self.client.put(url, json={'items': items, 'revision': 0, 'buy_percent': 85})
        self.assertEqual(saved.status_code, 200, saved.text)
        self.assertEqual(saved.json()['items'][0]['available_quantity'], 2)
        self.assertEqual(self.client.get(url).json()['items'][0]['quantity'], 4)
        self.assertEqual(self.client.put(url, json={'items': [], 'revision': 0}).status_code, 409)
        clear = self.client.put(url, json={'items': [], 'revision': 1})
        self.assertEqual(clear.status_code, 200, clear.text)
        self.assertEqual(clear.json()['items'], [])
        self.assertEqual(clear.json()['buy_percent'], 85)
        self.assertEqual(clear.json()['expires_at'], original['expires_at'])
        refill = self.client.put(url, json={'items': [self.item], 'revision': 2})
        self.assertEqual(refill.status_code, 200, refill.text)
        self.assertEqual(self.db.query(ChecklistEntry).count(), 0)

    def test_editable_cart_keeps_admin_permanence_guest_deadline_and_immutable_metadata(self):
        guest = self.client.post('/api/cart/shares', json={'items': [], 'editable': True}).json()
        admin = self.client.post('/api/cart/shares', headers=self.headers, json={'items': [], 'editable': True}).json()
        self.assertIsNotNone(guest['expires_at'])
        self.assertIsNone(admin['expires_at'])
        for token in (guest['token'], admin['token']):
            url = '/api/cart/shares/' + token
            self.assertEqual(self.client.put(url, json={'items': [self.item], 'revision': 0, 'creator': {'type': 'admin'}}).status_code, 422)
            self.assertEqual(self.client.put(url, json={'items': [self.item], 'revision': 0, 'expires_at': None}).status_code, 422)
            saved = self.client.put(url, json={'items': [{**self.item, 'available_quantity': 1}], 'revision': 0})
            self.assertEqual(saved.status_code, 200, saved.text)
            self.assertEqual(saved.json()['items'][0]['available_quantity'], 0)  # Device mode never shares marks.
        self.assertTrue(all(row['editable'] for row in self.client.get('/api/cart/shared-history', headers=self.headers).json()['carts']))
        before = self.client.get('/api/cart/shares/' + guest['token']).json()
        stored = self.db.get(Setting, cart.SHARE_PREFIX + guest['token'])
        payload = json.loads(stored.value)
        payload['expires_at'] = '2000-01-01T00:00:00Z'
        stored.value = json.dumps(payload)
        self.db.commit()
        self.assertEqual(self.client.put('/api/cart/shares/' + guest['token'], json={'items': [], 'revision': before['revision']}).status_code, 404)
        self.assertEqual(self.client.delete('/api/cart/shared-history/' + admin['token'], headers=self.headers).status_code, 200)
        self.assertEqual(self.client.put('/api/cart/shares/' + admin['token'], json={'items': [], 'revision': 1}).status_code, 404)

    def test_snapshot_links_cannot_be_edited_and_unknown_tokens_do_not_create_carts(self):
        created = self.client.post('/api/cart/shares', json={'items': [self.item]}).json()
        token = created['token']
        for headers in ({}, self.headers):
            self.assertEqual(self.client.put('/api/cart/shares/' + token, headers=headers, json={'items': [], 'revision': 0}).status_code, 403)
        self.assertEqual(self.client.get('/api/cart/shares/' + token).json()['items'][0]['quantity'], 2)
        self.assertEqual(self.client.put('/api/cart/shares/' + 'x' * 32, json={'items': [], 'revision': 0}).status_code, 404)
        self.assertEqual(self.client.post('/api/cart/shares', json={'items': [], 'editable': False}).status_code, 422)

    def test_public_catalogue_does_not_expose_private_cards_custom_variants_or_disabled_languages(self):
        self.db.add_all([Card(id='private-custom', name='Private custom', is_custom=True, custom_owner_id=self.owner.id, lang='en'),
                         Card(id='disabled-fr', name='Hidden language', lang='fr', is_custom=False)])
        self.db.commit()
        result = self.client.get('/api/cart/catalogue').json()
        self.assertEqual([card['id'] for card in result['cards']], [self.card.id])
        details = self.client.get('/api/cart/cards/' + self.card.id)
        self.assertEqual(details.status_code, 200)
        self.assertTrue(all(not value['is_custom'] for value in details.json()['variants']))
        hinted = self.client.get('/api/cart/cards/' + self.card.id, params={'variant_hint': 'Reverse Holo'}).json()
        self.assertEqual(hinted['selected_variant_key'], self.reverse.normalized_name)
        self.assertEqual(self.client.get('/api/cart/cards/private-custom').status_code, 404)
        self.assertEqual(self.client.get('/api/cart/cards/disabled-fr').status_code, 404)
        for changes in ({'card_id': 'private-custom'}, {'variant_key': 'unconfirmed'}, {'quantity': 100}, {'quantity': True}, {'kind': 'graded', 'company': 'ACE', 'special': 'pristine'}, {'price': 1}):
            response = self.client.post('/api/cart/shares', json={'items': [{**self.item, **changes}]})
            self.assertEqual(response.status_code, 422, response.text)
        self.assertEqual(self.client.post('/api/cart/quote', json={'items': [self.item] * 201}).status_code, 422)

    def test_public_catalogue_page_sizes_keep_complete_rows_without_skipping_cards(self):
        self.db.add_all([Card(id=f'page-{index}_en', name=f'Card {index}', number=str(index),
                             set_id=self.card.set_id, lang='en', is_custom=False) for index in range(1, 42)])
        self.db.commit()
        first = self.client.get('/api/cart/catalogue', params={'page_size': 30, 'page': 1}).json()
        second = self.client.get('/api/cart/catalogue', params={'page_size': 30, 'page': 2}).json()
        self.assertEqual(first['total'], 42)
        self.assertEqual(first['page_size'], 30)
        self.assertEqual(len(first['cards']), 30)
        self.assertEqual(len(second['cards']), 12)
        self.assertEqual(len({card['id'] for card in first['cards'] + second['cards']}), 42)
        self.assertEqual(len(self.client.get('/api/cart/catalogue', params={'page_size': 42}).json()['cards']), 42)
        self.assertEqual(self.client.get('/api/cart/catalogue', params={'page_size': 101}).status_code, 422)

    def test_backup_preserves_admin_cart_and_permanent_qr_snapshot_without_schema_changes(self):
        before = {table: [column['name'] for column in inspect(self.engine).get_columns(table)] for table in inspect(self.engine).get_table_names()}
        self.client.put('/api/cart', headers=self.headers, json={'items': [self.item], 'revision': 0})
        shared = self.client.post('/api/cart/shares', headers=self.headers, json={'items': [self.item]}).json()
        snapshot = create_snapshot(self.engine, self.temp.name + '/cart-backup.sqlite3')
        copied = create_sqlite_engine('sqlite:///' + str(snapshot).replace('\\', '/'))
        try:
            initialize_schema(copied, Base.metadata)
            with sessionmaker(bind=copied)() as db:
                self.assertEqual(cart.admin_cart(db, self.owner.id)['items'][0]['quantity'], 2)
                self.assertEqual(cart.shared_cart(db, shared['token'])['items'][0]['quantity'], 2)
            self.assertEqual(before, {table: [column['name'] for column in inspect(copied).get_columns(table)] for table in inspect(copied).get_table_names()})
        finally:
            copied.dispose()

    def test_guest_share_creation_is_rate_limited(self):
        for _ in range(10):
            self.assertEqual(self.client.post('/api/cart/shares', json={'items': [self.item]}).status_code, 200)
        self.assertEqual(self.client.post('/api/cart/shares', json={'items': [self.item]}).status_code, 429)

    def test_expired_guest_snapshots_are_purged_without_touching_admin_records(self):
        guest = self.client.post('/api/cart/shares', json={'items': [self.item]}).json()
        permanent = self.client.post('/api/cart/shares', headers=self.headers, json={'items': [self.item]}).json()
        self.client.put('/api/cart', headers=self.headers, json={'items': [self.item], 'revision': 0})
        self.db.expire_all()
        self.assertEqual(cart.purge_expired(self.db, now=dt.datetime.now(dt.timezone.utc) + dt.timedelta(days=8)), 1)
        self.assertIsNone(self.db.get(Setting, cart.SHARE_PREFIX + guest['token']))
        self.assertEqual(cart.shared_cart(self.db, permanent['token'])['items'][0]['quantity'], 2)
        self.assertEqual(cart.admin_cart(self.db, self.owner.id)['items'][0]['quantity'], 2)
