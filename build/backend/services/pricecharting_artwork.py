"""Conservative public-catalogue matching. No image is fetched for an uncertain match."""

import io
import json
import re
import threading
import time
import unicodedata
from datetime import datetime, timezone
import math
from pathlib import Path
from urllib.parse import quote, unquote, urljoin, urlsplit

import httpx
from bs4 import BeautifulSoup
from PIL import Image

from models import Setting
from services.collection_photos import MAX_UPLOAD_BYTES, InvalidPhoto, normalize_photo
from services.fetch_diagnostics import fetch_get, response_failure_reason, retry_after_seconds
from services.pricecharting_http import create_client, connection_details

BASE = "https://www.pricecharting.com"
_guard = threading.Lock()
_request_guard = threading.Lock()
_next_request = 0.0
_blocked_until = 0.0
_blocked_reason = None
_blocked_status = None


class ArtworkUnavailable(RuntimeError):
    pass


class PriceChartingBlocked(ArtworkUnavailable):
    """Provider refusal: retry the job later, without rejecting card matches."""

    def __init__(self, reason, status, retry_at):
        self.reason, self.status, self.retry_at = reason, status, retry_at
        descriptions = {
            "cloudflare_challenge": "PriceCharting requires Cloudflare browser verification",
            "access_denied": "PriceCharting denied automated access",
            "rate_limited": "PriceCharting rate limited requests",
            "service_unavailable": "PriceCharting is temporarily unavailable",
        }
        message = descriptions.get(reason, "PriceCharting refused the request")
        retry = datetime.fromtimestamp(retry_at, timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
        super().__init__(f"{message} (HTTP {status}); automatic requests paused until {retry}")


def connection_status():
    with _guard:
        remaining = max(0, math.ceil(_blocked_until - time.monotonic()))
        return {**connection_details(), "blocked": bool(remaining), "reason": _blocked_reason if remaining else None,
                "http_status": _blocked_status if remaining else None,
                "retry_after_seconds": remaining,
                "retry_at": datetime.fromtimestamp(time.time() + remaining, timezone.utc).isoformat() if remaining else None}


def check_available():
    with _guard:
        remaining = _blocked_until - time.monotonic()
        if remaining > 0:
            raise PriceChartingBlocked(_blocked_reason, _blocked_status, time.time() + remaining)


def normalized(value):
    value = "".join(c for c in unicodedata.normalize("NFKD", str(value or "")) if not unicodedata.combining(c))
    return " ".join(re.sub(r"[^a-z0-9]+", " ", value.lower()).split())


def set_url(value):
    parsed = urlsplit(value or "")
    if parsed.scheme != "https" or parsed.netloc != "www.pricecharting.com" or not re.fullmatch(r"/console/pokemon-[a-z0-9&-]+/?", parsed.path) or parsed.query or parsed.fragment:
        raise ValueError("Use a PriceCharting Pokémon set URL, without search parameters")
    return BASE + parsed.path.rstrip("/")


def suggested_url(name):
    name = re.sub(r"^EX\s+", "", name or "", flags=re.I)
    slug = re.sub(r"[^a-z0-9&]+", "-", name.lower()).strip("-")
    return f"{BASE}/console/pokemon-{slug}"


def image_url(value):
    parsed = urlsplit(value or "")
    if parsed.scheme != "https" or parsed.netloc != "storage.googleapis.com" or not re.fullmatch(r"/images\.pricecharting\.com/[A-Za-z0-9]{8,128}/(?:\d+)\.jpg", parsed.path) or parsed.query or parsed.fragment:
        raise ValueError("No verified PriceCharting main image")
    return re.sub(r"/\d+\.jpg$", "/1600.jpg", value)


def parse_title(title):
    if not isinstance(title, str):
        return None
    match = re.fullmatch(r"(.*?)\s*(?:\[([^\]]+)\]\s*)?#([A-Za-z0-9]+)", title.strip())
    if not match:
        return None
    name, finish, number = match.groups()
    return {"name": normalized(name), "finish": {"reverse holo": "reverse", "reverse holofoil": "reverse", "reverse foil": "reverse",
            "holo": "holo", "holofoil": "holo", "non holo": "normal", "non holofoil": "normal", "non foil": "normal"}.get(normalized(finish), "base" if not finish else "special"),
            "number": str(int(number)) if number.isdigit() else number.upper()}


def clean_record(row, url):
    parsed = parse_title(row.get("title", ""))
    product = urlsplit(urljoin(BASE, row.get("url", "")))
    slug = urlsplit(set_url(url)).path.rsplit("/", 1)[-1]
    if not parsed or product.scheme != "https" or product.netloc != "www.pricecharting.com" or not re.fullmatch(rf"/game/{re.escape(slug)}/[a-z0-9&'-]+", unquote(product.path)) or product.query or product.fragment:
        return None
    try:
        photo = image_url(row.get("image_url"))
    except ValueError:
        return None
    return {**parsed, "title": row["title"], "url": BASE + quote(unquote(product.path), safe="/&-"), "image_url": photo,
            "product_id": str(row.get("product_id", ""))}


def parse_index(html, url):
    soup = BeautifulSoup(html, "html.parser")
    rows = []
    for item in soup.select(".item[data-product]"):
        link, photo = item.select_one(".title a"), item.select_one(".cover img")
        if link and photo:
            rows.append({"title": link.get_text(" ", strip=True), "url": link.get("href"),
                         "image_url": photo.get("src"), "product_id": item.get("data-product")})
    return [clean for row in rows if (clean := clean_record(row, url))]


def _request(client, url, *, source="pricecharting-artwork", **kwargs):
    global _next_request, _blocked_until, _blocked_reason, _blocked_status
    # Serialize the response as well as pacing. Another worker must not send a
    # reserved request after the preceding response has blocked this provider.
    with _request_guard:
        check_available()
        delay = _next_request - time.monotonic()
        if delay > 0:
            time.sleep(delay)
        _next_request = time.monotonic() + 1.0
        response = fetch_get(client, url, source=source, **kwargs)
        reason = response_failure_reason(response.status_code, response.headers)
        if reason:
            default_delay = 3600 if reason in {"cloudflare_challenge", "access_denied"} else 300 if reason == "rate_limited" else 60
            delay = max(default_delay, retry_after_seconds(response.headers) or 0)
            with _guard:
                _blocked_until = time.monotonic() + delay
                _blocked_reason, _blocked_status = reason, response.status_code
            raise PriceChartingBlocked(reason, response.status_code, time.time() + delay)
        response.raise_for_status()
        with _guard:
            _blocked_reason = _blocked_status = None
        return response


def fetch_index(client, url, progress=None):
    if progress:
        progress(message="Reading the PriceCharting set image index")
    html = _request(client, url, params={"view": "grid"}).text
    rows = parse_index(html, url)
    form = BeautifulSoup(html, "html.parser").select_one(".js-next-page")
    params = {item.get("name"): item.get("value", "") for item in form.select("input[name]")} if form else {}
    params = {key: value for key, value in params.items() if key in {"cursor", "sort", "when", "release-date"}}
    seen = set()
    # The site's grid initially contains only 150 products. Follow its public
    # read-only pagination, with a bound against repeated or malformed cursors.
    while params.get("cursor") and str(params["cursor"]).isdigit() and params["cursor"] not in seen and len(seen) < 20:
        seen.add(params["cursor"])
        if progress:
            progress(message=f"Reading more PriceCharting variants (offset {params['cursor']})")
        try:
            page = _request(client, url, params={**params, "format": "json", "view": "grid"}).json()
        except PriceChartingBlocked:
            raise  # A partial index must not classify unread variants as missing.
        except (httpx.HTTPError, ArtworkUnavailable, ValueError):
            break  # Exact matches already read remain usable; others need review.
        if not isinstance(page, dict) or not isinstance(page.get("products"), list):
            break
        for product in page["products"]:
            if not isinstance(product, dict):
                continue
            row = {"title": product.get("productName", ""), "url": f"/game/{product.get('consoleUri')}/{product.get('productUri')}",
                   "image_url": product.get("imageUri"), "product_id": product.get("id")}
            clean = clean_record(row, url)
            if clean:
                rows.append(clean)
        params["cursor"] = str(page.get("cursor") or "")
    return rows


def load_index(db, url, *, refresh=False, client=None, progress=None):
    url = set_url(url)
    key = "pricecharting_index:" + url.rsplit("/", 1)[-1]
    stored = db.get(Setting, key)
    try:
        cached = json.loads(stored.value) if stored else []
    except (ValueError, TypeError):
        cached = []
    seed_path = Path(__file__).resolve().parents[1] / "static" / "pricecharting-artwork-index.json"
    seeds = json.loads(seed_path.read_text(encoding="utf-8")) if seed_path.is_file() else {}
    available = (cached if isinstance(cached, list) else []) or seeds.get(url, {}).get("records", [])
    def validated(rows):
        return [clean for row in rows if isinstance(row, dict) and (clean := clean_record(row, url))]
    if available and not refresh:
        return validated(available)
    owned = client is None
    client = client or create_client()
    try:
        rows = fetch_index(client, url, progress=progress)
        if not rows:
            raise ArtworkUnavailable("No usable PriceCharting image index; review the set URL or upload a correction")
        if stored is None:
            stored = Setting(key=key)
            db.add(stored)
        stored.value = json.dumps(rows)
        db.commit()
        return rows
    except (httpx.HTTPError, ArtworkUnavailable):
        if available:
            return validated(available)
        raise
    finally:
        if owned:
            client.close()


def match_image(card, variant, finish, rows, standard_finishes):
    number = str(int(card.number)) if str(card.number or "").isdigit() else str(card.number or "").upper()
    family = [row for row in rows if row["name"] == normalized(card.name) and row["number"] == number]
    candidates = [row for row in family if row["finish"] == finish]
    if not candidates and finish in {"normal", "holo"} and len(standard_finishes) == 1:
        candidates = [row for row in family if row["finish"] == "base"]
    unique = {row["url"]: row for row in candidates}
    if len(unique) != 1:
        return None, "No unique match for this exact card number and finish"
    result = next(iter(unique.values()))
    if finish == "reverse" and any(row["image_url"] == result["image_url"] for row in family if row["finish"] in {"base", "holo", "normal"}):
        return None, "PriceCharting reuses the standard image for this reverse holo"
    return result, ""


def download_image(url, *, client=None):
    url = image_url(url)
    owned = client is None
    client = client or httpx.Client(timeout=25, follow_redirects=False)
    try:
        # The fixed public storage host and bucket are the only permitted image source.
        with client.stream("GET", url) as response:
            response.raise_for_status()
            if response.headers.get("content-type", "").split(";")[0] not in {"image/jpeg", "image/png"}:
                raise InvalidPhoto("Source did not return an image")
            body = bytearray()
            for part in response.iter_bytes():
                body.extend(part)
                if len(body) > MAX_UPLOAD_BYTES:
                    raise InvalidPhoto("Source image is too large")
        with Image.open(io.BytesIO(body)) as image:
            width, height = image.size
            if width < 350 or height < 500 or not 0.62 <= width / height <= 0.82:
                raise InvalidPhoto("Source image needs review: size or card shape is uncertain")
        return normalize_photo(bytes(body))
    finally:
        if owned:
            client.close()
