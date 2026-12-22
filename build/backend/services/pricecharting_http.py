"""Browser-profile HTTP with one bounded FlareSolverr fallback for public PriceCharting pages."""

import json
import logging
import os
import threading
import time
from datetime import datetime, timezone
from urllib.parse import unquote

import httpx
from bs4 import BeautifulSoup
from curl_cffi import requests as curl_requests

from services.fetch_diagnostics import record_fetch_failure

logger = logging.getLogger(__name__)
_state_guard = threading.Lock()
_clearance = {'cookies': [], 'user_agent': '', 'expires_at': 0}
_last_browser_result = None
_last_browser_attempt = None
_last_browser_reason = None
_DECODED_HEADERS = {'content-encoding', 'content-length', 'transfer-encoding'}
_ALLOWED_PREFIXES = ('/game/pokemon-', '/console/pokemon-')


def _normalize_path(path: str) -> str:
    return unquote(path or '').rstrip('/').lower()


def _is_allowed_url(url: httpx.URL) -> bool:
    if url.scheme != 'https' or (url.host or '').lower() != 'www.pricecharting.com':
        return False
    if url.port not in {None, 443} or url.userinfo:
        return False
    return _normalize_path(url.path).startswith(_ALLOWED_PREFIXES)


def _is_same_allowed_path(requested: httpx.URL, candidate: httpx.URL) -> bool:
    if not _is_allowed_url(requested) or not _is_allowed_url(candidate):
        return False
    return _normalize_path(requested.path) == _normalize_path(candidate.path)


def browser_endpoint():
    value = os.environ.get('PRICECHARTING_FLARESOLVERR_URL', '').strip()
    if not value:
        return None
    try:
        url = httpx.URL(value)
        if url.scheme not in {'http', 'https'} or not url.host or url.userinfo or url.query or url.fragment:
            return None
        path = url.path.rstrip('/')
        return str(url.copy_with(path=path + ('/v1' if not path.endswith('/v1') else '')))
    except (ValueError, httpx.InvalidURL):
        return None


def connection_details():
    with _state_guard:
        return {
            'transport': 'curl_cffi',
            'browser_helper_configured': bool(browser_endpoint()),
            'browser_helper_last_result': _last_browser_result,
            'browser_helper_last_reason': _last_browser_reason,
            'browser_helper_last_attempt': _last_browser_attempt,
        }


def _browser_result(value, reason=None):
    global _last_browser_result, _last_browser_attempt, _last_browser_reason
    with _state_guard:
        _last_browser_result = value
        _last_browser_reason = reason
        _last_browser_attempt = datetime.now(timezone.utc).isoformat()


def _challenge(response):
    if response.headers.get('cf-mitigated', '').lower() == 'challenge':
        return True
    if response.status_code not in {200, 403, 503}:
        return False
    body = response.content[:65536].lower()
    if response.status_code == 200:
        # Normal HTTP 200 pages behind Cloudflare frequently include passive JS
        # detection beacons (/cdn-cgi/challenge-platform/) or Turnstile scripts.
        # On HTTP 200, only treat genuine Cloudflare interstitials as unsolved.
        return any(marker in body for marker in (
            b'<title>just a moment',
            b'<title>attention required! | cloudflare',
            b'id="challenge-running"',
            b'id="challenge-stage"',
            b'window._cf_chl_opt',
            b'enable javascript and cookies to continue',
            b'checking if the site connection is secure',
        ))
    return any(marker in body for marker in (
        b'/cdn-cgi/challenge-platform/',
        b'cf-chl-',
        b'<title>just a moment',
        b'<title>attention required! | cloudflare',
        b'challenges.cloudflare.com',
        b'id="challenge-running"',
        b'id="challenge-stage"',
        b'window._cf_chl_opt',
        b'enable javascript and cookies to continue',
        b'checking if the site connection is secure',
        b'verify you are human',
        b'__cf_chl_tk',
        b'__cf_chl_rt_tk',
    ))


