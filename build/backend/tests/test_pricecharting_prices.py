import datetime as dt
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import httpx
from fastapi import Depends, FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.orm import sessionmaker

from api.auth import require_admin_api_access
from api.checklists import router as checklists_router
from api.graded_collections import router as graded_router
from api.pricecharting import router as pricing_router
from database import Base, get_db
from models import Binder, BinderCard, Card, CardVariant, Set, Setting, User
from services import pricecharting_prices as pc
from services.auth import create_access_token
from services.catalogue_prices import PricingContext
from services.checklists import freeze_official_variants
from services.sqlite_database import create_snapshot, create_sqlite_engine, initialize_schema

URL = 'https://www.pricecharting.com/game/pokemon-dragon-frontiers/ninetales-reverse-holo-8'


class PriceChartingTests(unittest.TestCase):
    def setUp(self):
        self.pc_mode = patch.object(pc, 'enabled', return_value=True)
        self.pc_mode.start()
        self.temp = tempfile.TemporaryDirectory()
        self.engine = create_sqlite_engine('sqlite:///' + (Path(self.temp.name) / 'test.sqlite3').as_posix())
        initialize_schema(self.engine, Base.metadata)
        self.sessions = sessionmaker(bind=self.engine)
        self.db = self.sessions()
        self.owner = User(username='admin', role='admin', hashed_password='unused', is_active=True)
        self.db.add(self.owner)
        self.db.add_all([Set(id='set_en', tcg_set_id='tcgc1130', name='EX Dragon Frontiers', lang='en', printed_total=101),
                         Setting(key='currency', value='USD'), Setting(key='tcgdex_sync_languages', value='en,ja')])
        self.card = Card(id='tcgc3332_en', tcg_card_id='tcgc3332', set_id='tcgc1130', name='Ninetales', number='8', lang='en', price_tcg_normal_market=99999,
                         variants_detailed=[{'variantId': 'tcgc:363', 'type': 'holo', 'label': 'Normal Holo'}, {'variantId': 'tcgc:362', 'type': 'holo', 'label': 'Expansion Stamp Holo'}])
        self.db.add(self.card)
        freeze_official_variants(self.card)
        self.db.commit()
        self.reverse = self.card.checklist_variants[1]
        self.headers = {'Authorization': 'Bearer ' + create_access_token({'sub': str(self.owner.id), 'role': 'admin'})}
        app = FastAPI(dependencies=[Depends(require_admin_api_access)])
        app.include_router(checklists_router, prefix='/api/checklists')
        app.include_router(graded_router, prefix='/api/graded')
        app.include_router(pricing_router, prefix='/api/pricecharting')

        def get_test_db():
            with self.sessions() as db:
                yield db

        app.dependency_overrides[get_db] = get_test_db
        self.client = TestClient(app)
        self.kick = patch('services.sync_jobs.kick')
        self.kick.start()
        # Price conversion has its own existing bank-rate tests. Keep this
        # fixture in USD, with a deterministic USD/EUR companion conversion.
        self.rates = patch('services.catalogue_prices.get_snapshot', return_value={})
        self.rates.start()
        self.conversion = patch('services.catalogue_prices.conversion_rates', side_effect=lambda source, target, **kwargs: {
            'bank_buy_rate': 1 if target == 'USD' else .8, 'bank_sell_rate': 1 if target == 'USD' else 1,
            'provider': 'SLSP', 'provider_date': '2026-11-20', 'stale': False, 'rate_label': 'Test bank'})
        self.conversion.start()

    def tearDown(self):
        self.pc_mode.stop()
        self.conversion.stop()
        self.rates.stop()
        self.kick.stop()
        self.client.close()
        self.db.close()
        self.engine.dispose()
        self.temp.cleanup()

    def cache(self):
        with patch.object(pc.website, '_request', side_effect=pc.website.ArtworkUnavailable('blocked')):
            pc.update_prices(self.db, [self.card.id], details=True)
        self.db.expire_all()

    def test_switch_uses_pricecharting_raw_not_previous_tcgplayer_values_and_preserves_fields(self):
        self.assertIsNone(PricingContext(self.db).variant(self.reverse))
        self.cache()
        pricing = PricingContext(self.db)
        quote = pricing.variant(self.reverse)
        self.assertEqual(quote['source'], 'PriceCharting · RAW (ungraded)')
        self.assertEqual(quote['source_amount'], 151.26)
        self.assertEqual(quote['amount'], 151.26)
        self.assertEqual(quote['eur_quote']['amount'], 136.13)
        self.assertEqual(self.card.price_tcg_normal_market, 99999)
        self.assertEqual(quote['source_url'], URL)

    def test_company_guides_distinguish_psa_cgc_and_unavailable_ace(self):
        self.cache()
        pricing = PricingContext(self.db)
        psa = pricing.graded(self.card, self.reverse.name, 'PSA', '10')
        cgc = pricing.graded(self.card, self.reverse.name, 'CGC', '10')
        self.assertEqual(psa['source_amount'], 33433)
        self.assertEqual(cgc['source_amount'], 3798.20)
        self.assertIsNone(pricing.graded(self.card, self.reverse.name, 'ACE', '10'))
        estimate = pricing.graded(self.card, self.reverse.name, 'ACE', '9')
        self.assertTrue(estimate['grade_estimate'])
        self.assertEqual(estimate['price_scope'], 'all_companies')
        self.assertEqual(estimate['source_amount'], 1499)

    def test_parser_reads_the_published_full_guide_and_does_not_use_change_or_sales_prices(self):
        html = '<link rel="canonical" href="' + URL + '"><div id="full-prices"><h2>Full Price Guide: Ninetales [Reverse Holo] #8 (Pokemon Dragon Frontiers)</h2><table><tr><td>Ungraded</td><td>$151.26</td></tr><tr><td>ACE 10</td><td>-</td></tr><tr><td>CGC 10 Pristine</td><td>$14,700.00</td></tr></table></div><table><tr><td>PSA 10 recent sale</td><td>$999.00</td></tr></table>'
        parsed = pc.parse_product(html, URL)
        self.assertEqual(parsed['prices'], {'Ungraded': 151.26, 'ACE 10': None, 'CGC 10 Pristine': 14700})
        self.assertTrue(parsed['full'])
        with self.assertRaises(ValueError):
            pc.product_url('https://evil.test/game/pokemon-test/card')

    def test_graded_collections_support_multiple_grades_same_printing_private_totals_and_deletion(self):
        self.cache()
        response = self.client.post('/api/checklists/lists', headers=self.headers, json={'name': 'My slabs', 'type': 'graded'})
        self.assertEqual(response.status_code, 200, response.text)
        list_id = response.json()['id']
        base = {'card_id': self.card.id, 'variant_key': self.reverse.normalized_name, 'company': 'PSA', 'grade': '10', 'certificate': '12345'}
        first = self.client.post(f'/api/graded/lists/{list_id}/cards', headers=self.headers, json=base)
        self.assertEqual(first.status_code, 200, first.text)
        second = self.client.post(f'/api/graded/lists/{list_id}/cards', headers=self.headers, json={**base, 'company': 'CGC', 'certificate': '67890'})
        self.assertEqual(second.status_code, 200, second.text)
        detail = self.client.get(f'/api/checklists/lists/{list_id}', headers=self.headers).json()
        self.assertEqual(len(detail['entries']), 2)
        self.assertEqual(detail['list']['owned_quantity'], 2)
        self.assertEqual(detail['list']['owned_value'], 37231.2)
        self.assertEqual(self.client.get(f'/api/checklists/lists/{list_id}').status_code, 404)
        self.assertEqual(self.client.get('/api/checklists/lists').json(), [])
        summary = self.client.get('/api/checklists/summary', headers=self.headers).json()
        self.assertEqual(summary['graded_value'], 37231.2)
        self.assertEqual(summary['total_value'], 37231.2)
        self.assertEqual(summary['unique_cards'], 1)
        self.assertEqual(summary['total_cards'], 2)
        entry_id = first.json()['id']
        changed = self.client.put(f'/api/graded/lists/{list_id}/cards/{entry_id}', headers=self.headers, json={**base, 'grade': '9'})
        self.assertTrue(changed.json()['price_quote']['grade_estimate'])
        self.assertEqual(self.client.delete(f'/api/graded/lists/{list_id}/cards/{entry_id}', headers=self.headers).status_code, 200)
        self.assertIsNone(self.db.get(Setting, 'graded_card:' + str(entry_id)))

    def test_publishing_graded_collection_exposes_only_visible_cards_and_can_be_revoked(self):
        from services.list_covers import save
        self.cache()
        created = self.client.post('/api/checklists/lists', headers=self.headers, json={'name': 'Published slabs', 'type': 'graded'}).json()
        self.assertFalse(created['is_public'])
        list_id = created['id']
        base = {'card_id': self.card.id, 'variant_key': self.reverse.normalized_name, 'company': 'PSA', 'grade': '10', 'certificate': 'PUBLIC-CERT', 'notes': 'Private purchase notes'}
        slab = self.client.post(f'/api/graded/lists/{list_id}/cards', headers=self.headers, json=base).json()
        private = self.client.post('/api/checklists/lists', headers=self.headers, json={'name': 'Private slabs', 'type': 'graded'}).json()
        self.client.post(f'/api/graded/lists/{private["id"]}/cards', headers=self.headers, json={**base, 'company': 'CGC', 'certificate': 'PRIVATE-CERT'})
        save(self.db, list_id, b'cover image bytes', 'image/jpeg')
        self.db.commit()
        self.assertEqual(self.client.get(f'/api/checklists/lists/{list_id}').status_code, 404)
        published = self.client.put(f'/api/checklists/lists/{list_id}', headers=self.headers, json={'is_public': True})
        self.assertEqual(published.status_code, 200, published.text)
        self.assertTrue(published.json()['is_public'])
        lists = self.client.get('/api/checklists/lists').json()
        self.assertEqual([item['id'] for item in lists], [list_id])
        guest = self.client.get(f'/api/checklists/lists/{list_id}').json()
        self.assertEqual(guest['entries'][0]['company'], 'PSA')
        self.assertEqual(guest['entries'][0]['certificate'], 'PUBLIC-CERT')
        self.assertEqual(guest['entries'][0]['notes'], '')
        self.assertNotIn('Private purchase notes', json.dumps(guest))
        self.assertNotIn('PRIVATE-CERT', json.dumps(guest))
        self.assertEqual(guest['entries'][0]['price_quote']['source_amount'], 33433)
        self.assertEqual(self.client.get(guest['list']['image_url']).content, b'cover image bytes')
        owner = self.client.get(f'/api/checklists/lists/{list_id}', headers=self.headers).json()
        self.assertEqual(owner['entries'][0]['notes'], base['notes'])
        total = self.client.get('/api/checklists/summary').json()
        self.assertEqual(total['graded_count'], 1)
        self.assertEqual(total['graded_value'], 33433)
        self.assertEqual(total['total_cards'], 1)
        self.assertEqual(total['unique_cards'], 1)
        self.assertIn(self.client.post(f'/api/graded/lists/{list_id}/cards', json=base).status_code, (401, 403))
        self.assertIn(self.client.put(f'/api/graded/lists/{list_id}/cards/{slab["id"]}', json=base).status_code, (401, 403))
        self.assertIn(self.client.delete(f'/api/graded/lists/{list_id}/cards/{slab["id"]}').status_code, (401, 403))
        self.assertIn(self.client.put(f'/api/checklists/lists/{list_id}', json={'is_public': False}).status_code, (401, 403))
        self.assertIn(self.client.delete(f'/api/checklists/lists/{list_id}').status_code, (401, 403))
        self.assertEqual(self.client.put(f'/api/checklists/lists/{list_id}', headers=self.headers, json={'is_public': False}).status_code, 200)
        self.assertEqual(self.client.get(f'/api/checklists/lists/{list_id}').status_code, 404)
        self.assertEqual(self.client.get(guest['list']['image_url']).status_code, 404)
        self.assertEqual(self.client.get('/api/checklists/lists').json(), [])
        self.assertEqual(self.client.get('/api/checklists/summary').json()['graded_value'], 0)
        self.assertEqual(len(self.client.get(f'/api/checklists/lists/{list_id}', headers=self.headers).json()['entries']), 1)
        deck = self.client.post('/api/checklists/lists', headers=self.headers, json={'name': 'Private deck', 'type': 'deck'}).json()
        self.assertEqual(self.client.put(f'/api/checklists/lists/{deck["id"]}', headers=self.headers, json={'is_public': True}).status_code, 422)

    def test_grading_validation_and_unauthorized_writes(self):
        self.db.add(Binder(name='Private', binder_type='graded', user_id=self.owner.id))
        self.db.commit()
        list_id = self.db.query(Binder).one().id
        base = {'card_id': self.card.id, 'variant_key': self.reverse.normalized_name, 'company': 'PSA', 'grade': '10'}
        self.assertIn(self.client.post(f'/api/graded/lists/{list_id}/cards', json=base).status_code, (401, 403))
        for changed in [{'grade': '11'}, {'company': 'fake'}, {'special': 'pristine'}, {'quantity': 2, 'certificate': 'one-cert'}]:
            self.assertEqual(self.client.post(f'/api/graded/lists/{list_id}/cards', headers=self.headers, json={**base, **changed}).status_code, 422)
        self.assertEqual(self.db.query(BinderCard).count(), 0)

    def test_full_database_snapshot_preserves_guides_and_grade_records_without_schema_changes(self):
        self.cache()
        self.db.add(Binder(name='Slabs', binder_type='graded', user_id=self.owner.id))
        self.db.commit()
        list_id = self.db.query(Binder).one().id
        result = self.client.post(f'/api/graded/lists/{list_id}/cards', headers=self.headers, json={'card_id': self.card.id, 'variant_key': self.reverse.normalized_name, 'company': 'BGS', 'grade': '10', 'special': 'black'})
        self.assertEqual(result.status_code, 200, result.text)
        snapshot = create_snapshot(self.engine, Path(self.temp.name) / 'backup.sqlite3')
        restored = create_sqlite_engine('sqlite:///' + snapshot.as_posix())
        with sessionmaker(bind=restored)() as db:
            self.assertEqual(db.query(BinderCard).count(), 1)
            self.assertEqual(json.loads(db.get(Setting, 'graded_card:' + str(result.json()['id'])).value)['special'], 'black')
            self.assertEqual(PricingContext(db).graded(db.get(Card, self.card.id), self.reverse.name, 'BGS', '10', 'black')['source_amount'], 217315)
        restored.dispose()

    def test_english_price_fallback_is_marked_and_can_be_disabled(self):
        self.cache()
        self.card.artist, self.card.hp = 'test artist', '70'
        japanese = Card(id='tcgc_other_ja', tcg_card_id='tcgc_other', name='Ninetales', number='20', lang='ja', artist='test artist', hp='70', variants_detailed=self.card.variants_detailed)
        self.db.add(japanese)
        freeze_official_variants(japanese)
        self.db.commit()
        price = PricingContext(self.db).variant(japanese.checklist_variants[1])
        self.assertEqual(price['fallback_language'], 'en')
        self.assertEqual(price['source_amount'], 151.26)
        self.db.add(Setting(key='cross_language_price_fallback', value='false'))
        self.db.commit()
        self.assertIsNone(PricingContext(self.db).variant(japanese.checklist_variants[1]))

    def test_old_provider_timestamps_do_not_delay_the_first_pricecharting_sync(self):
        from services.sync_service import _price_sync_plan
        binder = Binder(name='Tracked', binder_type='binder', user_id=self.owner.id)
        self.db.add(binder)
        self.db.flush()
        self.db.add(BinderCard(binder_id=binder.id, card_id=self.card.id, required_quantity=1))
        self.card.last_price_sync_attempt_at = dt.datetime.utcnow()
        self.card.last_price_sync_success_at = self.card.last_price_sync_attempt_at
        self.db.commit()
        self.assertIn(self.card.id, _price_sync_plan(self.db, provider_prefix='tcgc')['ids'])

    def test_manual_mapping_needs_real_identity_and_finish_before_it_can_supply_a_price(self):
        body = {'variant_key': self.reverse.normalized_name, 'url': URL.replace('ninetales-reverse-holo-8', 'ninetales-8')}
        response = self.client.put('/api/pricecharting/cards/' + self.card.id + '/mapping', json=body, headers=self.headers)
        self.assertEqual(response.status_code, 200)
        self.assertIsNone(PricingContext(self.db).variant(self.reverse))
        with patch.object(pc.website, '_request', side_effect=pc.website.ArtworkUnavailable('blocked')):
            pc.update_prices(self.db, [self.card.id], details=True)
        self.db.expire_all()
        record = pc.read(self.db, pc.match_key(self.card.id, self.reverse.name), {})
        self.assertEqual(record['status'], 'review')
        self.assertIn('finish', record['reason'])
        self.assertIsNone(PricingContext(self.db).variant(self.reverse))

    def test_raw_price_refresh_preserves_a_good_cached_quote_when_the_source_is_unpriced(self):
        self.cache()
        mapping = pc.read(self.db, pc.match_key(self.card.id, self.reverse.name), {})
        product = pc.read(self.db, pc.PRODUCT_PREFIX + pc.digest(mapping['url']), {})
        old_date = product['checked_at']
        row = pc._index_row({'title': 'Ninetales [Reverse Holo] #8', 'url': URL, 'raw': '-'}, 'https://www.pricecharting.com/console/pokemon-dragon-frontiers')
        with patch.object(pc, 'get_index', return_value=[row]):
            pc.update_prices(self.db, [self.card.id])
        self.assertEqual(PricingContext(self.db).variant(self.reverse)['source_amount'], 151.26)
        self.assertEqual(pc.read(self.db, pc.PRODUCT_PREFIX + pc.digest(URL), {})['checked_at'], old_date)

    def test_provider_failures_leave_review_records_instead_of_using_tcgplayer_prices(self):
        self.db.get(Set, 'set_en').name = 'Uncached set'
        self.db.commit()
        with patch.object(pc, 'get_index', side_effect=pc.website.ArtworkUnavailable('Source refused request (403)')):
            result = pc.update_prices(self.db, [self.card.id])
        self.assertEqual(result, [])
        record = pc.read(self.db, pc.match_key(self.card.id, self.reverse.name), {})
        self.assertEqual(record['status'], 'review')
        self.assertIn('403', record['reason'])
        self.assertIsNone(PricingContext(self.db).variant(self.reverse))
        self.assertIsNotNone(self.db.get(Setting, 'pc_price_attempt:' + self.card.id))

    def test_set_mapping_requires_matching_language_and_queues_a_scoped_refresh(self):
        from services.sync_jobs import state
        response = self.client.put('/api/pricecharting/sets/set_en', headers=self.headers, json={'url': 'https://www.pricecharting.com/console/pokemon-dragon-frontiers'})
        self.assertEqual(response.status_code, 200, response.text)
        queued = state(self.db)['queue']
        self.assertEqual(queued[0]['kind'], 'pricecharting_raw')
        self.assertEqual(queued[0]['set_id'], 'set_en')
        self.assertTrue(queued[0]['replace'])
        self.assertEqual(self.client.put('/api/pricecharting/sets/set_en', headers=self.headers, json={'url': 'https://www.pricecharting.com/console/pokemon-japanese-test'}).status_code, 422)
        self.assertIn(self.client.get('/api/pricecharting/sets').status_code, (401, 403))

    def test_large_price_refresh_uses_bounded_database_batches(self):
        ids = [str(value) for value in range(901)]
        with patch.object(pc, '_update_price_batch', side_effect=lambda db, keys, **kwargs: keys) as batch:
            updated = pc.update_prices(self.db, ids)
        self.assertEqual(updated, ids)
        self.assertEqual([len(call.args[1]) for call in batch.call_args_list], [400, 400, 101])

    def test_detail_job_yields_and_keeps_parent_progress_in_cards(self):
        job = {'card_ids': ['a', 'b', 'c'], 'current': 0}
        with patch.object(pc, 'update_prices', return_value=['a', 'b']):
            result = pc.refresh_details_slice(self.db, job, lambda **values: job.update(values))
        self.assertTrue(result['more'])
        self.assertEqual((job['current'], job['total']), (2, 3))

    def test_all_card_response_models_identify_pricecharting_and_default_to_raw(self):
        from schemas import CardBase
        self.cache()
        response = CardBase.model_validate(self.card).model_dump()
        self.assertEqual(response['pricing_provider'], 'PriceCharting')
        self.assertEqual(response['price_quote']['price_condition'], 'RAW (ungraded)')
        self.assertEqual(response['variant_price_quotes']['Expansion Stamp Holo']['source_amount'], 151.26)

    def test_yen_display_keeps_euro_and_uses_unrounded_pricecharting_totals(self):
        self.cache()
        def rates(source, target, **kwargs):
            buy, sell = (145, 150) if target == 'JPY' else (.8, 1)
            return {'bank_buy_rate': buy, 'bank_sell_rate': sell, 'provider': 'SLSP', 'provider_date': '2026-11-20', 'stale': False, 'rate_label': 'Test bank'}
        with patch('services.catalogue_prices.conversion_rates', side_effect=rates):
            pricing = PricingContext(self.db, currency='JPY')
            quoted = pricing.variant(self.reverse)
            self.assertEqual(quoted['amount'], 22310.85)
            self.assertEqual(quoted['eur_quote']['amount'], 136.13)
            self.assertEqual(pricing.total([(quoted, 3)])['eur_quote']['amount'], 408.4)

    def test_legacy_finish_names_and_review_rows_use_the_confirmed_variant_identity(self):
        self.cache()
        pricing = PricingContext(self.db)
        self.assertEqual(pricing.pc_quote(self.card, 'Reverse Holo')['source_amount'], 151.26)
        guide = self.client.get('/api/pricecharting/cards/' + self.card.id, params={'variant_key': 'reverse holo'}, headers=self.headers)
        self.assertEqual(guide.json()['variant_key'], self.reverse.normalized_name)
        pc.write(self.db, pc.match_key(self.card.id, self.reverse.name), {'card_id': self.card.id, 'variant': self.reverse.name, 'variant_id': self.reverse.id, 'status': 'review'})
        self.db.commit()
        rows = self.client.get('/api/pricecharting/reviews', headers=self.headers).json()['items']
        self.assertEqual(rows[0]['variant_key'], self.reverse.normalized_name)

    def test_graded_totals_keep_the_general_estimate_indicator(self):
        self.cache()
        pricing = PricingContext(self.db)
        estimated = pricing.graded(self.card, self.reverse.name, 'PSA', '9')
        group = pricing.total([(estimated, 2)])
        combined = pricing.total([(group, 1)])
        self.assertTrue(group['includes_grade_estimates'])
        self.assertTrue(combined['includes_grade_estimates'])

    def test_price_index_pagination_and_partial_failures_keep_verified_raw_rows(self):
        url = 'https://www.pricecharting.com/console/pokemon-test-source'
        html = '<div class="item" data-product="1"><div class="title"><a href="/game/pokemon-test-source/pikachu-1">Pikachu #1</a></div><div class="used-price"><span class="js-price">$12.34</span></div></div><form class="js-next-page"><input name="cursor" value="150"></form>'
        for blocked in (False, True):
            requests = []
            def respond(request):
                requests.append(request)
                if request.url.params.get('format') == 'json':
                    if blocked:
                        return httpx.Response(403, text='Refused')
                    return httpx.Response(200, json={'products': [{'productName': 'Raichu #2', 'consoleUri': 'pokemon-test-source', 'productUri': 'raichu-2', 'price1': '$45.67'}]})
                return httpx.Response(200, text=html)
            with httpx.Client(transport=httpx.MockTransport(respond)) as client, \
                 patch.object(pc.website, 'fetch_get', side_effect=lambda client, target, source=None, **kwargs: client.get(target, **kwargs)), \
                 patch.object(pc.website, '_blocked_until', 0), patch.object(pc.website, '_next_request', 0), patch.object(pc.website.time, 'sleep'):
                rows = pc.get_index(self.db, url, client=client, refresh=True)
            self.assertEqual(len(rows), 1 if blocked else 2)
            self.assertEqual(rows[0]['prices']['Ungraded'], 12.34)
            self.assertTrue(all(request.url.params['currency'] == 'USD' for request in requests))

    def test_a_pending_manual_link_cannot_reuse_another_cards_raw_only_cache(self):
        wrong_url = URL.replace('ninetales-reverse-holo-8', 'charizard-gold-star-100')
        pc.write(self.db, pc.PRODUCT_PREFIX + pc.digest(wrong_url), {'url': wrong_url, 'title': 'Charizard [Gold Star] #100', 'prices': {'Ungraded': 9999}, 'checked_at': pc.now()})
        self.db.commit()
        self.client.put('/api/pricecharting/cards/' + self.card.id + '/mapping', json={'variant_key': self.reverse.normalized_name, 'url': wrong_url}, headers=self.headers)
        with patch.object(pc.website, '_request', side_effect=pc.website.ArtworkUnavailable('blocked')):
            pc.update_prices(self.db, [self.card.id], details=True)
        self.db.expire_all()
        self.assertIsNone(PricingContext(self.db).variant(self.reverse))
        self.assertEqual(pc.read(self.db, pc.match_key(self.card.id, self.reverse.name), {})['status'], 'review')

    def test_a_truncated_set_index_is_retried_before_the_normal_cache_interval(self):
        url = 'https://www.pricecharting.com/console/pokemon-test-source'
        self.db.add(Setting(key='price_sync_interval_minutes', value='1440'))
        pc.write(self.db, 'pc_price_index:' + pc.digest(url), {'checked_at': pc.now(), 'complete': False,
                 'records': [{'title': 'Pikachu #1', 'url': '/game/pokemon-test-source/pikachu-1', 'raw': '$1.00'}]})
        pc.write(self.db, 'pc_price_index_attempt:' + pc.digest(url), {'checked_at': pc.now()})
        self.db.commit()
        html = '<div class="item" data-product="2"><div class="title"><a href="/game/pokemon-test-source/raichu-2">Raichu #2</a></div></div>'
        with patch.object(pc.website, '_request', return_value=httpx.Response(200, text=html)) as fetch:
            rows = pc.get_index(self.db, url)
        fetch.assert_called_once()
        self.assertEqual(rows[0]['title'], 'Raichu #2')
        self.assertTrue(pc.read(self.db, 'pc_price_index:' + pc.digest(url), {})['complete'])

    def test_an_older_set_cache_cannot_replace_a_newer_product_price(self):
        self.cache()
        key = pc.PRODUCT_PREFIX + pc.digest(URL)
        product = pc.read(self.db, key, {})
        product['prices']['Ungraded'] = 200
        product['checked_at'] = pc.now()
        pc.write(self.db, key, product)
        self.db.commit()
        row = pc._index_row({'title': 'Ninetales [Reverse Holo] #8', 'url': URL, 'raw': '$100.00'}, 'https://www.pricecharting.com/console/pokemon-dragon-frontiers', '2025-01-01T00:00:00Z')
        with patch.object(pc, 'get_index', return_value=[row]):
            pc.update_prices(self.db, [self.card.id])
        self.assertEqual(PricingContext(self.db).variant(self.reverse)['source_amount'], 200)

    def test_configured_interval_controls_set_product_and_debounce_caches(self):
        old = (dt.datetime.now(dt.timezone.utc) - dt.timedelta(minutes=20)).isoformat()
        self.db.add(Setting(key='price_sync_interval_minutes', value='60'))
        self.db.commit()
        self.assertFalse(pc.stale({'checked_at': old}, self.db))
        self.db.get(Setting, 'price_sync_interval_minutes').value = '5'
        self.db.commit()
        self.assertTrue(pc.stale({'checked_at': old}, self.db))
        url = 'https://www.pricecharting.com/console/pokemon-test'
        record = {'records': [{'title': 'Ninetales #8', 'url': '/game/pokemon-test/ninetales-8', 'raw': '$2.00'}], 'checked_at': old}
        pc.write(self.db, 'pc_price_index:' + pc.digest(url), record)
        self.db.commit()
        html = '<div class="item" data-product="1"><div class="title"><a href="/game/pokemon-test/ninetales-8">Ninetales #8</a></div><div class="used-price"><span class="js-price">$3.00</span></div></div>'
        with patch.object(pc.website, '_request', return_value=type('Response', (), {'text': html})()) as request:
            self.assertEqual(pc.get_index(self.db, url)[0]['prices']['Ungraded'], 3)
            pc.get_index(self.db, url)
            self.assertEqual(request.call_count, 1)
        product = {'url': URL, 'title': 'Ninetales [Reverse Holo] #8', 'full': True, 'history': {}, 'prices': {'Ungraded': 5}, 'checked_at': old, 'full_checked_at': old}
        pc.write(self.db, pc.PRODUCT_PREFIX + pc.digest(URL), product)
        self.db.commit()
        with patch.object(pc.website, '_request', side_effect=pc.website.ArtworkUnavailable('blocked')) as request:
            self.assertEqual(pc.get_product(self.db, URL)['prices']['Ungraded'], 5)
            pc.get_product(self.db, URL)
            self.assertEqual(request.call_count, 1)

    def test_exact_condition_history_parsing_public_read_conversion_and_portability(self):
        from bs4 import BeautifulSoup
        from services.pricecharting_history import parse_history, observe
        timestamp = int((dt.datetime.now(dt.timezone.utc) - dt.timedelta(days=30)).timestamp() * 1000)
        history = parse_history(BeautifulSoup('<script>VGPC.chart_data = ' + json.dumps({'used': [[timestamp, 1234], [timestamp - 86400000, 0]], 'manualonly': [[timestamp, 99900]], 'unknown': [[timestamp, 111]]}) + '; alert("not executed");</script>', 'html.parser'))
        self.assertEqual(history['Ungraded'][0]['usd'], 12.34)
        self.assertEqual(history['PSA 10'][0]['usd'], 999)
        self.assertNotIn('CGC 10', history)
        record = {'url': URL, 'title': 'Ninetales [Reverse Holo] #8', 'history': history, 'prices': {'Ungraded': 20, 'CGC 10': 200}, 'checked_at': pc.now(), 'full_checked_at': pc.now()}
        observe(record)
        pc.write(self.db, pc.PRODUCT_PREFIX + pc.digest(URL), record)
        self.db.commit()
        with patch.object(pc.website, '_request') as request:
            raw = self.client.get('/api/pricecharting/history', params={'url': URL, 'condition': 'Ungraded'}).json()
            psa = self.client.get('/api/pricecharting/history', params={'url': URL, 'condition': 'PSA 10', 'currency': 'EUR'}).json()
            cgc = self.client.get('/api/pricecharting/history', params={'url': URL, 'condition': 'CGC 10'}).json()
            self.assertFalse(request.called)
        self.assertEqual([point['amount'] for point in raw['points']], [12.34, 20])
        self.assertEqual(psa['points'][0]['amount'], 899.1)
        self.assertEqual(psa['points'][0]['usd'], 999)
        self.assertEqual(len(cgc['points']), 1)
        self.assertEqual(cgc['points'][0]['amount'], 200)
        self.assertFalse(raw['pending'])
        self.assertNotIn('card_id', raw)
        self.assertEqual(self.client.get('/api/pricecharting/history', params={'url': 'http://localhost/private'}).status_code, 422)
        self.assertEqual(self.client.get('/api/pricecharting/history', params={'url': URL, 'condition': 'invented'}).status_code, 422)
        with self.sessions() as reopened:
            self.assertEqual(pc.read(reopened, pc.PRODUCT_PREFIX + pc.digest(URL), {})['observations'], record['observations'])

    def test_catalogue_price_slices_include_untracked_cards_and_resume_without_duplicates(self):
        from services.catalogue_price_sync import refresh_slice
        from services.scheduler import run_price_sync
        for number in range(55):
            self.db.add(Card(id=f'tcgc-test-{number:03}_en', tcg_card_id=f'tcgc-test-{number}', name='Example', number=str(number), lang='en'))
        self.db.add(Card(id='disabled_fr', tcg_card_id='tcgc-disabled', name='Disabled', number='1', lang='fr'))
        self.db.commit()
        job = {'created_at': pc.now(), 'kind': 'prices', 'current': 0, 'total': 0, 'replace': True}
        calls = []
        with patch.object(pc, 'update_prices', side_effect=lambda db, ids, **kwargs: calls.extend(ids) or list(ids)) as update, \
             patch('services.sync_service.take_portfolio_snapshot') as snapshot, patch('services.sync_service.check_wishlist_alerts'):
            while True:
                result = refresh_slice(self.db, job, lambda **values: None)
                # A restarted worker loads the same persisted JSON checkpoint.
                job = json.loads(json.dumps({**job, **result}))
                if not result['more']:
                    break
            self.assertEqual(update.call_count, 3)
            self.assertEqual(update.call_args.kwargs['refresh'], job['created_at'])
            snapshot.assert_called_once()
        self.assertEqual(len(calls), 56)
        self.assertEqual(len(set(calls)), 56)
        self.assertEqual(result['current'], 56)
        self.assertNotIn('disabled_fr', calls)
        self.assertEqual(self.db.query(BinderCard).count(), 0)
        with patch('services.scheduler._run_scheduled') as enqueue:
            run_price_sync()
            enqueue.assert_called_once_with('prices')

    def test_worker_deduplicates_catalogue_jobs_and_yields_between_price_slices(self):
        from services.sync_jobs import enqueue, drain, state
        for number in range(25):
            self.db.add(Card(id=f'tcgc-worker-{number:03}_en', tcg_card_id=f'tcgc-worker-{number}', name='Example', number=str(number), lang='en'))
        self.db.commit()
        first = enqueue(self.db, 'prices', start=False, all_cards=True)
        second = enqueue(self.db, 'prices', start=False, all_cards=True)
        self.assertEqual(first['job_id'], second['job_id'])
        self.assertTrue(second['deduplicated'])
        enqueue(self.db, 'metadata', start=False, groups=['metadata'])
        order, checked = [], []
        def prices(db, ids, **kwargs):
            order.append('prices')
            checked.extend(ids)
            return ids
        def metadata(db, job, progress):
            order.append('metadata')
            return {'more': False}
        with patch.object(pc, 'update_prices', side_effect=prices), patch('services.catalogue_sync.refresh_slice', side_effect=metadata), \
             patch('services.sync_service.take_portfolio_snapshot'), patch('services.sync_service.check_wishlist_alerts'):
            drain(self.engine)
        self.assertEqual(order, ['prices', 'metadata', 'prices'])
        self.assertEqual(len(set(checked)), 26)
        final = state(self.db)
        self.assertEqual(final['queue'], [])
        self.assertEqual(final['last']['current'], 26)
        self.assertEqual(final['last']['result']['cards_updated'], 26)
