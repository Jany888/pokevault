import json
import unittest
from unittest.mock import patch

from api.auth import router as auth_router
from api.prices import router as prices_router
from api.shopping_cart import router as cart_router
from models import Binder, BinderCard, Card, Setting
from services import batch_prices, pricecharting_prices as pc
from services.auth import hash_password, verify_password
from services.catalogue_prices import PricingContext
from services.catalogue_price_sync import queue_graded_prices
from services.checklists import freeze_official_variants
from services.request_limits import limiter
import test_pricecharting_prices as fixtures


class CollectorTransitionTests(unittest.TestCase):
    cache = fixtures.PriceChartingTests.cache

    def setUp(self):
        fixtures.PriceChartingTests.setUp(self)
        self.pc_mode.stop()
        # This suite explicitly exercises the administrator's TCGCollector-first
        # selection; the mixed-source default is covered separately.
        self.db.add(Setting(key='preferred_price_source', value='tcgcollector'))
        self.db.commit()
        self.client.app.include_router(auth_router, prefix='/api/auth')
        self.client.app.include_router(prices_router, prefix='/api/prices')
        self.client.app.include_router(cart_router, prefix='/api/cart')
        self.client.app.state.limiter = limiter
        self.cache()

    def tearDown(self):
        fixtures.PriceChartingTests.tearDown(self)

    def collect(self):
        rows = [{'cardVariantTypeId': 363, 'sourceName': 'TCGplayer', 'marketPrice': 2000},
                {'cardVariantTypeId': 362, 'sourceName': 'TCGplayer', 'marketPrice': 3500}]
        with patch.object(batch_prices.tcgcollector, 'price_details', return_value={self.card.tcg_card_id: rows}), \
             patch.object(pc, 'update_prices', side_effect=AssertionError('Regular prices must not call PriceCharting')):
            batch_prices.update_prices(self.db, [self.card.id])
        self.db.expire_all()

    def test_regular_variants_use_collector_usd_while_graded_uses_pricecharting(self):
        self.collect()
        pricing = PricingContext(self.db)
        raw = pricing.variant(self.reverse)
        self.assertEqual(raw['price_provider'], 'TCGCollector')
        self.assertEqual(raw['source_amount'], 35)
        self.assertEqual(raw['amount'], 35)
        self.assertEqual(raw['eur_quote']['amount'], 31.5)
        self.assertEqual(pricing.graded(self.card, self.reverse.name, 'PSA', '10')['source_amount'], 33433)
        self.assertEqual(pc.cached_variant(self.db, self.card, self.reverse.name)[0]['prices']['Ungraded'], 151.26)
        self.assertEqual(self.client.get('/api/checklists/cards/' + self.card.id, headers=self.headers).json()['pricing_provider'], 'TCGCollector')

    def test_guest_history_records_exact_reverse_variant_and_cart_raw_source(self):
        self.collect()
        response = self.client.get('/api/prices/history', params={'card_id': self.card.id, 'variant_key': self.reverse.normalized_name})
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()['points'][0]['usd'], 35)
        self.assertEqual(response.json()['points'][0]['eur_amount'], 31.5)
        self.assertFalse(response.json()['freshness']['stale'])
        self.assertIsNotNone(response.json()['freshness']['last_successful_fetch_at'])
        quoted = self.client.post('/api/cart/quote', json={'items': [{'card_id': self.card.id, 'variant_key': self.reverse.normalized_name, 'quantity': 2}]}).json()
        self.assertEqual(quoted['items'][0]['price_quote']['price_provider'], 'TCGCollector')
        self.assertEqual(quoted['total_quote']['amount'], 70)
        self.assertEqual(self.db.query(Binder).count(), 0)

    def test_english_fallback_setting_is_respected_after_switching_sources(self):
        self.collect()
        self.card.artist, self.card.hp = 'Test artist', '70'
        japanese = Card(id='tcgc999_ja', tcg_card_id='tcgc999', name=self.card.name, lang='ja', artist='Test artist', hp='70', number='8',
                        variants_detailed=self.card.variants_detailed)
        # Native prices absent; the counterpart remains the only candidate.
        japanese.variants_detailed = [{key: value for key, value in item.items() if key != 'pricing'} for item in japanese.variants_detailed]
        self.db.add(japanese)
        freeze_official_variants(japanese)
        self.db.commit()
        quote = PricingContext(self.db).collector_quote(japanese, 'Normal Holo')
        self.assertEqual(quote['fallback_language'], 'en')
        self.assertEqual(quote['source_amount'], 20)
        self.db.add(Setting(key='cross_language_price_fallback', value='false'))
        self.db.commit()
        self.assertIsNone(PricingContext(self.db).collector_quote(japanese, 'Normal Holo'))

    def test_only_owned_or_cart_graded_cards_are_queued_for_pricecharting(self):
        binder = Binder(name='Slabs', user_id=self.owner.id, binder_type='graded')
        self.db.add(binder)
        self.db.flush()
        self.db.add(BinderCard(binder_id=binder.id, card_id=self.card.id, required_quantity=1))
        pc.write(self.db, 'shopping_cart_admin:' + str(self.owner.id), {'items': [{'kind': 'graded', 'card_id': self.card.id}, {'kind': 'raw', 'card_id': 'ungraded-only'}]})
        self.db.commit()
        with patch('services.sync_jobs.enqueue') as enqueue:
            queue_graded_prices(self.db)
        self.assertEqual(enqueue.call_args.args[1], 'pricecharting_details')
        self.assertEqual(enqueue.call_args.kwargs['card_ids'], [self.card.id])
        self.assertTrue(enqueue.call_args.kwargs['details'])

    def test_password_confirmation_is_required_and_mismatches_do_not_change_hash(self):
        old, new = 'Existing-password-123', 'Changed-password-456'
        self.owner.hashed_password = hash_password(old)
        self.db.commit()
        original = self.owner.hashed_password
        for body in ({'current_password': old, 'new_password': new}, {'current_password': old, 'new_password': new, 'confirm_password': 'Different-password-123'}):
            result = self.client.put('/api/auth/me/password', headers=self.headers, json=body)
            self.assertEqual(result.status_code, 422, result.text)
            self.assertNotIn(new, result.text)
        self.db.expire_all()
        self.assertEqual(self.owner.hashed_password, original)
        success = self.client.put('/api/auth/me/password', headers=self.headers, json={'current_password': old, 'new_password': new, 'confirm_password': new})
        self.assertEqual(success.status_code, 200, success.text)
        self.db.expire_all()
        self.assertTrue(verify_password(new, self.owner.hashed_password))
        self.assertFalse(verify_password(old, self.owner.hashed_password))
        self.assertNotEqual(self.owner.hashed_password, new)

    def test_forced_password_change_also_requires_matching_confirmation(self):
        self.owner.must_change_password = True
        self.db.commit()
        original = self.owner.hashed_password
        new = 'Forced-change-password-123'
        response = self.client.put('/api/auth/me/force-password', headers=self.headers,
                                   json={'new_password': new, 'confirm_password': 'Different-password-456'})
        self.assertEqual(response.status_code, 422, response.text)
        self.db.expire_all()
        self.assertEqual(self.owner.hashed_password, original)
        self.assertTrue(self.owner.must_change_password)
        response = self.client.put('/api/auth/me/force-password', headers=self.headers,
                                   json={'new_password': new, 'confirm_password': new})
        self.assertEqual(response.status_code, 200, response.text)
        self.db.expire_all()
        self.assertTrue(verify_password(new, self.owner.hashed_password))
        self.assertFalse(self.owner.must_change_password)

    def test_catalogue_price_slice_fetches_owned_and_unowned_cards_with_collector_batches(self):
        from services.catalogue_price_sync import refresh_slice
        self.db.add(Card(id='unowned_en', tcg_card_id='tcgc999', set_id='tcgc1130', lang='en', name='Unowned'))
        self.db.commit()
        with patch.object(batch_prices, 'update_prices', return_value=[]) as refresh, \
             patch('services.sync_service.check_wishlist_alerts'), \
             patch('services.sync_service.take_portfolio_snapshot'):
            result = refresh_slice(self.db, {'created_at': pc.now()}, lambda **values: None)
        self.assertCountEqual(refresh.call_args.args[1], [self.card.id, 'unowned_en'])
        self.assertFalse(result['more'])
        self.assertEqual(result['total'], 2)

    def test_pending_old_raw_pricecharting_jobs_finish_without_source_requests(self):
        with patch.object(pc, 'update_prices') as refresh:
            result = pc.refresh_details_slice(self.db, {'card_ids': [self.card.id], 'details': False}, lambda **values: None)
        refresh.assert_not_called()
        self.assertFalse(result['more'])
        self.assertEqual(result['updated'], 0)

    def test_custom_card_manual_prices_remain_manual_after_source_switch(self):
        from services.card_values import effective_market_price
        card = Card(id='custom-test', name='Custom card', is_custom=True, lang='en', price_trend=17.5)
        self.db.add(card)
        self.db.commit()
        quote = PricingContext(self.db).card(card)
        self.assertEqual(quote['source'], 'Manual price')
        self.assertEqual(quote['source_currency'], 'EUR')
        self.assertEqual(quote['source_amount'], 17.5)
        with patch('services.catalogue_prices.conversion_rates', return_value={
            'bank_buy_rate': 1, 'bank_sell_rate': 1, 'provider': 'SLSP',
            'provider_date': '2026-11-20', 'stale': False, 'rate_label': 'Test bank',
        }):
            self.assertEqual(effective_market_price(card, 'Normal'), 17.5)
