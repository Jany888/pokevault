"""Browser transport, challenge recovery, cookie reuse and failure boundaries."""

import os
import unittest
from types import SimpleNamespace
from unittest.mock import Mock, patch

import httpx

from services import pricecharting_http as browser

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
        patch.object(browser, '_last_browser_attempt', None).start()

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
