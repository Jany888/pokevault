"""Browser-profile HTTP with one bounded FlareSolverr fallback for public Cardmarket seller offer pages."""

import logging
import os
import re
import threading
import time
from datetime import datetime, timezone

import httpx
from curl_cffi import requests as curl_requests

from services.fetch_diagnostics import record_fetch_failure

logger = logging.getLogger(__name__)
_state_guard = threading.Lock()
_clearance = {'cookies': [], 'user_agent': '', 'expires_at': 0}
_last_browser_result = None
_last_browser_attempt = None
_last_browser_reason = None
_DECODED_HEADERS = {'content-encoding', 'content-length', 'transfer-encoding'}
_OFFERS_PATH_RE = re.compile(
    r'^/(?P<lang>[a-z]{2})/Pokemon/Users/(?P<seller>[A-Za-z0-9._-]{1,80})/Offers(?:/(?P<category>[A-Za-z0-9_-]+))?/?$',
    re.IGNORECASE,
)


def parse_cardmarket_offers_url(raw_url: str) -> dict:
    """Validate and canonicalize a public Cardmarket Pokemon seller offers URL."""
    if not isinstance(raw_url, str) or not raw_url.strip():
        raise ValueError('Enter a Cardmarket seller offers URL')
    try:
        parsed = httpx.URL(raw_url.strip())
    except (ValueError, httpx.InvalidURL) as exc:
        raise ValueError('Invalid Cardmarket URL') from exc
    if parsed.scheme != 'https' or parsed.port not in {None, 443} or parsed.userinfo:
        raise ValueError('Cardmarket URL must use HTTPS on www.cardmarket.com')
    host = (parsed.host or '').lower()
    if host not in {'www.cardmarket.com', 'cardmarket.com'}:
        raise ValueError('Only www.cardmarket.com Pokemon seller offer URLs are supported')
    match = _OFFERS_PATH_RE.match(parsed.path or '')
    if not match:
        raise ValueError('URL must point to a Cardmarket Pokemon seller offers page (e.g. /en/Pokemon/Users/<Shop>/Offers)')
    lang = match.group('lang').lower()
    seller = match.group('seller')
    category = match.group('category')
    canonical_url = f'https://www.cardmarket.com/{lang}/Pokemon/Users/{seller}/Offers'
    return {
        'canonical_url': canonical_url,
        'seller_username': seller,
        'lang': lang,
        'initial_category': category,
    }


def _match_allowed_url(url: httpx.URL):
    if url.scheme != 'https' or (url.host or '').lower() != 'www.cardmarket.com':
        return None
    if url.port not in {None, 443} or url.userinfo:
        return None
    return _OFFERS_PATH_RE.match(url.path or '')


def _is_allowed_url(url: httpx.URL) -> bool:
    return _match_allowed_url(url) is not None


def _is_same_seller_offers_url(requested: httpx.URL, candidate: httpx.URL) -> bool:
    req_match = _match_allowed_url(requested)
    cand_match = _match_allowed_url(candidate)
    if req_match is None or cand_match is None:
        return False
    return req_match.group('seller').casefold() == cand_match.group('seller').casefold()


def browser_endpoint():
    if 'CARDMARKET_FLARESOLVERR_URL' in os.environ:
        value = os.environ.get('CARDMARKET_FLARESOLVERR_URL', '').strip()
    else:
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
        # Normal 200 Cardmarket pages include passive Cloudflare JS-detection
        # beacons (/cdn-cgi/challenge-platform/) and Turnstile scripts
        # (challenges.cloudflare.com) for login/cart forms. On HTTP 200, only
        # treat actual Cloudflare interstitial challenge pages as unsolved.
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


