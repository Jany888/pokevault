import datetime as dt
import json
import time
import unittest
from unittest.mock import patch
import httpx

from models import Card, Set, Setting
from services import pricecharting_prices as pc, pricecharting_raw_sync as raw, fetch_schedules, sync_jobs
from services.catalogue_prices import PricingContext, manual_price_key
import test_pricecharting_prices as fixture

HTML = '''<div class="item" data-product="1"><div class="title"><a href="/game/pokemon-dragon-frontiers/ninetales-8">Ninetales #8</a></div><div class="used-price"><span class="js-price">$10.00</span></div></div>
<div class="item" data-product="2"><div class="title"><a href="/game/pokemon-dragon-frontiers/ninetales-reverse-holo-8">Ninetales [Reverse Holo] #8</a></div><div class="used-price"><span class="js-price">$20.00</span></div></div>'''


class RawPriceSyncTests(unittest.TestCase):
    setUp = fixture.PriceChartingTests.setUp
    tearDown = fixture.PriceChartingTests.tearDown

    def production(self):
        self.pc_mode.stop()
        self.card.variants_detailed = [{**row, 'pricing': {'tcgplayer': {'unit': 'USD', 'marketPrice': 3}}} for row in self.card.variants_detailed]
        self.db.commit()

    def run_raw(self, **options):
        job = {'created_at': pc.now(), **options}
        for _ in range(8):
            result = raw.refresh_slice(self.db, job, lambda **values: job.update(values))
            job.update(result)
            if not result['more']:
                return result
        self.fail('RAW refresh did not complete')

    def test_initial_match_reads_one_set_listing_and_display_switches_from_collector_to_pricecharting(self):
        self.production()
        self.assertEqual(PricingContext(self.db).variant(self.reverse)['price_provider'], 'TCGCollector')
        with patch.object(pc.website, '_request', return_value=httpx.Response(200, text=HTML)) as fetch, \
             patch.object(pc, 'get_product', side_effect=AssertionError('RAW jobs must not fetch individual grade guides')), patch.object(pc.website, 'check_available'):
            result = self.run_raw()
        self.assertEqual(result['cards_updated'], 1)
        self.assertEqual(fetch.call_count, 1)
        self.assertEqual(fetch.call_args.kwargs['params']['currency'], 'USD')
        quote = PricingContext(self.db).variant(self.reverse)
        self.assertEqual((quote['price_provider'], quote['source_amount']), ('PriceCharting', 20))
        response = self.client.get('/api/checklists/cards/' + self.card.id, headers=self.headers)
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()['pricing_provider'], 'PriceCharting')
        summary = pc.read(self.db, 'pc_raw_refresh_summary', {})
        self.assertEqual((summary['cards_checked'], summary['cards_priced']), (1, 1))
        self.assertEqual(self.card.variants_detailed[0]['pricing']['tcgplayer']['marketPrice'], 3)

    def test_manual_sync_refreshes_raw_for_ordinary_cards_in_the_selected_collection(self):
        self.production()
        for index in range(25):
            self.db.add(Card(id=f'tcgc-scope-{index:03}_en', tcg_card_id=f'tcgc{10000 + index}', name='Example',
                             number=str(index + 1), lang='en', set_id=self.card.set_id, is_custom=False))
        self.db.add(Set(id='other_en', tcg_set_id='tcgc9000', name='Other set', lang='en'))
        self.db.add(Card(id='tcgc-other_en', tcg_card_id='tcgc9000', name='Other', number='1', lang='en', set_id='tcgc9000', is_custom=False))
        self.db.commit()
        checked, raw_jobs = [], []

        def raw_prices(db, job, progress):
            raw_jobs.append(dict(job))
            return {'more': False}

        # No graded collection exists. The standard Sync action must still
        # request RAW prices after both Collector batches have completed.
        sync_jobs.enqueue(self.db, 'catalogue', start=False, set_id='set_en', lang='en')
        with patch('services.sync_service.perform_full_sync', return_value={'status': 'success'}), \
             patch('services.catalogue_image_downloads.refresh_slice', return_value={'more': False}), \
             patch('services.catalogue_sync.refresh_slice', return_value={'more': False}), \
             patch('services.batch_prices.update_prices', side_effect=lambda db, ids, **kwargs: checked.extend(ids) or []) as collector, \
             patch.object(raw, 'refresh_slice', side_effect=raw_prices), \
             patch('services.sync_service.take_portfolio_snapshot'), patch('services.sync_service.check_wishlist_alerts'):
            sync_jobs.drain(self.engine)
        self.assertEqual(collector.call_count, 2)
        self.assertEqual(len(checked), 26)
        self.assertNotIn('tcgc-other_en', checked)
        self.assertEqual(len(raw_jobs), 1)
        self.assertEqual((raw_jobs[0]['set_id'], raw_jobs[0]['lang']), ('set_en', 'en'))
        self.assertEqual(sync_jobs.state(self.db)['queue'], [])

    def test_scheduled_collector_refresh_does_not_add_extra_pricecharting_requests(self):
        from services.catalogue_price_sync import refresh_slice
        self.production()
        for options in ({'automatic': True}, {'schedule_run': True}):
            with self.subTest(options=options), patch('services.batch_prices.update_prices', return_value=[]), \
                 patch.object(sync_jobs, 'enqueue') as enqueue, patch('services.sync_service.take_portfolio_snapshot'), \
                 patch('services.sync_service.check_wishlist_alerts'):
                refresh_slice(self.db, {'created_at': pc.now(), **options}, lambda **values: None)
            enqueue.assert_not_called()

    def test_manual_prices_grade_values_and_pending_links_are_preserved(self):
        self.production()
        pc.write(self.db, pc.PRODUCT_PREFIX + pc.digest(fixture.URL), {'url': fixture.URL, 'title': 'Ninetales [Reverse Holo] #8', 'prices': {'Ungraded': 5, 'PSA 10': 99}, 'checked_at': '2020-01-01T00:00:00Z'})
        pc.write(self.db, manual_price_key(self.card.id, self.reverse.normalized_name), {'amount': 8, 'currency': 'USD'})
        first = self.card.checklist_variants[0]
        pending = {'url': fixture.URL.replace('reverse-holo-', ''), 'manual': True, 'validated': False, 'status': 'pending'}
        pc.write(self.db, pc.match_key(self.card.id, first.name), pending)
        self.db.commit()
        with patch.object(pc.website, '_request', return_value=httpx.Response(200, text=HTML)), patch.object(pc.website, 'check_available'), \
             patch.object(pc, 'get_product', side_effect=AssertionError('No full guides in RAW matching')):
            self.run_raw()
        self.assertEqual(pc.read(self.db, pc.PRODUCT_PREFIX + pc.digest(fixture.URL), {})['prices'], {'Ungraded': 20, 'PSA 10': 99})
        self.assertEqual(PricingContext(self.db).variant(self.reverse)['price_provider'], 'Manual')
        self.assertEqual(pc.read(self.db, pc.match_key(self.card.id, first.name), {}), pending)

    def test_scope_resumption_and_set_cache_prevent_repeated_requests(self):
        self.production()
        self.db.add_all([Card(id=f'tcgc-extra-{index:03}_en', tcg_card_id=f'tcgc{index + 10000}', name='Ninetales', number='8', set_id=self.card.set_id, lang='en', is_custom=False, variants_normal=True) for index in range(100)])
        self.db.add(Card(id='other_ja', tcg_card_id='tcgc99999', name='Other language', lang='ja', set_id=self.card.set_id, is_custom=False))
        self.db.commit()
        with patch.object(pc.website, '_request', return_value=httpx.Response(200, text=HTML)) as fetch, patch.object(pc.website, 'check_available'):
            result = self.run_raw(set_id='set_en')
        self.assertEqual(result['current'], 101)
        self.assertEqual(fetch.call_count, 1)
        self.assertIsNone(self.db.get(Setting, 'pc_price_attempt:other_ja'))

    def test_resumption_walks_collections_in_order_without_missing_or_repeating_cards(self):
        self.production()
        self.db.add(Set(id='second_en', tcg_set_id='tcgc9000', name='Second set', lang='en'))
        for index in range(200):
            self.db.add(Card(id=f'tcgc-mixed-{index:03}_en', tcg_card_id=f'tcgc{10000 + index}', name='Example', number='1', lang='en',
                             set_id=self.card.set_id if index % 2 else 'tcgc9000', is_custom=False))
        self.db.commit()
        calls = []
        def update(db, ids, **kwargs):
            calls.extend(ids)
            return []
        with patch.object(pc, 'update_prices', side_effect=update), patch.object(pc.website, 'check_available'):
            self.assertEqual(self.run_raw()['current'], 201)
        self.assertEqual(len(calls), len(set(calls)))
        sources = dict(self.db.query(Card.id, Card.set_id))
        self.assertEqual([sources[key] for key in calls], sorted(sources[key] for key in calls))

    def test_raw_schedule_is_explicit_daily_and_job_is_queued_without_existing_price_matches(self):
        self.production()
        config = fetch_schedules.configuration(self.db)
        self.assertEqual(config['pricecharting_raw']['label'], 'PriceCharting RAW prices')
        self.assertEqual(config['pricecharting_raw']['interval_minutes'], 1440)
        fetch_schedules.save(self.db, 'pricecharting_raw', 2880, False)
        self.assertEqual(fetch_schedules.submit(self.db, 'pricecharting_raw', automatic=True)['status'], 'disabled')
        self.assertEqual(fetch_schedules.submit(self.db, 'pricecharting_raw')['status'], 'queued')
        queued = sync_jobs.state(self.db)['queue'][0]
        self.assertEqual(queued['kind'], 'pricecharting_raw')
        self.assertNotIn('card_ids', queued)

    def test_source_pause_defers_raw_without_stopping_collector_and_raw_cancel_still_works(self):
        self.production()
        raw_job = sync_jobs.enqueue(self.db, 'pricecharting_raw', start=False)
        sync_jobs.enqueue(self.db, 'metadata', start=False, groups=['metadata'])
        blocked = pc.website.PriceChartingBlocked('cloudflare_challenge', 403, time.time() + 3600)
        with patch.object(raw, 'refresh_slice', side_effect=blocked), patch('services.catalogue_sync.refresh_slice', return_value={'more': False}) as metadata:
            sync_jobs.drain(self.engine)
        metadata.assert_called_once()
        queued = sync_jobs.state(self.db)['queue']
        self.assertEqual(queued[0]['kind'], 'pricecharting_raw')
        self.assertEqual(queued[0]['provider_reason'], 'cloudflare_challenge')
        sync_jobs.cancel(self.db, raw_job['job_id'])
        self.assertEqual(sync_jobs.state(self.db)['queue'], [])

    def test_admin_can_queue_scoped_raw_job_through_api_and_guest_cannot(self):
        from api.sync import router
        self.production()
        self.client.app.include_router(router, prefix='/api/sync')
        body = {'kind': 'pricecharting_raw', 'set_id': 'set_en'}
        self.assertEqual(self.client.post('/api/sync/jobs', json=body).status_code, 401)
        response = self.client.post('/api/sync/jobs', headers=self.headers, json=body)
        self.assertEqual(response.status_code, 200, response.text)
        job = sync_jobs.state(self.db)['queue'][0]
        self.assertEqual((job['kind'], job['set_id']), ('pricecharting_raw', 'set_en'))
        def start(value):
            value['active'] = value['queue'].pop(0)
        sync_jobs._change(self.engine, start)
        self.assertTrue(self.client.get('/api/sync/status', headers=self.headers).json()['is_price_sync_running'])
        self.db.get(Setting, 'tcgdex_sync_languages').value = 'en,ja,ko'
        self.db.commit()
        self.assertEqual(self.client.post('/api/sync/jobs', headers=self.headers, json={'kind': 'pricecharting_raw', 'lang': 'ko'}).status_code, 422)

    def test_failed_listing_keeps_a_previously_matched_quote(self):
        self.production()
        mapping = {'card_id': self.card.id, 'url': fixture.URL, 'status': 'matched', 'validated': True}
        pc.write(self.db, pc.match_key(self.card.id, self.reverse.name), mapping)
        pc.write(self.db, pc.PRODUCT_PREFIX + pc.digest(fixture.URL), {'url': fixture.URL, 'prices': {'Ungraded': 12}, 'checked_at': pc.now()})
        self.db.commit()
        with patch.object(pc, 'get_index', side_effect=pc.website.ArtworkUnavailable('Source unavailable')), patch.object(pc.website, 'check_available'):
            self.run_raw()
        self.assertEqual(pc.read(self.db, pc.match_key(self.card.id, self.reverse.name), {}), mapping)
        self.assertEqual(PricingContext(self.db).variant(self.reverse)['source_amount'], 12)
