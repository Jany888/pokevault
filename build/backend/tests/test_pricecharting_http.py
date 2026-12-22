"""Browser transport, challenge recovery, cookie reuse and failure boundaries."""

import os
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

import httpx
from sqlalchemy.orm import sessionmaker

from database import Base
from models import Card, Set, Setting
from services import fetch_diagnostics as diagnostics
from services import pricecharting_http as browser
from services import pricecharting_prices as pc
from services.checklists import freeze_official_variants
from services.sqlite_database import create_sqlite_engine, initialize_schema

URL = 'https://www.pricecharting.com/game/pokemon-obsidian-flames/ninetales-199'


def upstream(status=200, body=b'<html>Card guide</html>', **headers):
    return SimpleNamespace(status_code=status, content=body, headers=httpx.Headers(headers))


def solution(**overrides):
    return {'status': 'ok', 'solution': {'url': URL, 'status': 200, 'response': '<html>Card guide</html>',
            'headers': {'content-type': 'text/html', 'content-encoding': 'br', 'content-length': '999'},
            'userAgent': 'Verified browser UA', 'cookies': [
                {'name': 'cf_clearance', 'value': 'private-clearance', 'domain': '.pricecharting.com', 'path': '/'},
                {'name': 'wrong-domain', 'value': 'discard-me', 'domain': '.other.example', 'path': '/'},
            ], **overrides}}


