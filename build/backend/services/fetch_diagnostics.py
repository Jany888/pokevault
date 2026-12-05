from collections import deque
from contextlib import asynccontextmanager, contextmanager
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
import json
import logging
from logging.handlers import RotatingFileHandler
import os
from pathlib import Path
import re
import threading
import time
from urllib.parse import urlsplit
import uuid

import httpx
from services.storage_permissions import ensure_directory


FETCH_LOG_PATH = Path(os.getenv("FETCH_LOG_PATH", "/app/data/fetch-logs/failures.jsonl"))
_LOCK = threading.RLock()
_RECENT = deque(maxlen=200)
_STORAGE_ERROR = False
_FILE_LOGGER = logging.getLogger("pokevault.fetch_failures")
_FILE_LOGGER.propagate = False
_FILE_LOGGER.setLevel(logging.WARNING)
_EVENT_FIELDS = {"id", "time", "source", "method", "url", "status", "error_type", "elapsed_ms", "request_id", "failure_reason", "retry_after_seconds"}


def retry_after_seconds(headers, *, now=None):
    """Read a bounded server delay without retaining arbitrary header content."""
    value = (headers or {}).get("retry-after", "")
    try:
        if str(value).isdigit():
            return min(int(value), 7 * 24 * 3600)
        date = parsedate_to_datetime(str(value))
        if date.tzinfo is None:
            date = date.replace(tzinfo=timezone.utc)
        return min(max(0, int((date - (now or datetime.now(timezone.utc))).total_seconds())), 7 * 24 * 3600)
    except (ValueError, TypeError, OverflowError):
        return None


def response_failure_reason(status, headers):
    if str((headers or {}).get("cf-mitigated", "")).lower() == "challenge":
        return "cloudflare_challenge"
    return {403: "access_denied", 429: "rate_limited", 503: "service_unavailable"}.get(status)


def safe_fetch_url(url):
    try:
        parsed = urlsplit(str(url))
        host = parsed.hostname or "unknown-host"
        if host not in {"api.tcgdex.net", "assets.tcgdex.net", "www.tcgcollector.com", "static.tcgcollector.com"}:
            return f"https://{host}/[path-redacted]"
        return f"https://{host}{parsed.path[:1024]}"
    except (TypeError, ValueError):
        return "[invalid-url]"


def _handler():
    expected = str(FETCH_LOG_PATH.resolve())
    for existing in list(_FILE_LOGGER.handlers):
        if getattr(existing, "baseFilename", None) == expected:
            return existing
        _FILE_LOGGER.removeHandler(existing)
        existing.close()
    ensure_directory(FETCH_LOG_PATH.parent)
    handler = RotatingFileHandler(FETCH_LOG_PATH, maxBytes=1024 * 1024, backupCount=2, encoding="utf-8")
    handler.setFormatter(logging.Formatter("%(message)s"))
    _FILE_LOGGER.addHandler(handler)
    return handler


def record_fetch_failure(url, *, source="tcgdex", method="GET", status=None, error_type="HTTPError", elapsed_ms=None, headers=None):
    global _STORAGE_ERROR
    request_id = None
    if headers:
        for key in ("cf-ray", "x-request-id", "x-correlation-id"):
            value = headers.get(key)
            if value and re.fullmatch(r"[A-Za-z0-9_.:-]{1,160}", str(value)):
                request_id = str(value)
                break
    event = {
        "id": uuid.uuid4().hex[:12],
        "time": datetime.now(timezone.utc).isoformat(),
        "source": source,
        "method": method,
        "url": safe_fetch_url(url),
        "status": status,
        "error_type": error_type,
        "elapsed_ms": int(elapsed_ms) if elapsed_ms is not None else None,
        "request_id": request_id,
        "failure_reason": response_failure_reason(status, headers),
        "retry_after_seconds": retry_after_seconds(headers),
    }
    with _LOCK:
        _RECENT.append(event)
        try:
            _handler()
            _FILE_LOGGER.warning(json.dumps(event, ensure_ascii=True))
            _STORAGE_ERROR = False
        except (OSError, ValueError):
            _STORAGE_ERROR = True
    logging.getLogger(__name__).warning("Fetch failure %s: %s %s status=%s error=%s", event["id"], source, event["url"], status, error_type)
    return event["id"]


