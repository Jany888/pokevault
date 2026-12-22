"""PriceCharting USD guides, exact product matching, and cached public scraping."""

import datetime as dt
import hashlib
import json
import logging
import re
from functools import lru_cache
from decimal import Decimal, InvalidOperation
from pathlib import Path
from urllib.parse import quote, unquote, urljoin, urlsplit
from types import SimpleNamespace

import httpx
from bs4 import BeautifulSoup
from sqlalchemy.orm import selectinload

from models import Binder, BinderCard, Card, Setting
from services import pricecharting_artwork as website
from services.checklists import confirmed_variant_definitions, freeze_official_variants
from services.variant_artwork import finish

PRODUCT_PREFIX = "pc_price_product:"
MATCH_PREFIX = "pc_price_match:"
SET_PREFIX = "pc_price_set:"
LABELS = ["Ungraded", *[f"Grade {n}" for n in range(1, 10)], "Grade 9.5", "PSA 10", "CGC 10", "CGC 10 Pristine", "ACE 10", "BGS 10", "BGS 10 Black", "SGC 10", "TAG 10"]
COMPANIES = ["PSA", "CGC", "ACE", "BGS", "SGC", "TAG"]
MAX_AGE = dt.timedelta(minutes=30)
logger = logging.getLogger(__name__)


def cache_age(db):
    from services.fetch_schedules import minutes
    return dt.timedelta(minutes=minutes(db, "graded_prices"))


def refresh_due(refresh, record):
    # A resumable job refreshes each upstream page once, even across slices.
    return checked_time(record.get("checked_at")) < checked_time(refresh) if isinstance(refresh, str) else bool(refresh)


def recently_attempted(db, key, refresh):
    attempted = read(db, key, {})
    if not attempted or refresh is True:
        return False
    if isinstance(refresh, str):
        return not refresh_due(refresh, attempted)
    return not stale(attempted, db)


def now():
    return dt.datetime.now(dt.timezone.utc).isoformat()


def checked_time(value):
    try:
        parsed = dt.datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        return parsed if parsed.tzinfo else parsed.replace(tzinfo=dt.timezone.utc)
    except (ValueError, TypeError):
        return dt.datetime.min.replace(tzinfo=dt.timezone.utc)


def read(db, key, default=None):
    row = db.get(Setting, key)
    try:
        value = json.loads(row.value) if row else default
        return value if isinstance(value, type(default)) or default is None else default
    except (ValueError, TypeError):
        return default


def write(db, key, value):
    row = db.get(Setting, key)
    if row is None:
        row = Setting(key=key)
        db.add(row)
    row.value = json.dumps(value)


def enabled(db):
    """RAW pricing uses TCGCollector; PriceCharting remains a graded service."""
    return False


def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()


def match_key(card_id, variant):
    return MATCH_PREFIX + digest(card_id + "\0" + variant.casefold())


def product_url(value):
    parsed = urlsplit(value or "")
    if parsed.scheme != "https" or parsed.netloc != "www.pricecharting.com" or parsed.query or not re.fullmatch(r"/game/pokemon-[a-z0-9&'-]+/[a-z0-9&'-]+", unquote(parsed.path)):
        raise ValueError("Use the exact PriceCharting Pokemon card URL, without search parameters")
    # Section links such as #completed-auctions identify the same product.
    return website.BASE + quote(unquote(parsed.path), safe="/&-")


def product_language(url):
    slug = urlsplit(url).path.split("/")[2]
    for prefix, language in (("pokemon-japanese-", "ja"), ("pokemon-korean-", "ko"), ("pokemon-chinese-", "zh-cn"), ("pokemon-indonesian-", "id")):
        if slug.startswith(prefix):
            return language
    return "en"


def amount(value):
    if not isinstance(value, str) or not re.fullmatch(r"\$[\d,]+(?:\.\d{2})?", value.strip()):
        return None
    try:
        result = Decimal(value.strip()[1:].replace(",", ""))
        return float(result) if result.is_finite() and result > 0 else None
    except InvalidOperation:
        return None


@lru_cache(maxsize=1)
def _seeds():
    path = Path(__file__).resolve().parents[1] / "static" / "pricecharting-prices.json"
    return json.loads(path.read_text(encoding="utf-8")) if path.is_file() else {"sets": {}, "products": {}}


