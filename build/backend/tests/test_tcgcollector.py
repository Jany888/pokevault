import json
import os
import unittest
from types import SimpleNamespace
from unittest.mock import patch

import httpx

from services import pokemon_api, tcgcollector
from services.tcgdex_variants import parse_detailed_variants


def page(body, **state):
    return '<script>window.tcgcollector = { appState: ' + json.dumps(state) + ' };</script>' + body


INDEX = '''<h2 class="set-search-result-group-title">Original Series</h2>
<div class="set-search-result-item" data-set-id="111"><a class="set-logo-grid-item-name"
href="/sets/111/base-set">Base Set</a><span class="set-logo-grid-item-code">BS</span>
<span class="set-logo-grid-item-release-date">Jan 09, 1999</span><span class="progress-label">0/2</span></div>'''
CDN = 'https://static.tcgcollector.com/content/images/'


def listing(card_id, name, number, region_id=1):
    return page(f'''<div class="card-image-grid-item" data-card-id="{card_id}">
    <a class="card-image-grid-item-link" title="{name} (Base Set {number}/102)">
    <img class="card-image-grid-item-image" src="{CDN}small.jpg" srcset="{CDN}large.jpg 600w">
    <span class="card-image-grid-item-info-overlay-number">{number}/102</span></a></div>''',
                tcgRegionId=region_id, cardIds=[card_id], hasMultiplePages=True, tcgCurrencyDto={"code": "USD"},
                cardIdToCardVariantTypeIdsMap={str(card_id): [363, 388]},
                idToCardVariantTypeDtoMap={"363": {"name": "Normal Holo"}, "388": {"name": "Normal Holo (Shadowless)"}})


