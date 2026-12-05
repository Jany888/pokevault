import hashlib
import json
import math


TYPE_LABELS = {
    "normal": "Normal",
    "holo": "Holo",
    "holofoil": "Holo",
    "reverse": "Reverse Holo",
    "reverse-holofoil": "Reverse Holo",
    "firstedition": "First Edition",
    "first-edition": "First Edition",
    "wpromo": "W Promo",
}
VALUE_LABELS = {
    "1st-edition": "First Edition",
    "burger-king": "Burger King",
    "burgerking": "Burger King",
    "poketour-99": "PokeTour 99",
    "w-promo": "W Promo",
}
PRICE_KEYS = {
    "price_market": "avg", "price_low": "low", "price_trend": "trend",
    "price_avg1": "avg1", "price_avg7": "avg7", "price_avg30": "avg30",
}


def _label(value):
    text = str(value).strip()
    return VALUE_LABELS.get(text.lower(), text.replace("-", " ").replace("_", " ").title())


def detailed_variant_name(definition):
    variant_type = definition.get("type", "normal")
    labels = [TYPE_LABELS.get(variant_type, _label(variant_type))]
    for field in ("subtype", "foil", "stamp"):
        value = definition.get(field)
        for item in value if isinstance(value, list) else [value]:
            if item:
                label = _label(item)
                if label not in labels:
                    labels.append(label)
    if definition.get("size") not in (None, "standard"):
        labels.append(_label(definition["size"]))
    return " - ".join(labels)[:255]


def parse_detailed_variants(raw):
    if not isinstance(raw, list):
        return None
    result = []
    seen = set()
    for entry in raw:
        if not isinstance(entry, dict) or not isinstance(entry.get("type"), str) or not entry["type"].strip():
            continue
        definition = {"type": entry["type"].strip().lower(), "size": str(entry.get("size") or "standard").strip().lower()}
        for field in ("subtype", "foil", "stamp"):
            value = entry.get(field)
            if isinstance(value, str) and value.strip():
                definition[field] = value.strip()
            elif isinstance(value, list):
                values = sorted({item.strip() for item in value if isinstance(item, str) and item.strip()})
                if values:
                    definition[field] = values
        source_id = entry.get("variantId")
        source_id = source_id.strip() if isinstance(source_id, str) and source_id.strip() else None
        identity = source_id or json.dumps(definition, sort_keys=True, separators=(",", ":"))
        collector = source_id and source_id.startswith("tcgc:")
        key = source_id if collector else "tcgdex:" + hashlib.sha256(identity.encode("utf-8")).hexdigest()
        if key in seen:
            continue
        seen.add(key)
        marketplace_ids = entry.get("thirdParty")
        if isinstance(marketplace_ids, dict):
            definition["thirdParty"] = {
                name: value for name, value in marketplace_ids.items()
                if name in {"cardmarket", "tcgplayer"} and isinstance(value, (int, str)) and not isinstance(value, bool)
            }
        result.append({
            "key": key,
            "name": str(entry.get("label") or detailed_variant_name(definition))[:255] if collector else detailed_variant_name(definition),
            "source_variant_id": source_id[:255] if source_id else None,
            "definition": definition,
            "pricing": entry.get("pricing") if isinstance(entry.get("pricing"), dict) else None,
        })
    return result


def without_variant_prices(raw):
    if not isinstance(raw, list):
        return raw
    return [{key: value for key, value in entry.items() if key != "pricing"} for entry in raw if isinstance(entry, dict)]


def detailed_variant_price(definition, pricing, price_field="price_trend"):
    if not isinstance(pricing, dict) or not isinstance(pricing.get("cardmarket"), dict):
        return None
    cardmarket = pricing["cardmarket"]
    if cardmarket.get("unit", "EUR") != "EUR":
        return None
    field = PRICE_KEYS.get(price_field, "trend")
    reverse = definition.get("type") in {"reverse", "reverse-holofoil"}
    keys = [field + "-holo", field, "avg-holo", "avg"] if reverse else [field, "avg"]
    for key in keys:
        value = cardmarket.get(key)
        if value is None or isinstance(value, bool):
            continue
        try:
            price = float(value)
        except (TypeError, ValueError, OverflowError):
            continue
        if math.isfinite(price) and price > 0:
            return price
    return None