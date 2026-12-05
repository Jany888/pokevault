"""SLSP's published buy/sell tables, cached in the existing settings table."""

import json
import logging
import math
from datetime import datetime, timedelta, timezone
from decimal import Decimal, InvalidOperation
from threading import Lock
from weakref import WeakKeyDictionary

import httpx
from sqlalchemy.dialects.sqlite import insert

from database import SessionLocal
from models import Setting
from services.exchange_rates import ExchangeRateError, ExchangeRateUnavailable, normalize_currency_pair

RATE_URL = "https://api.slsp.sk/api/v1/fxRatesList"
SOURCE_URL = "https://www.slsp.sk/sk/kurzovy-listok"
CURRENCIES = "EUR;USD;CZK;PLN;HUF;GBP;CHF;AUD;CAD;JPY;NOK;DKK;SEK;RON;CNY;HKD;TRY"
CACHE_KEY = "slsp_rates_v1"
REFRESH_INTERVAL = timedelta(hours=1)
RATE_TYPES = {"exchangeRate": "Devízy", "banknoteRate": "Valuty"}
_lock = Lock()
_retry_after = WeakKeyDictionary()
logger = logging.getLogger(__name__)


def positive_decimal(value):
    if isinstance(value, bool):
        raise ExchangeRateError("Invalid SLSP rate")
    try:
        result = Decimal(str(value))
    except (InvalidOperation, TypeError, ValueError):
        raise ExchangeRateError("Invalid SLSP rate") from None
    if not result.is_finite() or result <= 0 or not math.isfinite(float(result)) or float(result) == 0:
        raise ExchangeRateError("Invalid SLSP rate")
    return result


def parse_slsp_rates(payload):
    if not isinstance(payload, dict) or not isinstance(payload.get("fx"), list):
        raise ExchangeRateError("Invalid SLSP table")
    rates = {}
    for item in payload["fx"]:
        if not isinstance(item, dict):
            raise ExchangeRateError("Invalid SLSP currency row")
        code, _ = normalize_currency_pair(item.get("currency"), "EUR")
        for kind in RATE_TYPES:
            quote = item.get(kind)
            if quote is None:
                continue
            if not isinstance(quote, dict):
                raise ExchangeRateError("Invalid SLSP currency row")
            buy, sell = positive_decimal(quote.get("buy")), positive_decimal(quote.get("sell"))
            if buy < sell:
                raise ExchangeRateError("SLSP buy/sell rates are reversed")
            try:
                published = datetime.fromisoformat(quote["lastModified"])
            except (KeyError, TypeError, ValueError):
                raise ExchangeRateError("Invalid SLSP publication date") from None
            current = rates.setdefault(code, {}).get(kind)
            if current is None or published.isoformat() > current["published_at"]:
                rates[code][kind] = {"buy": str(buy), "sell": str(sell), "published_at": published.isoformat()}
    if "USD" not in rates:
        raise ExchangeRateError("SLSP table has no USD quote")
    return rates


