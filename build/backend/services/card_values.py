VALID_PRICE_FIELDS = {"price_market", "price_trend", "price_avg1", "price_avg7", "price_avg30", "price_low"}
PRICE_PRIMARY_TO_FIELD = {
    "market": "price_market",
    "avg": "price_market",
    "trend": "price_trend",
    "avg1": "price_avg1",
    "avg7": "price_avg7",
    "avg30": "price_avg30",
    "low": "price_low",
}
REVERSE_HOLO_VARIANTS = {"Reverse Holo"}
HOLO_FIELD_MAP = {
    "price_market": "price_market_holo",
    "price_trend": "price_trend_holo",
    "price_avg1": "price_avg1_holo",
    "price_avg7": "price_avg7_holo",
    "price_avg30": "price_avg30_holo",
    "price_low": "price_low_holo",
}


def normalize_price_field(price_field: str | None) -> str:
    if not price_field:
        return "price_trend"
    value = str(price_field)
    field = PRICE_PRIMARY_TO_FIELD.get(value, value)
    return field if field in VALID_PRICE_FIELDS else "price_trend"


def _positive_price(value) -> float | None:
    """Return a usable Cardmarket price, treating missing/zero values as unavailable."""
    if value is None:
        return None
    try:
        price = float(value)
    except (TypeError, ValueError):
        return None
    return price if price > 0 else None


def effective_market_price(card, variant=None, price_field: str | None = "price_trend") -> float:
    """Return the selected Cardmarket EUR price for a card.

    TCGdex/Cardmarket may report unavailable reverse-holo prices as 0 instead of null.
    The ``*-holo`` price fields represent Cardmarket's alternate/reverse listing,
    not every card whose printed finish is Holo. Treat zero values as missing so
    Reverse Holo can fall back to the selected base price instead of being valued
    at €0.
    """
    if not card:
        return 0
    if hasattr(card, "_sa_instance_state"):
        from sqlalchemy.orm import object_session
        from services.pricecharting_prices import enabled
        db = object_session(card)
        from models import Setting
        provider = db.get(Setting, 'pricing_provider') if db is not None else None
        if db is not None and (enabled(db) or provider is None or provider.value != 'legacy'):
            from services.catalogue_prices import PricingContext
            pricing = db.info.get("pc_eur_valuation")
            if pricing is None:
                pricing = db.info["pc_eur_valuation"] = PricingContext(db, currency="EUR")
            if getattr(card, 'is_custom', False):
                quote = pricing.card(card)
            elif variant:
                quote = pricing.pc_quote(card, variant) if pricing.pricecharting else pricing.collector_quote(card, variant)
                if quote is None:
                    from services.checklists import confirmed_variant_definitions
                    aliases = {"Holo": "holo", "Normal": "normal", "Reverse Holo": "reverse"}
                    matches = [definition for definition in confirmed_variant_definitions(card) if (definition.get("definition") or {}).get("type") == aliases.get(variant)]
                    quote = (pricing.pc_quote(card, matches[0]["name"]) if pricing.pricecharting else pricing.collector_quote(card, matches[0]["name"])) if len(matches) == 1 else None
            else:
                quote = pricing.card(card)
            return float(quote["amount"] or 0) if quote else 0
    field = normalize_price_field(price_field)
    if variant in REVERSE_HOLO_VARIANTS:
        holo_field = HOLO_FIELD_MAP.get(field)
        for candidate in (
            getattr(card, holo_field, None) if holo_field else None,
            getattr(card, field, None),
            getattr(card, "price_market_holo", None),
            getattr(card, "price_market", None),
        ):
            price = _positive_price(candidate)
            if price is not None:
                return price
        return 0

    for candidate in (getattr(card, field, None), getattr(card, "price_market", None)):
        price = _positive_price(candidate)
        if price is not None:
            return price
    return 0