def read_fetch_failures(limit=100, status=None):
    global _STORAGE_ERROR
    events = {}
    with _LOCK:
        for suffix in (".2", ".1", ""):
            try:
                path = Path(str(FETCH_LOG_PATH) + suffix)
                if not path.exists():
                    continue
                with path.open(encoding="utf-8") as stream:
                    for line in deque(stream, maxlen=2000):
                        try:
                            event = json.loads(line)
                            if isinstance(event, dict) and isinstance(event.get("id"), str):
                                events[event["id"]] = {key: value for key, value in event.items() if key in _EVENT_FIELDS}
                        except (ValueError, TypeError):
                            continue
            except (OSError, UnicodeError):
                _STORAGE_ERROR = True
        for event in _RECENT:
            events[event["id"]] = dict(event)
        rows = [event for event in events.values() if status is None or event.get("status") == status]
        rows.sort(key=lambda event: event.get("time", ""), reverse=True)
        return {"events": rows[:max(1, min(int(limit), 2000))], "persistent": not _STORAGE_ERROR}


def clear_fetch_failures():
    with _LOCK:
        _RECENT.clear()
        for handler in list(_FILE_LOGGER.handlers):
            _FILE_LOGGER.removeHandler(handler)
            handler.close()
        for suffix in ("", ".1", ".2"):
            Path(str(FETCH_LOG_PATH) + suffix).unlink(missing_ok=True)


def _record_response(response, url, source, started):
    status = response.status_code
    content_type = response.headers.get("content-type", "").lower()
    invalid_json_type = source in {"tcgdex", "tcgdex-scan"} and 200 <= status < 300 and "text/html" in content_type
    challenge = response_failure_reason(status, response.headers) == "cloudflare_challenge"
    if status >= 400 or invalid_json_type or challenge:
        event_id = record_fetch_failure(
            url, source=source, status=status,
            error_type="CloudflareChallenge" if challenge else "UnexpectedContentType" if invalid_json_type else "HTTPError",
            elapsed_ms=(time.perf_counter() - started) * 1000, headers=response.headers,
        )
        extensions = getattr(response, "extensions", None)
        if isinstance(extensions, dict):
            extensions["fetch_failure_id"] = event_id


def fetch_get(client, url, *, source="tcgdex", **kwargs):
    started = time.perf_counter()
    try:
        response = client.get(url, **kwargs)
    except httpx.RequestError as exc:
        exc.fetch_failure_id = record_fetch_failure(url, source=source, error_type=type(exc).__name__, elapsed_ms=(time.perf_counter() - started) * 1000)
        raise
    _record_response(response, url, source, started)
    return response


def fetch_json(response, url, *, source="tcgdex"):
    try:
        return response.json()
    except ValueError as exc:
        extensions = getattr(response, "extensions", {})
        existing_id = extensions.get("fetch_failure_id") if isinstance(extensions, dict) else None
        exc.fetch_failure_id = existing_id or record_fetch_failure(
            url, source=source, status=response.status_code, error_type="InvalidJSON", headers=response.headers,
        )
        raise


async def async_fetch_get(client, url, *, source="tcgdex-scan", **kwargs):
    started = time.perf_counter()
    try:
        response = await client.get(url, **kwargs)
    except httpx.RequestError as exc:
        exc.fetch_failure_id = record_fetch_failure(url, source=source, error_type=type(exc).__name__, elapsed_ms=(time.perf_counter() - started) * 1000)
        raise
    _record_response(response, url, source, started)
    return response


@contextmanager
def fetch_stream(client, url, *, source="custom-image", **kwargs):
    started = time.perf_counter()
    try:
        with client.stream("GET", url, **kwargs) as response:
            _record_response(response, url, source, started)
            yield response
    except httpx.RequestError as exc:
        record_fetch_failure(url, source=source, error_type=type(exc).__name__, elapsed_ms=(time.perf_counter() - started) * 1000)
        raise


@asynccontextmanager
async def async_fetch_stream(client, url, *, source="scan-candidate-image", **kwargs):
    started = time.perf_counter()
    try:
        async with client.stream("GET", url, **kwargs) as response:
            _record_response(response, url, source, started)
            yield response
    except httpx.RequestError as exc:
        record_fetch_failure(url, source=source, error_type=type(exc).__name__, elapsed_ms=(time.perf_counter() - started) * 1000)
        raise