class CollectorTests(unittest.TestCase):
    def setUp(self):
        tcgcollector._set_index.cache_clear()
        self.addCleanup(tcgcollector._set_index.cache_clear)

    def test_set_import_with_pagination_and_printing_quotes(self):
        requests = []

        def respond(request):
            requests.append(request)
            if request.url.path == '/sets/intl':
                return httpx.Response(200, text=page(INDEX, tcgRegionId=1))
            if request.url.path == '/sets/111/base-set':
                second = request.url.params.get('page') == '2'
                return httpx.Response(200, text=listing(126, 'Blastoise', 2) if second else listing(18, 'Alakazam', 1))
            self.assertEqual(str(request.url), tcgcollector.PRICE_URL)
            card_id, = json.loads(request.content)['cardIds']
            return httpx.Response(200, json={str(card_id): [
                {'cardVariantTypeId': 363, 'sourceName': 'TCGplayer', 'marketPrice': 7603},
                {'cardVariantTypeId': 388, 'sourceName': None, 'marketPrice': None},
            ]})

        with patch.object(tcgcollector, '_client', side_effect=lambda: httpx.Client(transport=httpx.MockTransport(respond))):
            sets = pokemon_api.get_all_sets(['en', 'de'])
            self.assertEqual([(row['_db_key'], row['releaseDate']) for row in sets], [('tcgc111_en', '1999-01-09')])
            # Explicit legacy-price parsing remains supported; the app's normal
            # catalogue import now requests metadata without Collector prices.
            result = tcgcollector.set_cards('tcgc111', 'en', prices=True)
            self.assertIsNone(pokemon_api.get_card('base1-1'))
        self.assertEqual([row['id'] for row in result['cards']], ['tcgc18', 'tcgc126'])
        card = pokemon_api.parse_card_for_db(result['cards'][0])
        self.assertEqual((card['id'], card['set_id'], card['number']), ('tcgc18_en', 'tcgc111', '1'))
        self.assertEqual((card['images_small'], card['images_large']), (CDN + 'small.jpg', CDN + 'large.jpg'))
        self.assertEqual(card['price_tcg_holo_market'], 76.03)
        self.assertIsNone(card['price_market'])
        variants = parse_detailed_variants(card['variants_detailed'])
        self.assertEqual([(v['key'], v['name']) for v in variants],
                         [('tcgc:363', 'Normal Holo'), ('tcgc:388', 'Normal Holo (Shadowless)')])
        self.assertIsNone(variants[1]['pricing'])
        self.assertEqual(len(requests), 5)

    def test_repeated_page_is_not_a_complete_set(self):
        with httpx.Client(transport=httpx.MockTransport(lambda request: httpx.Response(200, text=listing(18, 'Alakazam', 1)))) as client:
            with self.assertRaisesRegex(ValueError, 'pagination did not advance'):
                tcgcollector._listing(client, '/sets/111/base-set', 'en', prices=False,
                                      set_info={'id': 'tcgc111', 'name': 'Base Set', 'cardCount': {'total': 2}})

    def test_opt_in_regional_catalogues_import_their_own_cards_and_language_ids(self):
        for lang, region, region_id in (("ko", "kr", 5), ("zh-cn", "cn", 3), ("id", "id", 4)):
            with self.subTest(language=lang):
                paths = []
                def respond(request):
                    paths.append(request.url.path)
                    if request.url.path == f"/sets/{region}":
                        return httpx.Response(200, text=page(INDEX.replace("0/2", "0/1"), tcgRegionId=region_id))
                    if request.url.path == '/sets/111/base-set':
                        return httpx.Response(200, text=listing(18, 'Alakazam', 1, region_id))
                    self.assertEqual(str(request.url), tcgcollector.PRICE_URL)
                    return httpx.Response(200, json={"18": []})
                with patch.object(tcgcollector, '_client', side_effect=lambda: httpx.Client(transport=httpx.MockTransport(respond))):
                    sets = pokemon_api.get_all_sets([lang])
                    self.assertEqual([row['_db_key'] for row in sets], [f'tcgc111_{lang}'])
                    result = pokemon_api.get_set_cards('tcgc111', lang)
                card = pokemon_api.parse_card_for_db(result['cards'][0], lang=lang)
                self.assertEqual((card['id'], card['lang']), (f'tcgc18_{lang}', lang))
                self.assertEqual(card['images_large'], CDN + 'large.jpg')
                self.assertEqual(len(card['variants_detailed']), 2)
                self.assertIsNone(card['price_tcg_holo_market'])
                self.assertEqual(paths[0], f'/sets/{region}')
                self.assertNotIn('/sets/intl', paths)

    def test_new_regions_refuse_a_catalogue_response_from_another_region(self):
        for lang in ("ko", "zh-cn", "id"):
            with self.subTest(language=lang), patch.object(tcgcollector, '_client', side_effect=lambda: httpx.Client(
                transport=httpx.MockTransport(lambda request: httpx.Response(200, text=page(INDEX, tcgRegionId=1))))):
                with self.assertRaisesRegex(ValueError, 'Unexpected TCG Collector set region'):
                    tcgcollector.sets_for(lang)

    def test_card_details_preserve_all_explicit_pokedex_links(self):
        body = '''<h1 id="card-info-title">Pikachu &amp; Zekrom GX</h1>
        <div class="card-type-container">Pokémon</div>
        <div id="card-image-container"><img src="https://static.tcgcollector.com/content/images/card.jpg"></div>
        <div class="card-info-footer-item"><span class="card-info-footer-item-title">Expansion</span>
          <a href="/sets/111/base-set"><span id="card-info-footer-item-text-expansion-name">Base Set</span></a></div>
        <div class="card-info-footer-item"><span class="card-info-footer-item-title">Card number</span>
          <span class="card-info-footer-item-text-container">1/102</span></div>
        <div class="card-info-footer-item"><span class="card-info-footer-item-title">Pokédex</span>
          <a href="/pokedex/25/pikachu">#0025</a><a href="/pokedex/644/zekrom">#0644</a>
          <a href="/pokedex/25/pikachu">#0025</a></div>'''
        html = page(body, cardIdToTcgRegionIdMap={"18": 1}, cardIdToCardVariantTypeIdsMap={"18": [363]},
                    idToCardVariantTypeDtoMap={"363": {"name": "Normal"}})
        with patch.object(tcgcollector, '_client', side_effect=lambda: httpx.Client(transport=httpx.MockTransport(lambda request: httpx.Response(200, text=html)))):
            result = tcgcollector.card_detail("tcgc18", "en", prices=False)
        self.assertEqual(result["dexId"], [25, 644])
        self.assertEqual(pokemon_api.parse_card_for_db(result)["dex_ids"], [25, 644])

    def test_reprint_list_preserves_the_tiles_original_expansion_without_detail_requests(self):
        from bs4 import BeautifulSoup
        body = '''<div class="card-image-grid-item" data-card-id="47939">
          <a class="card-image-grid-item-link" title="N's Darmanitan (Journey Together 027/159)"></a>
          <img class="card-image-grid-item-info-overlay-expansion-symbol" alt="Journey Together">
          <span class="card-image-grid-item-info-overlay-number">027/159</span>
        </div>'''
        original = {"id": "tcgc11645", "name": "Journey Together"}
        prize_pack = {"id": "tcgc12138", "name": "Play! Pokémon Prize Pack Series Eight"}
        result = tcgcollector._card_tiles(BeautifulSoup(body, 'html.parser'), {"cardIds": [47939]}, prize_pack, 'en', {'journey together': original})
        self.assertEqual(result[47939]['set'], original)
        self.assertEqual((result[47939]['id'], result[47939]['name'], result[47939]['localId']), ('tcgc47939', "N's Darmanitan", '027'))
        with self.assertRaisesRegex(ValueError, 'Unknown original'):
            tcgcollector._card_tiles(BeautifulSoup(body, 'html.parser'), {"cardIds": [47939]}, prize_pack, 'en', {})

    def test_non_catalogue_html_is_not_an_empty_result(self):
        with httpx.Client(transport=httpx.MockTransport(lambda request: httpx.Response(200, text='<h1>Unavailable</h1>'))) as client:
            with self.assertRaisesRegex(ValueError, 'catalogue data missing'):
                tcgcollector._page(client, '/sets/intl')

    def test_wc_energy_without_symbol_uses_exact_title_expansion_and_keeps_native_wc_cards(self):
        from bs4 import BeautifulSoup
        body = '''<div class="card-image-grid-item" data-card-id="37324">
          <a class="card-image-grid-item-link" title="Fighting Energy (2022 Energies No. 006)"></a>
          <span class="card-image-grid-item-info-overlay-number">No. 006</span></div>'''
        energy = {'id': 'tcgc11459', 'name': '2022 Energies'}
        deck = {'id': 'tcgc1287', 'name': 'WC Deck 2022 (Cheryl Again)'}
        result = tcgcollector._card_tiles(BeautifulSoup(body, 'html.parser'), {'cardIds': [37324]}, deck, 'en', {'2022 energies': energy})
        self.assertEqual(result[37324]['set'], energy)
        with self.assertRaisesRegex(ValueError, 'Unverified original'):
            tcgcollector._card_tiles(BeautifulSoup(body, 'html.parser'), {'cardIds': [37324]}, deck, 'en', {})
        native = body.replace('2022 Energies No. 006', 'WC Deck 2022 (Cheryl Again) No. 006')
        result = tcgcollector._card_tiles(BeautifulSoup(native, 'html.parser'), {'cardIds': [37324]}, deck, 'en', {'deck': deck})
        self.assertEqual(result[37324]['set'], deck)


