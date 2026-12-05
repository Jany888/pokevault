"""Browser-profile HTTP with one bounded browser fallback for public card pages."""

import json
import logging
import os
import threading
import time
from datetime import datetime, timezone

import httpx
from bs4 import BeautifulSoup
from curl_cffi import requests as curl_requests

logger = logging.getLogger(__name__)
_state_guard = threading.Lock()
_clearance = {'cookies': [], 'user_agent': '', 'expires_at': 0}
_last_browser_result = None
_last_browser_attempt = None
_DECODED_HEADERS = {'content-encoding', 'content-length', 'transfer-encoding'}


def browser_endpoint():
    value = os.environ.get('PRICECHARTING_FLARESOLVERR_URL', '').strip()
    if not value:
        return None
    try:
        url = httpx.URL(value)
        if url.scheme not in {'http', 'https'} or not url.host or url.userinfo or url.query or url.fragment:
            return None
        return str(url.copy_with(path=url.path.rstrip('/') + ('/v1' if not url.path.rstrip('/').endswith('/v1') else '')))
    except (ValueError, httpx.InvalidURL):
        return None


def connection_details():
    with _state_guard:
        return {'transport': 'curl_cffi', 'browser_helper_configured': bool(browser_endpoint()),
                'browser_helper_last_result': _last_browser_result, 'browser_helper_last_attempt': _last_browser_attempt}


def _browser_result(value):
    global _last_browser_result, _last_browser_attempt
    with _state_guard:
        _last_browser_result = value
        _last_browser_attempt = datetime.now(timezone.utc).isoformat()


def _challenge(response):
    if response.headers.get('cf-mitigated', '').lower() == 'challenge':
        return True
    if response.status_code not in {200, 403, 503}:
        return False
    body = response.content[:65536].lower()
    return any(marker in body for marker in (b'/cdn-cgi/challenge-platform/', b'cf-chl-', b'<title>just a moment'))


class PriceChartingTransport(httpx.BaseTransport):
    def __init__(self):
        self.session = curl_requests.Session(impersonate='chrome', verify=os.environ.get('SSL_CERT_FILE') or True)

    def _use_clearance(self):
        with _state_guard:
            if _clearance['expires_at'] <= time.time():
                return
            self.session.headers.update({'User-Agent': _clearance['user_agent']})
            for cookie in _clearance['cookies']:
                self.session.cookies.set(cookie['name'], cookie['value'], domain=cookie['domain'], path=cookie['path'])

    def _browser(self, request):
        endpoint = browser_endpoint()
        if not endpoint:
            return None
        _browser_result('running')
        try:
            # No persistent browser is retained: FlareSolverr closes its temporary
            # session after responding. Only public-site cookies live in memory.
            result = httpx.post(endpoint, json={'cmd': 'request.get', 'url': str(request.url), 'maxTimeout': 45000, 'disableMedia': True},
                                timeout=httpx.Timeout(50, connect=3), follow_redirects=False, trust_env=False)
            result.raise_for_status()
            data = result.json()
            solution = data.get('solution') if isinstance(data, dict) and data.get('status') == 'ok' else None
            if not isinstance(solution, dict):
                raise ValueError('Browser could not solve the challenge')
            final = httpx.URL(solution.get('url', ''))
            if final.scheme != 'https' or final.host != 'www.pricecharting.com' or final.port not in {None, 443} or final.userinfo or final.path != request.url.path:
                raise ValueError('Browser returned another page')
            body, status = solution.get('response'), solution.get('status')
            if not isinstance(body, str) or not isinstance(status, int) or status != 200:
                raise ValueError('Browser did not return a successful page')
            headers = [(name, str(value)) for name, value in (solution.get('headers') or {}).items()
                       if name.lower() not in _DECODED_HEADERS and not name.startswith(':')]
            response = httpx.Response(status, headers=headers, text=body, request=request)
            response.encoding = 'utf-8'  # FlareSolverr already decoded the page.
            if _challenge(response):
                raise ValueError('Browser returned an unsolved challenge')
            if request.url.params.get('format') == 'json':
                # Chromium wraps JSON navigations in an HTML <pre> element.
                if body.lstrip().startswith('<'):
                    pre = BeautifulSoup(body, 'html.parser').find('pre')
                    body = pre.get_text() if pre else ''
                response = httpx.Response(200, json=json.loads(body), request=request)
            cookies = []
            for cookie in solution.get('cookies') or []:
                if not isinstance(cookie, dict) or cookie.get('domain', '').lstrip('.') not in {'pricecharting.com', 'www.pricecharting.com'}:
                    continue
                if isinstance(cookie.get('name'), str) and isinstance(cookie.get('value'), str):
                    cookies.append({'name': cookie['name'], 'value': cookie['value'], 'domain': cookie['domain'], 'path': cookie.get('path') or '/'})
            user_agent = solution.get('userAgent')
            if isinstance(user_agent, str) and user_agent:
                with _state_guard:
                    _clearance.update(cookies=cookies, user_agent=user_agent, expires_at=time.time() + 900)
                self._use_clearance()
            _browser_result('solved')
            logger.info('PriceCharting browser challenge resolved')
            return response
        except (httpx.HTTPError, ValueError, TypeError, AttributeError) as error:
            # Do not log response HTML, clearance cookies, or helper error text.
            _browser_result('failed')
            logger.warning('PriceCharting browser helper failed (%s); provider cooldown remains in effect', type(error).__name__)
            return None

    def handle_request(self, request):
        if request.method != 'GET' or request.url.scheme != 'https' or request.url.host != 'www.pricecharting.com' or request.url.port not in {None, 443} or request.url.userinfo or not request.url.path.startswith(('/game/pokemon-', '/console/pokemon-')):
            raise httpx.RequestError('Unexpected PriceCharting request destination', request=request)
        self._use_clearance()
        # Keep the browser profile's UA/encoding and cookie jar; HTTPX otherwise
        # replaces its UA with python-httpx, which conflicts with clearance.
        headers = [(name, value) for name, value in request.headers.multi_items()
                   if name.lower() not in {'user-agent', 'accept-encoding', 'cookie', 'connection'}
                   and not (name.lower() == 'accept' and value == '*/*')]
        try:
            upstream = self.session.get(str(request.url), headers=headers, timeout=25, allow_redirects=False)
        except curl_requests.exceptions.RequestException as error:
            raise httpx.RequestError('Could not connect to PriceCharting', request=request) from error
        response = httpx.Response(upstream.status_code, headers=[(name, value) for name, value in upstream.headers.multi_items()
                                  if name.lower() not in _DECODED_HEADERS], content=upstream.content, request=request)
        if _challenge(response):
            # Preserve the challenge classification even for HTML-only challenges.
            response.headers['cf-mitigated'] = 'challenge'
            solved = self._browser(request)
            if solved is not None:
                return solved
        return response

    def close(self):
        self.session.close()


def create_client():
    return httpx.Client(transport=PriceChartingTransport(), timeout=25, follow_redirects=False)
