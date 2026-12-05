"""Shared currency conversion through SLSP's published buy/sell tables."""

import re

from database import SessionLocal
from models import Setting

CURRENCY_CODE_RE = re.compile(r"^[A-Z]{3}$")


class ExchangeRateError(ValueError):
    pass


class ExchangeRateUnavailable(ExchangeRateError):
    pass


class CurrencyMetadataUnavailable(ExchangeRateError):
    pass


def normalize_currency_code(value):
    if value is not None and not isinstance(value, str):
        raise ExchangeRateError("invalid currency code")
    code = (value or "").strip().upper()
    if not CURRENCY_CODE_RE.fullmatch(code):
        raise ExchangeRateError("invalid currency code")
    return code


def normalize_currency_pair(from_currency, to_currency):
    return normalize_currency_code(from_currency), normalize_currency_code(to_currency)


def _rate_type(factory):
    with factory() as db:
        row = db.get(Setting, "fx_rate_type")
        return row.value if row and row.value in {"exchangeRate", "banknoteRate"} else "exchangeRate"


def get_exchange_rate(from_currency, to_currency, *, session_factory=None, now=None):
    from services.slsp_rates import conversion_rates
    factory = session_factory or SessionLocal
    source, target = normalize_currency_pair(from_currency, to_currency)
    kind = _rate_type(factory) if session_factory is not None or source != target else "exchangeRate"
    return conversion_rates(source, target, session_factory=factory, now=now, rate_type=kind)


def get_currency_metadata(*, session_factory=None, now=None):
    from services.slsp_rates import currency_metadata
    factory = session_factory or SessionLocal
    try:
        return currency_metadata(session_factory=factory, now=now, rate_type=_rate_type(factory))
    except ExchangeRateUnavailable as exc:
        raise CurrencyMetadataUnavailable(str(exc)) from None