class CollectorTransportTests(unittest.TestCase):
    def setUp(self):
        self.session_factory = self.enterContext(patch.object(tcgcollector.curl_requests, 'Session'))
        self.session = self.session_factory.return_value
        self.session.request.return_value = SimpleNamespace(status_code=200, headers=httpx.Headers(), content=b'{}')
        self.enterContext(patch.object(tcgcollector, '_next_request', 0.0))
        self.enterContext(patch.object(tcgcollector, '_blocked_until', 0.0))
        self.enterContext(patch.object(tcgcollector, '_connection_failures', 0))
        self.enterContext(patch.object(tcgcollector, 'monotonic', return_value=1000.0))
        self.sleep = self.enterContext(patch.object(tcgcollector, 'sleep'))
        self.record_failure = self.enterContext(patch.object(tcgcollector, 'record_fetch_failure'))

    def test_catalogue_and_prices_share_chrome_session(self):
        self.session.request.side_effect = [
            SimpleNamespace(status_code=200, headers=httpx.Headers(),
                            content=page(INDEX, tcgRegionId=1).encode()),
            SimpleNamespace(status_code=200, headers=httpx.Headers(), content=b'{"18": []}'),
        ]
        with tcgcollector._client() as client:
            soup, state = tcgcollector._page(client, '/sets/intl', page=2)
            self.assertEqual(state['tcgRegionId'], 1)
            self.assertEqual(len(soup.select('[data-set-id]')), 1)
            self.assertEqual(tcgcollector._prices(client, [18]), {'18': []})

        self.session_factory.assert_called_once_with(impersonate='chrome', verify=os.environ.get('SSL_CERT_FILE') or True)
        catalogue, prices = self.session.request.call_args_list
        self.assertEqual(catalogue.args, ('GET', tcgcollector.BASE + '/sets/intl?page=2'))
        self.assertIsNone(catalogue.kwargs['data'])
        self.assertEqual(prices.args, ('POST', tcgcollector.PRICE_URL))
        self.assertEqual(json.loads(prices.kwargs['data']), {'cardIds': [18]})
        for request_call in (catalogue, prices):
            self.assertNotIn('user-agent', dict(request_call.kwargs['headers']))
            self.assertFalse(request_call.kwargs['allow_redirects'])
            self.assertEqual(request_call.kwargs['timeout'], 25)
        self.assertEqual(dict(prices.kwargs['headers'])['content-type'], 'application/json')
        self.sleep.assert_called_once_with(0.5)
        self.session.close.assert_called_once_with()

    def test_decoded_content_is_not_decompressed_twice(self):
        self.session.request.return_value = SimpleNamespace(
            status_code=200, content=b'{"18": []}',
            headers=httpx.Headers({'content-encoding': 'gzip', 'content-length': '123',
                                   'transfer-encoding': 'chunked', 'content-type': 'application/json'}),
        )
        with tcgcollector._client() as client:
            self.assertEqual(tcgcollector._prices(client, [18]), {'18': []})

    def test_price_requests_still_use_batches(self):
        with tcgcollector._client() as client:
            self.assertEqual(tcgcollector._prices(client, list(range(25))), {})
        batches = [json.loads(request_call.kwargs['data'])['cardIds']
                   for request_call in self.session.request.call_args_list]
        self.assertEqual(batches, [list(range(24)), [24]])

    def test_same_host_redirect_is_followed_and_paced(self):
        self.session.request.side_effect = [
            SimpleNamespace(status_code=302, content=b'', headers=httpx.Headers({'location': '/cards/18'})),
            self.session.request.return_value,
        ]
        with tcgcollector._client() as client:
            response = client.get(tcgcollector.BASE + '/cards/old')
        self.assertEqual(response.status_code, 200)
        self.assertEqual(self.session.request.call_args.args, ('GET', tcgcollector.BASE + '/cards/18'))
        self.sleep.assert_called_once_with(0.5)

    def test_redirects_cannot_leave_trusted_https_host(self):
        for location in ('https://example.com/cards/18', 'http://www.tcgcollector.com/cards/18'):
            with self.subTest(location=location):
                self.session.request.reset_mock()
                self.session.request.return_value = SimpleNamespace(
                    status_code=302, content=b'', headers=httpx.Headers({'location': location}),
                )
                with tcgcollector._client() as client:
                    with self.assertRaisesRegex(ValueError, 'Unexpected TCG Collector redirect destination'):
                        client.get(tcgcollector.BASE + '/cards/18')
                self.assertEqual(self.session.request.call_count, 1)

    def test_refusals_are_logged_and_activate_cooldown(self):
        for status, headers, delay in (
            (403, {'cf-ray': 'test-request'}, 300),
            (429, {'retry-after': '600'}, 600),
            (503, {}, 300),
            (200, {'cf-mitigated': 'challenge'}, 300),
        ):
            with self.subTest(status=status), patch.object(tcgcollector, '_blocked_until', 0.0):
                self.session.request.reset_mock()
                self.session.request.return_value = SimpleNamespace(
                    status_code=status, content=b'', headers=httpx.Headers(headers),
                )
                with tcgcollector._client() as client:
                    with self.assertRaises(tcgcollector.CollectorUnavailable):
                        client.get(tcgcollector.BASE + '/sets/intl')
                    self.assertEqual(tcgcollector._blocked_until, 1000.0 + delay)
                    with self.assertRaisesRegex(tcgcollector.CollectorUnavailable, 'cooling down'):
                        client.get(tcgcollector.BASE + '/sets/intl')
                self.assertEqual(self.session.request.call_count, 1)
                self.assertEqual(self.record_failure.call_args.kwargs['status'], status)
                for name, value in headers.items():
                    self.assertEqual(self.record_failure.call_args.kwargs['headers'][name], value)

    def test_network_errors_keep_httpx_error_and_fetch_diagnostics(self):
        self.session.request.side_effect = tcgcollector.curl_requests.exceptions.RequestException('connection failed')
        with tcgcollector._client() as client:
            with patch('services.fetch_diagnostics.record_fetch_failure') as record_get:
                with self.assertRaises(httpx.RequestError):
                    tcgcollector._page(client, '/sets/intl')
                record_get.assert_called_once()
            with self.assertRaises(httpx.RequestError):
                tcgcollector._prices(client, [18])
        self.assertEqual(self.record_failure.call_args.kwargs['method'], 'POST')

    def test_missing_card_still_returns_none(self):
        self.session.request.return_value.status_code = 404
        with patch('services.fetch_diagnostics.record_fetch_failure'):
            self.assertIsNone(tcgcollector.card_detail('tcgc18', 'en'))

    def test_three_connection_failures_pause_all_requests(self):
        self.session.request.side_effect = tcgcollector.curl_requests.exceptions.RequestException('offline')
        with tcgcollector._client() as client:
            for _ in range(3):
                with self.assertRaises(httpx.RequestError):
                    client.get(tcgcollector.BASE + '/cards/18')
            with self.assertRaises(tcgcollector.CollectorUnavailable):
                client.get(tcgcollector.BASE + '/cards/19')
        self.assertEqual(self.session.request.call_count, 3)
        self.assertEqual(tcgcollector._blocked_until, 1300.0)

    def test_explicit_ca_bundle_is_preserved(self):
        with patch.dict(os.environ, {'SSL_CERT_FILE': '/approved/ca.pem'}):
            with tcgcollector._client():
                pass
        self.session_factory.assert_called_once_with(impersonate='chrome', verify='/approved/ca.pem')