def stale(record, db=None):
    try:
        return dt.datetime.now(dt.timezone.utc) - checked_time(record["checked_at"]) > (cache_age(db) if db is not None else MAX_AGE)
    except (ValueError, KeyError, TypeError):
        return True


def parse_product(html, url):
    soup = BeautifulSoup(html, "html.parser")
    canonical = soup.select_one('link[rel="canonical"]')
    if canonical and canonical.get("href"):
        canonical_href = urljoin(website.BASE, canonical.get("href").strip()).rstrip("/")
        if product_url(canonical_href).lower() != product_url(url).lower():
            raise ValueError("PriceCharting returned a different card")
    prices = {}
    for row in soup.select("#full-prices tr"):
        cells = row.select("td")
        if len(cells) == 2 and (label := " ".join(cells[0].get_text(" ", strip=True).split())) in LABELS:
            prices[label] = amount(cells[1].get_text(" ", strip=True))
    if not prices:
        raise ValueError("No public PriceCharting price guide was returned")
    title = soup.select_one("#full-prices h2")
    title = re.sub(r"^Full Price Guide:\s*|\s*\(Pokemon[^)]*\)\s*$", "", title.get_text(" ", strip=True)) if title else ""
    if website.parse_title(title) is None:
        raise ValueError("The PriceCharting card identity could not be verified")
    checked = now()
    from services.pricecharting_history import parse_history
    return {"url": product_url(url), "title": title, "prices": prices, "full": True, "checked_at": checked, "full_checked_at": checked, "currency": "USD", "history": parse_history(soup)}


def product_attempt(db, url):
    return read(db, "pc_price_product_attempt:" + digest(product_url(url)), {}) if url else {}


def fetch_error(error):
    if isinstance(error, httpx.HTTPStatusError):
        return f"PriceCharting returned HTTP {error.response.status_code} when fetching the price guide"
    if isinstance(error, httpx.RequestError):
        return "Could not connect to PriceCharting to fetch the price guide"
    message = str(error)
    if "cooling down" in message:
        return "PriceCharting is cooling down after refusing requests; retry the price guide later"
    return message.split("; unmatched cards")[0]


def get_product(db, url, *, refresh=False, client=None):
    url = product_url(url)
    key = PRODUCT_PREFIX + digest(url)
    cached = read(db, key, {})
    seeded = _seeds()["products"].get(url)
    if not cached.get("full") and seeded:
        seed_prices = {label: amount(value) for label, value in seeded["prices"].items() if label in LABELS}
        seed_is_newer = checked_time(seeded["checked_at"]) >= checked_time(cached.get("checked_at"))
        combined = {**cached.get("prices", {}), **seed_prices} if seed_is_newer else {**seed_prices, **cached.get("prices", {})}
        cached = {**seeded, **cached, "url": url, "currency": "USD", "full": True, "full_checked_at": seeded["checked_at"],
                  "checked_at": seeded["checked_at"] if seed_is_newer else cached.get("checked_at"), "prices": combined}
        write(db, key, cached)
        db.commit()
    full_time = {"checked_at": cached.get("full_checked_at", cached.get("checked_at"))}
    if cached.get("full") and "history" in cached and not stale(full_time, db) and not refresh_due(refresh, full_time):
        return cached
    attempt_key = "pc_price_product_attempt:" + digest(url)
    if recently_attempted(db, attempt_key, refresh):
        if cached.get("prices"):
            return cached
        raise website.ArtworkUnavailable("PriceCharting guide deferred until the next price interval")
    attempted_at = now()
    write(db, attempt_key, {"checked_at": attempted_at})
    db.commit()
    owned = client is None
    client = client or website.create_client()
    try:
        result = parse_product(website._request(client, url, params={"currency": "USD"}, source="pricecharting-prices").text, url)
        from services.pricecharting_history import observe
        result["observations"] = cached.get("observations", {})
        observe(result)
        write(db, key, result)
        db.commit()
        return result
    except (httpx.HTTPError, website.ArtworkUnavailable, ValueError) as error:
        message = fetch_error(error)
        write(db, attempt_key, {"checked_at": attempted_at, "error": message})
        db.commit()
        logger.warning("PriceCharting guide fetch failed for %s: %s", url, message)
        if cached.get("prices"):
            return cached
        raise
    finally:
        if owned:
            client.close()