def get_snapshot(*, session_factory=None, now=None):
    factory = session_factory or SessionLocal
    current = now or datetime.now(timezone.utc)
    if current.tzinfo is None:
        current = current.replace(tzinfo=timezone.utc)
    with _lock:
        cached = None
        with factory() as db:
            engine = db.get_bind()
            row = db.get(Setting, CACHE_KEY)
            if row:
                try:
                    cached = json.loads(row.value)
                    published = datetime.fromisoformat(cached["synced_at"])
                    if cached.get("provider") != "SLSP" or not isinstance(cached.get("rates"), dict):
                        cached = None
                    elif cached.get("tables_fetched") == 2 and timedelta(0) <= current - published < REFRESH_INTERVAL:
                        return {**cached, "stale": False}
                except (ValueError, KeyError, TypeError):
                    cached = None
        if current < _retry_after.get(engine, datetime.min.replace(tzinfo=timezone.utc)):
            if cached:
                return {**cached, "stale": True}
            raise ExchangeRateUnavailable("SLSP rates are temporarily unavailable; retry shortly")
        try:
            # "All" only returns currencies present in BOTH tables (omitting JPY).
            # Request the published tables individually, just as the bank's page does.
            rates = {}
            for table_type, kind in (("Exchange", "exchangeRate"), ("Banknote", "banknoteRate")):
                response = httpx.get(RATE_URL, params={"rateType": table_type, "currencies": CURRENCIES,
                                                      "date": current.date().isoformat()}, timeout=10)
                response.raise_for_status()
                for code, quotes in parse_slsp_rates(response.json()).items():
                    if kind in quotes:
                        rates.setdefault(code, {})[kind] = quotes[kind]
            snapshot = {"provider": "SLSP", "rates": rates, "tables_fetched": 2, "synced_at": current.isoformat()}
            with factory() as db:
                statement = insert(Setting).values(key=CACHE_KEY, value=json.dumps(snapshot))
                db.execute(statement.on_conflict_do_update(index_elements=[Setting.key], set_={"value": statement.excluded.value}))
                db.commit()
            _retry_after.pop(engine, None)
            return {**snapshot, "stale": False}
        except Exception as exc:
            _retry_after[engine] = current + timedelta(minutes=5)
            logger.warning("SLSP rates could not be refreshed (%s)", type(exc).__name__)
            if cached:
                return {**cached, "stale": True}
            raise ExchangeRateUnavailable("SLSP conversion unavailable until rates have been fetched") from None


def conversion_rates(source, target, *, snapshot=None, session_factory=None, now=None, rate_type="exchangeRate"):
    source, target = normalize_currency_pair(source, target)
    if rate_type not in RATE_TYPES:
        raise ExchangeRateError("Unsupported SLSP rate table")
    # SLSP does not publish yen banknote rates. Use the real non-cash table for
    # a yen conversion, including its USD side, and label that table explicitly.
    if "JPY" in (source, target):
        rate_type = "exchangeRate"
    common = {"provider": "SLSP", "source_url": SOURCE_URL, "rate_type": rate_type, "rate_label": RATE_TYPES[rate_type]}
    if source == target:
        return {**common, "rate": 1.0, "bank_buy_rate": 1.0, "bank_sell_rate": 1.0, "provider_date": None, "synced_at": None, "stale": False}
    table = snapshot or get_snapshot(session_factory=session_factory, now=now)
    euro = {"buy": "1", "sell": "1", "published_at": None}
    try:
        origin = euro if source == "EUR" else table["rates"][source][rate_type]
        destination = euro if target == "EUR" else table["rates"][target][rate_type]
        # Bank buys the source and sells the destination, or the reverse trade.
        buy = positive_decimal(destination["sell"]) / positive_decimal(origin["buy"])
        sell = positive_decimal(destination["buy"]) / positive_decimal(origin["sell"])
    except (KeyError, ExchangeRateError):
        raise ExchangeRateUnavailable(f"SLSP has no complete {source}/{target} {RATE_TYPES[rate_type]} quote") from None
    dates = [row["published_at"][:10] for row in (origin, destination) if row["published_at"]]
    return {**common, "rate": float((buy + sell) / 2), "bank_buy_rate": float(buy), "bank_sell_rate": float(sell),
            "provider_date": min(dates) if dates else None, "synced_at": table["synced_at"], "stale": table["stale"]}


def currency_metadata(*, session_factory=None, now=None, rate_type="exchangeRate"):
    table = get_snapshot(session_factory=session_factory, now=now)
    names = {"EUR": "Euro", "USD": "US Dollar", "JPY": "Japanese Yen", "CZK": "Czech Koruna", "PLN": "Polish Zloty", "HUF": "Hungarian Forint", "GBP": "Pound Sterling"}
    codes = {"EUR", *(code for code, quotes in table["rates"].items() if rate_type in quotes or code == "JPY" and "exchangeRate" in quotes)}
    return {"currencies": [{"code": code, "name": names.get(code, code), "symbol": code} for code in sorted(codes)],
            "provider": "SLSP", "synced_at": table["synced_at"], "stale": table["stale"]}
