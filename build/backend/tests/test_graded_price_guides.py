"""Regression coverage for an exact Ninetales link and its full grade guide."""

import unittest
from unittest.mock import patch

import httpx

from models import Card, Set
from services import pricecharting_prices as pc
from services.catalogue_prices import PricingContext
from services.checklists import freeze_official_variants
import test_pricecharting_prices as fixtures


URL = 'https://www.pricecharting.com/game/pokemon-obsidian-flames/ninetales-199'
# Representative Full Price Guide rows from the reported card, with unrelated
# completed-sale values outside the guide. No external requests in these tests.
PRICES = {'Ungraded': '$28.75', 'Grade 1': '-', 'Grade 9': '$41.00', 'Grade 9.5': '$50.00',
          'TAG 10': '$254.75', 'ACE 10': '$390.64', 'SGC 10': '$102.61', 'CGC 10': '$126.72',
          'PSA 10': '$345.00', 'BGS 10': '$449.00', 'BGS 10 Black': '$2,245.00', 'CGC 10 Pristine': '$520.00'}


def guide_html(prices=None, title='Ninetales #199', url=URL):
    rows = ''.join(f'<tr><td>{label.replace(" ", "&nbsp;")}</td><td><span>{value}</span></td></tr>'
                   for label, value in (PRICES if prices is None else prices).items())
    return (f'<link rel="canonical" href="{url}"><div id="full-prices">'
            f'<h2>Full Price Guide: {title} (Pokemon Obsidian Flames)</h2><table>{rows}</table></div>'
            '<table id="completed-auctions"><tr><td>TAG 10</td><td>$999.00</td></tr></table>')