def set_configuration(db, set_row):
    saved = read(db, SET_PREFIX + set_row.id, {})
    image_config = read(db, "variant_artwork_config:" + set_row.id, {})
    url = saved.get("url") or image_config.get("set_url") or website.suggested_url(set_row.name)
    if set_row.lang == "ja" and not saved.get("url") and not image_config.get("set_url"):
        url = url.replace("/pokemon-", "/pokemon-japanese-", 1)
    if (set_row.lang == "ja") != ("/pokemon-japanese-" in url):
        raise ValueError("PriceCharting set language does not match this collection")
    return website.set_url(url)


def _index_row(row, url, checked_at=None):
    try:
        link = product_url(urljoin(website.BASE, row.get("url", "")))
    except ValueError:
        return None
    parsed = website.parse_title(row.get("title", ""))
    if parsed is None or not parsed["name"] or urlsplit(link).path.split("/")[2] != urlsplit(url).path.split("/")[2]:
        return None
    return {**parsed, "title": row["title"], "url": link, "checked_at": checked_at or now(), "prices": {"Ungraded": amount(row.get("raw"))}}


def get_index(db, url, *, refresh=False, client=None, progress=None):
    url = website.set_url(url)
    key = "pc_price_index:" + digest(url)
    cached = read(db, key, {}) or _seeds()["sets"].get(url, {})
    if cached.get("records") and cached.get("complete", True) and not stale(cached, db) and not refresh_due(refresh, cached):
        return [clean for row in cached["records"] if (clean := _index_row(row, url, cached.get("checked_at")))]
    attempt_key = "pc_price_index_attempt:" + digest(url)
    if cached.get("complete", True) and recently_attempted(db, attempt_key, refresh):
        if cached.get("records"):
            return [clean for row in cached["records"] if (clean := _index_row(row, url, cached.get("checked_at")))]
        raise website.ArtworkUnavailable("PriceCharting request deferred until the next price interval")
    write(db, attempt_key, {"checked_at": now()})
    db.commit()
    owned = client is None
    client = client or website.create_client()
    try:
        soup = BeautifulSoup(website._request(client, url, params={"view": "grid", "currency": "USD"}, source="pricecharting-prices").text, "html.parser")
        rows = []
        for item in soup.select(".item[data-product]"):
            title, price = item.select_one(".title a"), item.select_one(".used-price .js-price")
            if title:
                rows.append({"title": title.get_text(" ", strip=True), "url": title.get("href"), "raw": price.get_text(strip=True) if price else None})
        form = soup.select_one(".js-next-page")
        params = {el.get("name"): el.get("value", "") for el in form.select("input[name]")} if form else {}
        params = {key: value for key, value in params.items() if key in {"cursor", "sort", "when", "release-date"}}
        seen, complete = set(), True
        while params.get("cursor") and str(params["cursor"]).isdigit() and params["cursor"] not in seen and len(seen) < 20:
            if progress:
                progress(message=f"PriceCharting: reading more prices (offset {params['cursor']})")
            seen.add(params["cursor"])
            try:
                page = website._request(client, url, params={**params, "format": "json", "view": "grid", "currency": "USD"}, source="pricecharting-prices").json()
            except (httpx.HTTPError, website.ArtworkUnavailable, ValueError):
                complete = False
                break
            if not isinstance(page, dict) or not isinstance(page.get("products"), list):
                complete = False
                break
            for item in page.get("products", []):
                if not isinstance(item, dict):
                    continue
                rows.append({"title": item.get("productName", ""), "url": f"/game/{item.get('consoleUri')}/{item.get('productUri')}", "raw": item.get("price1")})
            params["cursor"] = str(page.get("cursor") or "")
        if params.get("cursor"):
            complete = False
        clean = [_index_row(row, url) for row in rows if _index_row(row, url)]
        if not clean:
            raise ValueError("No usable PriceCharting set prices were returned")
        write(db, key, {"records": rows, "checked_at": now(), "complete": complete})
        db.commit()
        return clean
    except (httpx.HTTPError, website.ArtworkUnavailable, ValueError):
        if cached.get("records"):
            return [clean for row in cached["records"] if (clean := _index_row(row, url, cached.get("checked_at")))]
        raise
    finally:
        if owned:
            client.close()