class _BrowserHelperError(ValueError):
    def __init__(self, reason: str, detail: str, *, status: int | None = None):
        super().__init__(detail)
        self.reason = reason
        self.status = status


class PriceChartingTransport(httpx.BaseTransport):
    def __init__(self):
        self.session = curl_requests.Session(impersonate='chrome', verify=os.environ.get('SSL_CERT_FILE') or True)
        self._injected_user_agent = None

    def _clear_injected_clearance(self):
        if self._injected_user_agent and self.session.headers.get('User-Agent') == self._injected_user_agent:
            self.session.headers.pop('User-Agent', None)
        self._injected_user_agent = None

    def _use_clearance(self):
        with _state_guard:
            if _clearance['expires_at'] <= time.time():
                self._clear_injected_clearance()
                return
            user_agent = _clearance['user_agent']
            cookies = list(_clearance['cookies'])
        if user_agent:
            self.session.headers.update({'User-Agent': user_agent})
            self._injected_user_agent = user_agent
        for cookie in cookies:
            self.session.cookies.set(cookie['name'], cookie['value'], domain=cookie['domain'], path=cookie['path'])

    def _invalidate_clearance(self):
        with _state_guard:
            _clearance.update(cookies=[], user_agent='', expires_at=0)
        self._clear_injected_clearance()

    def _browser(self, request):
        endpoint = browser_endpoint()
        if not endpoint:
            return None
        _browser_result('running')
        started = time.monotonic()
        try:
            # No persistent browser is retained: FlareSolverr closes its temporary
            # session after responding. Only public-site cookies live in memory.
            result = httpx.post(
                endpoint,
                json={'cmd': 'request.get', 'url': str(request.url), 'maxTimeout': 45000, 'disableMedia': True},
                timeout=httpx.Timeout(50, connect=3),
                follow_redirects=False,
                trust_env=False,
            )
            result.raise_for_status()
            data = result.json()
            solution = data.get('solution') if isinstance(data, dict) and data.get('status') == 'ok' else None
            if not isinstance(solution, dict):
                raise _BrowserHelperError('helper_error', 'Browser could not solve the challenge')
            final = httpx.URL(solution.get('url', ''))
            if not _is_same_allowed_path(request.url, final):
                raise _BrowserHelperError('redirect_mismatch', 'Browser returned another page')
            body, status = solution.get('response'), solution.get('status')
            if not isinstance(body, str) or not isinstance(status, int) or status != 200:
                raise _BrowserHelperError(
                    'non_200_status',
                    'Browser did not return a successful page',
                    status=status if isinstance(status, int) else None,
                )
            headers = [
                (name, str(value))
                for name, value in (solution.get('headers') or {}).items()
                if name.lower() not in _DECODED_HEADERS and not name.startswith(':')
            ]
            response = httpx.Response(status, headers=headers, text=body, request=request)
            response.encoding = 'utf-8'  # FlareSolverr already decoded the page.
            if _challenge(response):
                raise _BrowserHelperError('unsolved_challenge', 'Browser returned an unsolved challenge', status=status)
            if request.url.params.get('format') == 'json':
                # Chromium wraps JSON navigations in an HTML <pre> element.
                if body.lstrip().startswith('<'):
                    pre = BeautifulSoup(body, 'html.parser').find('pre')
                    body = pre.get_text() if pre else ''
                try:
                    parsed_json = json.loads(body)
                except ValueError as exc:
                    raise _BrowserHelperError('invalid_json', 'Browser returned invalid JSON pagination', status=status) from exc
                response = httpx.Response(200, json=parsed_json, request=request)
            cookies = []
            for cookie in solution.get('cookies') or []:
                if not isinstance(cookie, dict):
                    continue
                domain = (cookie.get('domain') or '').lstrip('.').lower()
                if domain not in {'pricecharting.com', 'www.pricecharting.com'}:
                    continue
                if isinstance(cookie.get('name'), str) and isinstance(cookie.get('value'), str):
                    cookies.append({
                        'name': cookie['name'],
                        'value': cookie['value'],
                        'domain': cookie['domain'],
                        'path': cookie.get('path') or '/',
                    })
            user_agent = solution.get('userAgent')
            if isinstance(user_agent, str) and user_agent:
                with _state_guard:
                    _clearance.update(cookies=cookies, user_agent=user_agent, expires_at=time.time() + 900)
                self._use_clearance()
            _browser_result('solved', reason='ok')
            logger.info('PriceCharting browser challenge resolved')
            return response
        except _BrowserHelperError as error:
            # Do not log response HTML, clearance cookies, or helper error text.
            _browser_result('failed', reason=error.reason)
            logger.warning(
                'PriceCharting browser helper failed (reason=%s status=%s); provider cooldown remains in effect',
                error.reason,
                error.status,
            )
            record_fetch_failure(
                str(request.url),
                source='pricecharting-prices',
                status=error.status,
                error_type=f'FlareSolverr:{error.reason}',
                elapsed_ms=(time.monotonic() - started) * 1000,
            )
            return None
        except (httpx.HTTPError, ValueError, TypeError, AttributeError) as error:
            # Do not log response HTML, clearance cookies, or helper error text.
            reason = type(error).__name__
            _browser_result('failed', reason=reason)
            logger.warning('PriceCharting browser helper failed (%s); provider cooldown remains in effect', reason)
            record_fetch_failure(
                str(request.url),
                source='pricecharting-prices',
                error_type=f'FlareSolverr:{reason}',
                elapsed_ms=(time.monotonic() - started) * 1000,
            )
            return None

    def _direct_get(self, request, headers):
        current_request = request
        for _ in range(4):
            try:
                upstream = self.session.get(str(current_request.url), headers=headers, timeout=25, allow_redirects=False)
            except curl_requests.exceptions.RequestException as error:
                raise httpx.RequestError('Could not connect to PriceCharting', request=current_request) from error
            response = httpx.Response(
                upstream.status_code,
                headers=[(name, value) for name, value in upstream.headers.multi_items() if name.lower() not in _DECODED_HEADERS],
                content=upstream.content,
                request=current_request,
            )
            if response.status_code in {301, 302, 303, 307, 308}:
                location = response.headers.get('location')
                if location:
                    target = current_request.url.join(location)
                    if _is_same_allowed_path(request.url, target):
                        current_request = httpx.Request('GET', target)
                        continue
            return response, current_request
        return response, current_request

    def handle_request(self, request):
        if request.method != 'GET' or not _is_allowed_url(request.url):
            raise httpx.RequestError('Unexpected PriceCharting request destination', request=request)
        self._use_clearance()
        # Keep the browser profile's UA/encoding and cookie jar; HTTPX otherwise
        # replaces its UA with python-httpx, which conflicts with clearance.
        headers = [
            (name, value)
            for name, value in request.headers.multi_items()
            if name.lower() not in {'user-agent', 'accept-encoding', 'cookie', 'connection'}
            and not (name.lower() == 'accept' and value == '*/*')
        ]
        response, effective_request = self._direct_get(request, headers)
        if _challenge(response):
            # Invalidate any stale clearance cookies before asking FlareSolverr
            # to solve a fresh challenge.
            self._invalidate_clearance()
            # Preserve the challenge classification even for HTML-only challenges.
            response.headers['cf-mitigated'] = 'challenge'
            solved = self._browser(effective_request)
            if solved is not None:
                return solved
            reason = connection_details().get('browser_helper_last_reason')
            if reason:
                response.headers['x-pricecharting-helper-reason'] = str(reason)
        return response

    def close(self):
        self.session.close()


def create_client():
    return httpx.Client(transport=PriceChartingTransport(), timeout=25, follow_redirects=False)