class GradedPriceGuideTests(unittest.TestCase):
    def setUp(self):
        fixtures.PriceChartingTests.setUp(self)
        self.pc_mode.stop()  # Production mode: TCGCollector RAW, PriceCharting graded.
        self.db.add(Set(id='obsidian_en', tcg_set_id='tcgc11581', name='Obsidian Flames', lang='en', printed_total=197))
        self.card = self.add_card('tcgc42308_en', 'Ninetales', '199')
        self.variant = self.card.checklist_variants[0]
        self.db.commit()

    tearDown = fixtures.PriceChartingTests.tearDown

    def add_card(self, card_id, name, number, reverse=False):
        definitions = [{'variantId': 'tcgc:363', 'type': 'holo', 'label': 'Normal Holo'}]
        if reverse:
            definitions.append({'variantId': 'tcgc:364', 'type': 'reverse', 'label': 'Reverse Holo'})
        card = Card(id=card_id, tcg_card_id=card_id.removesuffix('_en'), set_id='tcgc11581', name=name, number=number, lang='en', variants_detailed=definitions)
        self.db.add(card)
        freeze_official_variants(card)
        self.db.flush()
        return card

    def link(self, url=URL, card=None):
        card = card or self.card
        response = self.client.put('/api/pricecharting/cards/' + card.id + '/mapping', headers=self.headers,
                                   json={'variant_key': card.checklist_variants[0].normalized_name, 'url': url})
        self.assertEqual(response.status_code, 200, response.text)
        self.db.expire_all()

    def fetch(self, html=None, refresh=True):
        with patch.object(pc, 'get_index', side_effect=AssertionError('An exact link must not require the set index')), \
             patch.object(pc.website, '_request', return_value=httpx.Response(200, text=html or guide_html())) as request:
            result = pc.update_prices(self.db, [self.card.id], details=True, refresh=refresh)
        return result, request

    def api_guide(self):
        response = self.client.get('/api/pricecharting/cards/' + self.card.id, headers=self.headers,
                                   params={'variant_key': self.variant.normalized_name})
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def test_section_links_are_canonicalized_without_relaxing_product_url_validation(self):
        self.assertEqual(pc.product_url(URL + '#completed-auctions'), URL)
        for url in (URL + '?currency=EUR', URL.replace('https:', 'http:'), URL.replace('www.pricecharting.com', 'evil.test'),
                    URL.replace('www.pricecharting.com', 'www.pricecharting.com.evil.test'), URL.replace('/game/', '/console/')):
            with self.subTest(url=url), self.assertRaises(ValueError):
                pc.product_url(url)

    def test_new_manual_link_fetches_full_table_directly_and_uses_the_exact_company_price(self):
        self.link(URL + '#completed-auctions')
        result, request = self.fetch()
        self.assertEqual(result, [self.card.id])
        self.assertEqual(request.call_count, 1)
        self.assertEqual(request.call_args.args[1], URL)
        self.assertEqual(request.call_args.kwargs['params'], {'currency': 'USD'})
        data = self.api_guide()
        self.assertEqual(data['status'], 'matched')
        self.assertTrue(data['full'])
        self.assertIsNone(data['fetch_error'])
        prices = {row['value']: row['quote'] for row in data['prices']}
        for company, expected in (('TAG', 254.75), ('ACE', 390.64), ('SGC', 102.61), ('CGC', 126.72), ('PSA', 345), ('BGS', 449)):
            with self.subTest(company=company):
                self.assertEqual(prices[company + ' 10']['source_amount'], expected)
                self.assertEqual(prices[company + ' 10']['price_scope'], 'company')
        self.assertEqual(prices['TAG 10']['eur_quote']['amount'], 229.28)
        self.assertEqual(prices['CGC 10 Pristine']['source_amount'], 520)
        self.assertEqual(prices['BGS 10 Black']['source_amount'], 2245)
        self.assertTrue(prices['Grade 9']['grade_estimate'])
        self.assertIsNone(prices['Grade 1'])
        # A published PC RAW quote is available under the source preference.
        self.assertEqual(prices['Ungraded']['source_amount'], 28.75)
        self.assertEqual(prices['Ungraded']['price_provider'], 'PriceCharting')

    def test_queued_and_scheduled_graded_jobs_use_the_saved_link(self):
        from services.catalogue_price_sync import queue_graded_prices
        from services.sync_jobs import state
        self.link()
        group = self.client.post('/api/checklists/lists', headers=self.headers, json={'name': 'TAG slabs', 'type': 'graded'}).json()
        added = self.client.post(f"/api/graded/lists/{group['id']}/cards", headers=self.headers,
                                 json={'card_id': self.card.id, 'variant_key': self.variant.normalized_name, 'company': 'TAG', 'grade': '10'})
        self.assertEqual(added.status_code, 200, added.text)
        queue_graded_prices(self.db)
        job = next(job for job in state(self.db)['queue'] if job['kind'] == 'pricecharting_details')
        with patch.object(pc, 'get_index', side_effect=AssertionError('No index required')), \
             patch.object(pc.website, '_request', return_value=httpx.Response(200, text=guide_html())):
            result = pc.refresh_details_slice(self.db, job, lambda **kwargs: None)
        self.assertEqual(result['updated'], 1)
        detail = self.client.get(f"/api/checklists/lists/{group['id']}", headers=self.headers).json()
        self.assertEqual(detail['entries'][0]['company'], 'TAG')
        self.assertEqual(detail['entries'][0]['price_quote']['source_amount'], 254.75)

    def test_all_exact_links_are_tried_before_an_unmatched_sibling_needs_the_index(self):
        sibling = self.add_card('tcgc_extra_en', 'Pikachu', '200', reverse=True)
        self.db.commit()
        sibling_url = URL.replace('ninetales-199', 'pikachu-200')
        self.link(sibling_url, sibling)
        self.link()
        calls = []

        def respond(client, url, **kwargs):
            calls.append(url)
            return httpx.Response(200, text=guide_html(title='Pikachu #200', url=url) if url == sibling_url else guide_html())

        def index(*args, **kwargs):
            calls.append('index')
            raise pc.website.ArtworkUnavailable('PriceCharting refused the request (403)')

        with patch.object(pc, 'get_index', side_effect=index), patch.object(pc.website, '_request', side_effect=respond):
            updated = pc.update_prices(self.db, [sibling.id, self.card.id], details=True, refresh=True)
        self.assertEqual(set(updated), {self.card.id, sibling.id})
        self.assertEqual(set(calls[:2]), {URL, sibling_url})
        self.assertEqual(calls[2:], ['index'])

    def test_a_failed_link_shows_the_fetch_error_and_recovers_on_explicit_refresh(self):
        self.link()
        with patch.object(pc, 'get_index', side_effect=AssertionError('No index required')), \
             patch.object(pc.website, '_request', side_effect=pc.website.ArtworkUnavailable('PriceCharting refused the request (403); unmatched cards require review')):
            self.assertEqual(pc.update_prices(self.db, [self.card.id], details=True, refresh=True), [])
        data = self.api_guide()
        self.assertEqual(data['status'], 'review')
        self.assertIn('403', data['fetch_error'])
        self.assertIn('403', data['reason'])
        self.assertIsNotNone(data['last_fetch_attempt_at'])
        self.assertFalse(data['full'])
        self.assertTrue(all(row['quote'] is None for row in data['prices']))
        with patch.object(pc.website, '_request', side_effect=AssertionError('Respect the retry interval')):
            self.assertRaises(pc.website.ArtworkUnavailable, pc.get_product, self.db, URL)
        self.fetch()
        data = self.api_guide()
        self.assertEqual(data['status'], 'matched')
        self.assertIsNone(data['fetch_error'])
        self.assertIsNone(data['reason'])

    def test_a_blocked_refresh_preserves_verified_prices_and_reports_failure(self):
        self.link()
        self.fetch()
        before = self.api_guide()['checked_at']
        with patch.object(pc.website, '_request', side_effect=pc.website.ArtworkUnavailable('PriceCharting refused the request (403)')):
            pc.update_prices(self.db, [self.card.id], details=True, refresh=True)
        data = self.api_guide()
        self.assertEqual(data['checked_at'], before)
        self.assertIn('403', data['fetch_error'])
        self.assertEqual(data['status'], 'matched')
        self.assertEqual(PricingContext(self.db).graded(self.card, self.variant.name, 'TAG', '10')['source_amount'], 254.75)
        self.link(URL + '#completed-auctions')
        self.assertEqual(self.api_guide()['status'], 'matched')

    def test_a_guide_with_only_a_graded_quote_counts_as_updated(self):
        self.link()
        result, _ = self.fetch(guide_html({'Ungraded': '-', 'TAG 10': '$254.75'}))
        self.assertEqual(result, [self.card.id])
        self.assertIsNotNone(self.card.last_price_sync_success_at)
        pricing = PricingContext(self.db)
        self.assertEqual(pricing.graded(self.card, self.variant.name, 'TAG', '10')['source_amount'], 254.75)
        self.assertIsNone(pricing.graded(self.card, self.variant.name, 'PSA', '10'))

    def test_a_real_guide_for_another_card_is_not_accepted(self):
        self.link()
        result, _ = self.fetch(guide_html(title='Charizard #199'))
        self.assertEqual(result, [])
        data = self.api_guide()
        self.assertEqual(data['status'], 'review')
        self.assertIn('name, number, or language', data['reason'])
        self.assertIsNone(PricingContext(self.db).graded(self.card, self.variant.name, 'TAG', '10'))

    def test_a_manual_link_supplied_during_index_loading_is_preserved(self):
        def index(*args, **kwargs):
            pc.write(self.db, pc.match_key(self.card.id, self.variant.name), {
                'card_id': self.card.id, 'variant': self.variant.name, 'variant_id': self.variant.id,
                'url': URL, 'title': self.variant.name, 'manual': True, 'status': 'pending', 'language': 'en'})
            self.db.commit()
            return []

        with patch.object(pc, 'get_index', side_effect=index):
            pc.update_prices(self.db, [self.card.id], details=True, refresh=True)
        mapping = pc.read(self.db, pc.match_key(self.card.id, self.variant.name), {})
        self.assertTrue(mapping['manual'])
        self.assertEqual(mapping['url'], URL)
        self.assertEqual(mapping['status'], 'pending')

    def test_cloudflare_failure_keeps_manual_link_pending_and_reports_actual_cause(self):
        import time
        self.link()
        blocked = pc.website.PriceChartingBlocked('cloudflare_challenge', 403, time.time() + 3600)
        with patch.object(pc.website, '_request', side_effect=blocked), self.assertRaises(pc.website.PriceChartingBlocked):
            pc.update_prices(self.db, [self.card.id], details=True, refresh=True)
        mapping = pc.read(self.db, pc.match_key(self.card.id, self.variant.name), {})
        self.assertEqual(mapping['status'], 'pending')
        self.assertEqual(mapping['url'], URL)
        self.assertIn('Cloudflare', self.api_guide()['fetch_error'])
        self.assertIsNone(PricingContext(self.db).graded(self.card, self.variant.name, 'TAG', '10'))

    def test_cloudflare_failure_keeps_verified_cached_grade_prices(self):
        import time
        self.link()
        self.fetch()
        blocked = pc.website.PriceChartingBlocked('cloudflare_challenge', 403, time.time() + 3600)
        with patch.object(pc.website, '_request', side_effect=blocked):
            self.assertEqual(pc.update_prices(self.db, [self.card.id], details=True, refresh=True), [self.card.id])
        self.assertEqual(pc.read(self.db, pc.match_key(self.card.id, self.variant.name), {})['status'], 'matched')
        self.assertEqual(PricingContext(self.db).graded(self.card, self.variant.name, 'TAG', '10')['source_amount'], 254.75)
        self.assertIn('Cloudflare', self.api_guide()['fetch_error'])

    def test_provider_status_includes_a_persisted_retry_after_restart(self):
        import time
        from services import sync_jobs
        sync_jobs.enqueue(self.db, 'pricecharting_details', start=False, card_ids=[self.card.id])
        state = sync_jobs.state(self.db)
        state['queue'][0].update(status='waiting', not_before=time.time() + 3600,
                                 provider_reason='cloudflare_challenge', provider_status=403)
        sync_jobs._write(self.db, sync_jobs.STATE_KEY, state)
        with patch.object(pc.website, 'connection_status', return_value={'blocked': False}):
            response = self.client.get('/api/pricecharting/status', headers=self.headers)
        self.assertEqual(response.status_code, 200, response.text)
        connection = response.json()['connection']
        self.assertTrue(connection['blocked'])
        self.assertEqual(connection['reason'], 'cloudflare_challenge')
        self.assertEqual(connection['http_status'], 403)
        self.assertGreater(connection['retry_after_seconds'], 3500)