def match_product(card, variant, set_name, definitions, rows):
    if not website.normalized(card.name):
        return None
    number = str(int(card.number)) if str(card.number or "").isdigit() else str(card.number or "").upper()
    family = [row for row in rows if row["name"] == website.normalized(card.name) and row["number"] == number]
    kind = finish(variant, set_name)
    standards = {finish(item, set_name) for item in definitions} & {"normal", "holo"}
    matches = [row for row in family if row["finish"] == kind] if kind in {"normal", "holo", "reverse"} else []
    if not matches and kind in standards and len(standards) == 1:
        matches = [row for row in family if row["finish"] == "base"]
    if not matches:
        label = website.normalized(variant.name)
        matches = [row for row in family if (qualifier := re.search(r"\[([^\]]+)\]", row["title"])) and website.normalized(qualifier[1]) == label]
    unique = {row["url"]: row for row in matches}
    return next(iter(unique.values())) if len(unique) == 1 else None


def cached_variant(db, card, name):
    mapping = read(db, match_key(card.id, name), {})
    url = mapping.get("url") if mapping.get("status") == "matched" or mapping.get("validated") else None
    return (read(db, PRODUCT_PREFIX + digest(url), {}), mapping) if url else ({}, mapping)


def resolve_name(card, name, *, definitions=None):
    aliases = {"normal": "normal", "non holo": "normal", "normal holo": "holo", "holo": "holo", "holofoil": "holo", "reverse holo": "reverse", "reverse holofoil": "reverse"}
    expected = aliases.get(website.normalized(name))
    if not expected:
        return name
    definitions = confirmed_variant_definitions(card) if definitions is None else definitions
    set_name = card.set_ref.name if card.set_ref else ""
    typed = getattr(card, '_price_finish_names', None)
    if typed is None:
        typed = [(item["name"], finish(SimpleNamespace(name=item["name"], is_custom=False), set_name)) for item in definitions]
        if hasattr(card, '_price_definitions'):
            card._price_finish_names = typed
    matches = [label for label, kind in typed if kind == expected]
    if not matches and expected == "normal":
        matches = [label for label, kind in typed if kind == "holo"]
    return matches[0] if len(matches) == 1 else name


def has_price(db, card):
    return any((cached_variant(db, card, item["name"])[0].get("prices", {}).get("Ungraded") or 0) > 0
               for item in confirmed_variant_definitions(card))


def save_match(db, card, variant, row):
    write(db, match_key(card.id, variant.name), {"card_id": card.id, "variant": variant.name, "variant_id": variant.id,
          "status": "matched", "validated": True, "url": row["url"], "title": row["title"], "language": card.lang, "checked_at": now()})


def update_prices(db, card_ids, *, progress=None, refresh=False, details=False, cached_only_ids=(), raw_only=False):
    updated = []
    with website.create_client() as client:
        for start in range(0, len(card_ids), 400):
            selected = card_ids[start:start + 400]
            def batch_progress(**values):
                progress(**{**values, "current": start + values.get("current", 0), "total": len(card_ids)})
            updated.extend(_update_price_batch(db, selected, client=client, progress=batch_progress if progress else None, refresh=refresh, details=details, cached_only_ids=cached_only_ids, raw_only=raw_only))
            if progress:
                progress(current=min(start + len(selected), len(card_ids)), total=len(card_ids), message="PriceCharting grade guides checked" if details else "PriceCharting RAW prices checked")
    return updated