class PriceChartingHttpTests(unittest.TestCase):
    def setUp(self):
        self.session = Mock(headers={})
        self.session.get.return_value = upstream()
        self.factory = patch.object(browser.curl_requests, 'Session', return_value=self.session).start()
        self.addCleanup(patch.stopall)
        patch.dict(os.environ, {'PRICECHARTING_FLARESOLVERR_URL': ''}).start()
        patch.object(browser, '_clearance', {'cookies': [], 'user_agent': '', 'expires_at': 0}).start()
        patch.object(browser, '_last_browser_result', None).start()
        patch.object(browser, '_last_browser_reason', None).start()
        patch.object(browser, '_last_browser_attempt', None).start()
        self.temp_log_dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp_log_dir.cleanup)
        patch.object(diagnostics, 'FETCH_LOG_PATH', Path(self.temp_log_dir.name) / 'failures.jsonl').start()
        self.addCleanup(diagnostics.clear_fetch_failures)
        diagnostics.clear_fetch_failures()

    def challenge(self):
        self.session.get.return_value = upstream(403, b'<html>private challenge</html>', **{'cf-mitigated': 'challenge'})
        os.environ['PRICECHARTING_FLARESOLVERR_URL'] = 'http://flaresolverr:8191'

    def test_requests_use_browser_profile_without_httpx_user_agent_and_close_the_session(self):
        self.session.get.return_value = upstream(200, b'{"price": 10}', **{'content-encoding': 'gzip', 'content-length': '900'})
        with browser.create_client() as client:
            response = client.get(URL, params={'currency': 'USD'})
        self.assertEqual(response.json(), {'price': 10})
        self.assertNotIn('content-encoding', response.headers)
        self.assertEqual(self.factory.call_args.kwargs['impersonate'], 'chrome')
        self.assertIsNot(self.factory.call_args.kwargs['verify'], False)
        self.assertEqual(self.session.get.call_args.args[0], URL + '?currency=USD')
        self.assertFalse(self.session.get.call_args.kwargs['allow_redirects'])
        self.assertFalse(any(name.lower() == 'user-agent' for name, _ in self.session.get.call_args.kwargs['headers']))
        self.session.close.assert_called_once()

    def test_challenge_uses_one_browser_attempt_and_reuses_matching_cookies_and_user_agent(self):
        self.challenge()
        with patch.object(browser.httpx, 'post', return_value=httpx.Response(200, json=solution(), request=httpx.Request('POST', 'http://flaresolverr:8191/v1'))) as solve:
            with browser.create_client() as client:
                self.assertIn('Card guide', client.get(URL).text)
            self.session.get.return_value = upstream()
            with browser.create_client() as client:
                client.get(URL)
        solve.assert_called_once()
        self.assertEqual(solve.call_args.args[0], 'http://flaresolverr:8191/v1')
        self.assertEqual(solve.call_args.kwargs['json'], {'cmd': 'request.get', 'url': URL, 'maxTimeout': 45000, 'disableMedia': True})
        self.assertFalse(solve.call_args.kwargs['follow_redirects'])
        self.assertEqual(self.session.headers['User-Agent'], 'Verified browser UA')
        self.assertEqual({call.kwargs['domain'] for call in self.session.cookies.set.call_args_list}, {'.pricecharting.com'})
        self.assertEqual(browser.connection_details()['browser_helper_last_result'], 'solved')
        self.assertNotIn('private-clearance', str(browser.connection_details()))

    def test_browser_unavailable_or_unsolved_preserves_the_challenge_and_does_not_leak_response_data(self):
        self.challenge()
        replies = [{'status': 'error', 'message': 'private-response'}, solution(url='https://other.example/'),
                   solution(response='<html><title>Just a moment</title>private-response</html>'),
                   solution(url=URL.replace('ninetales-199', 'different-card'))]
        for reply in replies:
            with self.subTest(reply=reply), patch.object(browser.httpx, 'post', return_value=httpx.Response(200, json=reply, request=httpx.Request('POST', 'http://flaresolverr:8191/v1'))), self.assertLogs(browser.logger, level='WARNING') as logs:
                with browser.create_client() as client:
                    self.assertEqual(client.get(URL).status_code, 403)
                self.assertNotIn('private-response', str(logs.output))
        with patch.object(browser.httpx, 'post', side_effect=httpx.ConnectError('private-helper-url')):
            with browser.create_client() as client:
                self.assertEqual(client.get(URL).status_code, 403)
        self.assertEqual(browser.connection_details()['browser_helper_last_result'], 'failed')

    def test_no_browser_requests_for_rate_limits_disabled_helpers_or_other_destinations(self):
        with patch.object(browser.httpx, 'post') as solve, browser.create_client() as client:
            self.session.get.return_value = upstream(429, **{'retry-after': '7200'})
            self.assertEqual(client.get(URL).headers['retry-after'], '7200')
            self.session.get.return_value = upstream(403, **{'cf-mitigated': 'challenge'})
            self.assertEqual(client.get(URL).status_code, 403)
            for url in ['http://www.pricecharting.com/game/pokemon-test/card', 'https://other.example/', 'https://www.pricecharting.com/account',
                        'https://private@www.pricecharting.com/game/pokemon-test/card', 'https://www.pricecharting.com:444/game/pokemon-test/card']:
                with self.assertRaises(httpx.RequestError):
                    client.get(url)
            solve.assert_not_called()
        self.assertEqual(self.session.get.call_count, 2)

    def test_json_pagination_unwraps_browser_preformatted_content(self):
        self.challenge()
        target = URL + '?format=json&cursor=150'
        reply = solution(url=target, response='<html><body><pre>{"products": [], "cursor": null}</pre></body></html>')
        with patch.object(browser.httpx, 'post', return_value=httpx.Response(200, json=reply, request=httpx.Request('POST', 'http://flaresolverr:8191/v1'))):
            with browser.create_client() as client:
                response = client.get(target)
        self.assertEqual(response.json(), {'products': [], 'cursor': None})

    def test_browser_url_validation_and_network_errors_keep_errors_in_httpx_format(self):
        for value in ['', 'ftp://flaresolverr', 'http://secret@flaresolverr:8191/v1', 'http://flaresolverr/v1?secret=value']:
            os.environ['PRICECHARTING_FLARESOLVERR_URL'] = value
            self.assertIsNone(browser.browser_endpoint())
        self.session.get.side_effect = browser.curl_requests.exceptions.RequestException('private-cookie')
        with browser.create_client() as client, self.assertRaises(httpx.RequestError) as caught:
            client.get(URL)
        self.assertNotIn('private-cookie', str(caught.exception))

    def test_normal_http_200_with_passive_cloudflare_scripts_is_not_treated_as_a_challenge(self):
        passive_200 = b'<html><head><script src="/cdn-cgi/challenge-platform/scripts/jsd/main.js"></script></head><body><div id="full-prices">Card guide</div></body></html>'
        os.environ['PRICECHARTING_FLARESOLVERR_URL'] = 'http://flaresolverr:8191'
        self.session.get.return_value = upstream(200, passive_200)
        with patch.object(browser.httpx, 'post') as solve, browser.create_client() as client:
            response = client.get(URL)
        self.assertEqual(response.status_code, 200)
        self.assertIn('Card guide', response.text)
        solve.assert_not_called()

    def test_flaresolverr_accepts_solved_200_with_passive_cf_scripts_and_normalized_path(self):
        encoded_url = 'https://www.pricecharting.com/game/pokemon-scarlet-&-violet/professor%27s-research-189'
        solved_url = "https://www.PriceCharting.com/game/pokemon-scarlet-&-violet/professor's-research-189/"
        os.environ['PRICECHARTING_FLARESOLVERR_URL'] = 'http://flaresolverr:8191'
        self.session.get.return_value = upstream(403, b'<html><script src="https://challenges.cloudflare.com/turnstile/v0/api.js"></script></html>')
        solved_html = '<html><script src="/cdn-cgi/challenge-platform/h/b/orchestrate/chl_page/v1"></script><div id="full-prices">Card guide</div></html>'
        reply = solution(url=solved_url, response=solved_html)
        with patch.object(browser.httpx, 'post', return_value=httpx.Response(200, json=reply, request=httpx.Request('POST', 'http://flaresolverr:8191/v1'))) as solve:
            with browser.create_client() as client:
                response = client.get(encoded_url)
        solve.assert_called_once()
        self.assertEqual(response.status_code, 200)
        self.assertIn('Card guide', response.text)
        self.assertEqual(browser.connection_details()['browser_helper_last_result'], 'solved')
        self.assertEqual(browser.connection_details()['browser_helper_last_reason'], 'ok')

    def test_direct_canonical_same_path_redirect_is_followed_but_cross_card_redirects_stop(self):
        self.session.get.side_effect = [
            upstream(301, b'', location=URL + '/?currency=USD'),
            upstream(200, b'<html>Card guide</html>'),
        ]
        with browser.create_client() as client:
            response = client.get(URL)
        self.assertEqual(response.status_code, 200)
        self.assertIn('Card guide', response.text)
        self.assertEqual(self.session.get.call_count, 2)
        self.assertFalse(self.session.get.call_args.kwargs['allow_redirects'])

        # A redirect to a different card must NOT be followed automatically
        self.session.get.reset_mock()
        self.session.get.side_effect = [upstream(301, b'', location=URL.replace('ninetales-199', 'other-card-1'))]
        with browser.create_client() as client:
            response = client.get(URL)
        self.assertEqual(response.status_code, 301)
        self.assertEqual(self.session.get.call_count, 1)

    def test_stale_clearance_is_invalidated_on_new_challenge_and_reason_is_recorded(self):
        os.environ['PRICECHARTING_FLARESOLVERR_URL'] = 'http://flaresolverr:8191'
        browser._clearance.update(
            cookies=[{'name': 'cf_clearance', 'value': 'expired-token', 'domain': '.pricecharting.com', 'path': '/'}],
            user_agent='Old Browser UA',
            expires_at=9999999999,
        )
        self.session.get.return_value = upstream(403, b'<html><title>Attention Required! | Cloudflare</title></html>')
        with patch.object(browser.httpx, 'post', side_effect=httpx.ReadTimeout('timed out')):
            with browser.create_client() as client:
                response = client.get(URL)
        self.assertEqual(response.status_code, 403)
        self.assertEqual(response.headers.get('cf-mitigated'), 'challenge')
        self.assertEqual(response.headers.get('x-pricecharting-helper-reason'), 'ReadTimeout')
        self.assertEqual(browser.connection_details()['browser_helper_last_reason'], 'ReadTimeout')
        self.assertEqual(browser._clearance['cookies'], [])
        self.assertEqual(browser._clearance['expires_at'], 0)
        events = diagnostics.read_fetch_failures()['events']
        self.assertTrue(any(ev['error_type'] == 'FlareSolverr:ReadTimeout' for ev in events))

    def test_price_batch_commits_before_progress_so_second_sqlite_connection_never_locks(self):
        with tempfile.TemporaryDirectory() as tmp:
            engine = create_sqlite_engine('sqlite:///' + (Path(tmp) / 'lock_test.sqlite3').as_posix())
            initialize_schema(engine, Base.metadata)
            SessionLocal = sessionmaker(bind=engine, autoflush=False)
            try:
                with SessionLocal() as db:
                    db.add(Set(id='set_en', tcg_set_id='tcgc1', name='Obsidian Flames', lang='en', printed_total=197))
                    c1 = Card(id='tcgc1_en', tcg_card_id='tcgc1', set_id='tcgc1', name='Pikachu', number='1', lang='en',
                              variants_detailed=[{'variantId': 'v1', 'type': 'normal', 'label': 'Normal'}, {'variantId': 'v2', 'type': 'reverse', 'label': 'Reverse Holo'}])
                    c2 = Card(id='tcgc2_en', tcg_card_id='tcgc2', set_id='tcgc1', name='Charmander', number='2', lang='en',
                              variants_detailed=[{'variantId': 'v3', 'type': 'normal', 'label': 'Normal'}])
                    db.add_all([c1, c2])
                    freeze_official_variants(c1)
                    freeze_official_variants(c2)
                    db.commit()

                progress_writes = []

                def progress_on_second_connection(**values):
                    # Mirror sync_jobs._change(): open a second SQLite connection and commit immediately.
                    with SessionLocal() as other_db:
                        row = other_db.get(Setting, 'sync_jobs_state')
                        if row is None:
                            row = Setting(key='sync_jobs_state', value='{}')
                            other_db.add(row)
                        row.value = '{"message": "ok"}'
                        other_db.commit()
                        progress_writes.append(values.get('message'))

                fake_rows = [
                    pc._index_row({'title': 'Pikachu #1', 'url': 'https://www.pricecharting.com/game/pokemon-obsidian-flames/pikachu-1', 'raw': '$1.50'},
                                  'https://www.pricecharting.com/console/pokemon-obsidian-flames'),
                ]
                with SessionLocal() as db, patch.object(pc, 'get_index', return_value=fake_rows), patch.object(pc.website, 'check_available'):
                    updated = pc.update_prices(db, ['tcgc1_en', 'tcgc2_en'], raw_only=True, details=False, progress=progress_on_second_connection)
                self.assertEqual(updated, ['tcgc1_en'])
                self.assertGreaterEqual(len(progress_writes), 3)
            finally:
                engine.dispose()