class CollectorGameplayParsingTests(unittest.TestCase):
    def test_attacks_and_descriptions_are_persisted_without_inventing_abilities(self):
        from bs4 import BeautifulSoup
        html = '''<div class="card-attack"><div class="card-attack-name">Sample Transfer</div>
          <div class="card-attack-energies"><img alt="Fire"></div>
          <p class="card-attack-description">Move counters from a benched ally. <img alt="Colorless"> symbol.</p></div>
          <div class="card-attack"><div class="card-attack-name">Sample Flame</div><div class="card-attack-damage">70+</div></div>
          <div class="card-effect"><div class="card-effect-badge">Ability</div><div class="card-effect-name">Bright Spark</div><p class="card-effect-description">Draw one card.</p></div>'''
        data = tcgcollector._gameplay(BeautifulSoup(html, 'html.parser'))
        self.assertEqual(len(data['attacks']), 2)
        self.assertIsNone(data['attacks'][0]['damage'])
        self.assertEqual(data['attacks'][0]['cost'], ['Fire'])
        self.assertIn('Colorless', data['attacks'][0]['effect'])
        self.assertEqual(data['attacks'][1]['damage'], '70+')
        self.assertEqual(data['abilities'][0]['name'], 'Bright Spark')
        parsed = pokemon_api.parse_card_for_db({'id': 'tcgc1', 'name': 'Sample', '_lang': 'en', **data}, lang='en')
        self.assertEqual(parsed['attacks'][0]['effect'], data['attacks'][0]['effect'])
        self.assertEqual(parsed['abilities'][0]['effect'], 'Draw one card.')

    def test_page_without_attacks_or_abilities_yields_empty_lists(self):
        from bs4 import BeautifulSoup
        self.assertEqual(tcgcollector._gameplay(BeautifulSoup('<div></div>', 'html.parser')), {'attacks': [], 'abilities': []})