def _update_price_batch(db, card_ids, *, client, progress=None, refresh=False, details=False, cached_only_ids=(), raw_only=False):
    cached_only_ids = set(cached_only_ids)
    cards = db.query(Card).options(selectinload(Card.checklist_variants)).filter(Card.id.in_(card_ids)).order_by(Card.id).all()
    grouped = {}
    skipped_cards = False
    for card in cards:
        if not card.is_custom and (not card.data_source_lang or card.data_source_lang == card.lang):
            grouped.setdefault(card.set_id + "_" + card.lang if card.set_id else "", []).append(card)
        else:
            card.last_price_sync_attempt_at = dt.datetime.utcnow()
            write(db, "pc_price_attempt:" + card.id, {"at": now()})
            skipped_cards = True
    if skipped_cards:
        # Release SQLite's write lock before progress() writes sync job state on another connection.
        db.commit()
    graded = set() if raw_only else {card_id for (card_id,) in db.query(BinderCard.card_id).join(Binder).filter(Binder.binder_type == "graded", BinderCard.card_id.in_(card_ids))}
    updated = []
    for group in grouped.values():
        set_row = group[0].set_ref
        work = []
        for card in group:
            if not card.official_variants_locked:
                db.query(Card).filter(Card.id == card.id).with_for_update().first()
                db.expire(card, ["checklist_variants", "official_variants_locked"])
                freeze_official_variants(card)
                db.flush()
                db.commit()
            for variant in card.checklist_variants:
                if variant.is_custom:
                    continue
                old = read(db, match_key(card.id, variant.name), {})
                if raw_only and old.get('manual') and not old.get('validated'):
                    continue  # A pending explicit link still needs its full-guide verification.
                known = bool(old.get('url') and (old.get('validated') or old.get('status') == 'matched'))
                if card.id in cached_only_ids and not known:
                    continue
                direct = not raw_only and bool(old.get("url") and (old.get("manual") or details and (old.get("validated") or card.id in cached_only_ids)))
                work.append((card, variant, old, direct))
        # Fetch explicit/verified product links first. An unrelated set-index
        # refusal must not prevent a newly supplied exact link from being tried.
        work.sort(key=lambda item: not item[3])
        rows, reason, successful = None, "", set()
        for card, variant, old, direct in work:
            if not direct and rows is None:
                rows = []
                if set_row and set_row.lang in {"en", "ja"}:
                    try:
                        if progress:
                            progress(message=f"PriceCharting set index: {set_row.name}")
                        rows = get_index(db, set_configuration(db, set_row), refresh=refresh, progress=progress, client=client)
                        website.check_available()
                    except website.PriceChartingBlocked:
                        raise
                    except (httpx.HTTPError, website.ArtworkUnavailable, ValueError) as error:
                        reason = fetch_error(error)
                else:
                    reason = "No verified PriceCharting set mapping for this language"
            if progress:
                progress(phase="prices", current=len(updated), total=len(cards), message=f"PriceCharting {'graded guide' if details else 'RAW prices'}: {card.name} #{card.number} · {variant.name}")
            row = old if direct else match_product(card, variant, set_row.name if set_row else "", card.checklist_variants, rows)
            if not row:
                if raw_only and old.get('url') and (old.get('validated') or old.get('status') == 'matched'):
                    continue  # Unavailable/uncertain listings cannot revoke a saved verified quote.
                db.flush()
                db.expire_all()
                current = read(db, match_key(card.id, variant.name), {})
                if current.get("manual") and current.get("url"):
                    continue  # Preserve a link supplied while the index was loading.
                write(db, match_key(card.id, variant.name), {**old, "card_id": card.id, "variant": variant.name, "variant_id": variant.id,
                      "status": "review", "reason": reason or "No unique PriceCharting product for this set, number and variant", "checked_at": now()})
                db.commit()
                continue
            if raw_only and old.get('manual') and old.get('url') != row['url']:
                continue
            options = {'raw_only': True} if raw_only else {}
            if _update_price_variant(db, card, variant, row, old, client=client, refresh=refresh, details=details or card.id in graded, **options):
                successful.add(card.id)
            # Commit each variant before the next progress() callback opens a second SQLite connection.
            db.commit()
        for card in group:
            card.last_price_sync_attempt_at = dt.datetime.utcnow()
            write(db, "pc_price_attempt:" + card.id, {"at": now()})
            if card.id in successful:
                card.last_price_sync_success_at = card.last_price_sync_attempt_at
                updated.append(card.id)
        db.commit()
    if updated:
        db.info.pop("pc_eur_valuation", None)
        db.info.pop("catalogue_pricing", None)
        if enabled(db):
            from services.sync_service import record_price_history_batch
            record_price_history_batch(db, db.query(Card).filter(Card.id.in_(updated)).all())
        db.commit()
    db.commit()
    return updated