class CardmarketTransport(httpx.BaseTransport):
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
                raise _BrowserHelperError('helper_error', 'FlareSolverr could not solve the Cardmarket challenge')
            final = httpx.URL(solution.get('url', ''))
            # Cardmarket commonly redirects /Users/<seller>/Offers -> /Users/<seller>/Offers/Singles
            # (or normalizes casing/query parameters). Allow redirects strictly within the same seller's Offers.
            if not _is_same_seller_offers_url(request.url, final):
                raise _BrowserHelperError('redirect_mismatch', 'FlareSolverr landed outside the seller offers page')
            body, status = solution.get('response'), solution.get('status')
            if not isinstance(body, str) or not isinstance(status, int) or status != 200:
                raise _BrowserHelperError(
                    'non_200_status',
                    f'FlareSolverr returned HTTP {status} from Cardmarket',
                    status=status if isinstance(status, int) else None,
                )
            headers = [
                (name, str(value))
                for name, value in (solution.get('headers') or {}).items()
                if name.lower() not in _DECODED_HEADERS and not name.startswith(':')
            ]
            final_request = httpx.Request('GET', final)
            response = httpx.Response(status, headers=headers, text=body, request=final_request)
            response.encoding = 'utf-8'
            if _challenge(response):
                raise _BrowserHelperError('unsolved_challenge', 'Cardmarket Cloudflare challenge remained unsolved', status=status)
            cookies = []
            for cookie in solution.get('cookies') or []:
                if not isinstance(cookie, dict):
                    continue
                domain = (cookie.get('domain') or '').lstrip('.').lower()
                if domain not in {'cardmarket.com', 'www.cardmarket.com'}:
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
            logger.info('Cardmarket browser challenge resolved')
            return response
        except _BrowserHelperError as error:
            _browser_result('failed', reason=error.reason)
            logger.warning(
                'Cardmarket browser helper failed (reason=%s status=%s)',
                error.reason,
                error.status,
            )
            record_fetch_failure(
                str(request.url),
                source='cardmarket-shops',
                status=error.status,
                error_type=f'FlareSolverr:{error.reason}',
                elapsed_ms=(time.monotonic() - started) * 1000,
            )
            return None
        except (httpx.HTTPError, ValueError, TypeError, AttributeError) as error:
            _browser_result('failed', reason=type(error).__name__)
            logger.warning('Cardmarket browser helper failed (%s)', type(error).__name__)
            record_fetch_failure(
                str(request.url),
                source='cardmarket-shops',
                error_type=f'FlareSolverr:{type(error).__name__}',
                elapsed_ms=(time.monotonic() - started) * 1000,
            )
            return None

    def _direct_get(self, request, headers):
        current_request = request
        for _ in range(4):
            try:
                upstream = self.session.get(str(current_request.url), headers=headers, timeout=25, allow_redirects=False)
            except curl_requests.exceptions.RequestException as error:
                raise httpx.RequestError('Could not connect to Cardmarket', request=current_request) from error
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
                    if _is_same_seller_offers_url(request.url, target):
                        current_request = httpx.Request('GET', target)
                        continue
            return response, current_request
        return response, current_request

    def handle_request(self, request):
        if request.method != 'GET' or not _is_allowed_url(request.url):
            raise httpx.RequestError('Unexpected Cardmarket request destination', request=request)
        self._use_clearance()
        headers = [
            (name, value)
            for name, value in request.headers.multi_items()
            if name.lower() not in {'user-agent', 'accept-encoding', 'cookie', 'connection'}
            and not (name.lower() == 'accept' and value == '*/*')
        ]
        started = time.monotonic()
        response, effective_request = self._direct_get(request, headers)
        if _challenge(response):
            self._invalidate_clearance()
            response.headers['cf-mitigated'] = 'challenge'
            solved = self._browser(effective_request)
            if solved is not None:
                return solved
            record_fetch_failure(
                str(effective_request.url),
                source='cardmarket-shops',
                status=response.status_code,
                error_type='CloudflareChallenge',
                elapsed_ms=(time.monotonic() - started) * 1000,
                headers=response.headers,
            )
            reason = connection_details().get('browser_helper_last_reason')
            if reason:
                response.headers['x-cardmarket-helper-reason'] = str(reason)
        elif response.status_code >= 400 and response.status_code != 404:
            record_fetch_failure(
                str(effective_request.url),
                source='cardmarket-shops',
                status=response.status_code,
                error_type='HTTPError',
                elapsed_ms=(time.monotonic() - started) * 1000,
                headers=response.headers,
            )
        return response

    def close(self):
        self.session.close()


def create_client():
    return httpx.Client(transport=CardmarketTransport(), timeout=25, follow_redirects=False)