def _update_price_variant(db, card, variant, row, old, *, client, refresh, details, raw_only=False):
    cache_key = PRODUCT_PREFIX + digest(row["url"])
    saved = read(db, cache_key, {})
    if row.get("prices"):
        incoming = {label: value for label, value in row["prices"].items() if value is not None}
        if checked_time(row.get("checked_at")) < checked_time(saved.get("checked_at")):
            incoming = {}
        saved = {**saved, "url": row["url"], "title": row["title"], "currency": "USD", "prices": {**saved.get("prices", {}), **incoming},
                 "checked_at": row.get("checked_at", now()) if incoming else saved.get("checked_at", row.get("checked_at", now()))}
        from services.pricecharting_history import observe
        observe(saved, labels=incoming)
        write(db, cache_key, saved)
        db.flush()
    failure = None
    if not raw_only and (details or old.get("manual")):
        # Release SQLite's write lock while waiting for the upstream page.
        db.commit()
        try:
            saved = get_product(db, row["url"], refresh=refresh, client=client)
        except website.PriceChartingBlocked:
            raise
        except (httpx.HTTPError, website.ArtworkUnavailable, ValueError) as error:
            failure = fetch_error(error)
    if old.get("manual") and not saved.get("full"):
        # A pending manual link needs a verified full guide, even if an old set
        # index cached a RAW price for that URL.
        db.flush()
        db.expire_all()
        current = read(db, match_key(card.id, variant.name), {})
        if current.get("url") == row["url"]:
            write(db, match_key(card.id, variant.name), {**current, "status": "review", "validated": False,
                  "reason": failure or product_attempt(db, row["url"]).get("error") or "No verified full price guide is available for the linked product", "checked_at": now()})
        return False
    if saved.get("full"):
        identity = website.parse_title(saved.get("title", ""))
        number = str(int(card.number)) if str(card.number or "").isdigit() else str(card.number or "").upper()
        reason = None
        if not identity or identity["name"] != website.normalized(card.name) or identity["number"] != number or product_language(row["url"]) != card.lang:
            reason = "The linked product does not match this card's name, number, or language"
        else:
            expected = finish(variant, card.set_ref.name if card.set_ref else "")
            if expected == "reverse" and identity["finish"] != "reverse" or expected in {"normal", "holo"} and identity["finish"] == "reverse":
                reason = "The linked product finish does not match this variant"
        if reason:
            db.flush()
            db.expire_all()
            current = read(db, match_key(card.id, variant.name), {})
            if not current.get("manual") or current.get("url") == row["url"]:
                write(db, match_key(card.id, variant.name), {**old, "card_id": card.id, "variant": variant.name, "variant_id": variant.id,
                      "status": "review", "validated": False, "reason": reason})
            return False
    if saved.get("prices") or not old.get("manual"):
        db.flush()
        db.expire_all()
        current = read(db, match_key(card.id, variant.name), {})
        if current.get("manual") and current.get("url") != row["url"]:
            return False
        row = {**row, "title": saved.get("title", row["title"])}
        save_match(db, card, variant, row)
        if old.get("manual"):
            write(db, match_key(card.id, variant.name), {**read(db, match_key(card.id, variant.name), {}), "manual": True})
        return any(value is not None for value in saved.get("prices", {}).values())
    return False


def refresh_details_slice(db, job, progress):
    ids = job.get("card_ids", [])
    index = job.get("current", 0)
    detailed = job.get("details", True)
    if not enabled(db):
        if not detailed:
            return {'more': False, 'current': len(ids), 'total': len(ids), 'updated': 0, 'message': 'RAW prices are handled by TCGCollector'}
        if not job.get('graded_only'):
            from services.catalogue_price_sync import graded_price_ids
            allowed = graded_price_ids(db)
            ids = [card_id for card_id in ids if card_id in allowed]
            index = min(index, len(ids))
    selected = ids[index:index + (2 if detailed else 24)]
    if selected:
        website.check_available()
    # Keep parent progress in cards, even when a set's individual variants emit
    # progress messages while this bounded slice is running.
    def inner_progress(**values):
        progress(message=values.get("message", "Reading PriceCharting prices"))
    # A scheduled run refreshes the previous day's cache even when queue/fetch
    # latency puts its checked_at slightly later than the timer's daily tick.
    # The job timestamp still deduplicates shared pages across slices/retries.
    refresh = job.get('created_at', True) if job.get('replace') or job.get('schedule_run') else False
    options = {'cached_only_ids': job['cached_only_ids']} if job.get('cached_only_ids') else {}
    updated = update_prices(db, selected, progress=inner_progress, details=detailed, refresh=refresh, **options)
    if selected:
        website.check_available()
    index += len(selected)
    progress(current=index, total=len(ids), message=f"PriceCharting guides: {index}/{len(ids)} cards checked")
    return {"more": index < len(ids), "current": index, "total": len(ids), "updated": len(updated)}
