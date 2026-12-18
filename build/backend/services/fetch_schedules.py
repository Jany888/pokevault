"""Editable source schedules in the existing Settings table."""
import datetime as dt
import json
import math

from models import Setting

KEY = "fetch_schedules_v1"
DEFINITIONS = {
    "catalogue": ("Catalogue sync", "Check collections and fill missing card lists. Prices have their own schedule.", 7200, True, "full_sync_job"),
    "discovery": ("New and upcoming sets", "Check new releases and populate sets that have become available.", 1440, True, "catalogue_discovery_job"),
    "prices": ("Regular card prices", "Update TCGCollector prices and portfolio history.", 30, True, "price_sync_job"),
    "pricecharting_raw": ("PriceCharting RAW prices", "Match and refresh English/Japanese RAW prices from bulk set listings. Includes cards without an existing match; uncertain variants keep their fallback.", 1440, True, "pricecharting_raw_sync_job"),
    "graded_prices": ("PriceCharting graded guides", "Update full PriceCharting guides for graded cards, graded cart items, and existing matched RAW guides.", 30, True, "graded_price_sync_job"),
    "metadata": ("Missing card details", "Fill missing descriptions, Pokédex data, image links and variants. Complete records are skipped.", 2, True, "metadata_sync_job"),
    "images": ("Card images on disk", "Check thumbnails, full-size scans and set artwork. Existing files and corrections are kept.", 1440, True, "catalogue_image_sync_job"),
    "variant_images": ("Reverse-holo images", "Look for missing verified reverse-holo images. Uploads and confirmed images are kept.", 10080, False, "variant_image_sync_job"),
    "shop_offers": ("External shop offers", "Refresh active (non-hidden) Cardmarket shop offers and match singles to your catalogue.", 1440, True, "shop_offers_sync_job"),
}


def _number(db, key, fallback, multiplier=1):
    row = db.get(Setting, key)
    try:
        value = float(row.value) * multiplier if row else fallback
        return int(value) if math.isfinite(value) and 1 <= value <= 43200 else fallback
    except (ValueError, TypeError, OverflowError):
        return fallback


def configuration(db):
    row = db.get(Setting, KEY)
    try:
        saved = json.loads(row.value) if row else {}
        if not isinstance(saved, dict):
            saved = {}
    except (ValueError, TypeError):
        saved = {}
    policy_row = db.get(Setting, "sync_policy")
    try:
        policy = json.loads(policy_row.value) if policy_row else {}
    except (ValueError, TypeError):
        policy = {}
    if not isinstance(policy, dict):
        policy = {}
    price_minutes = _number(db, "price_sync_interval_minutes", 30)
    defaults = {"catalogue": _number(db, "full_sync_interval_days", 7200, 1440),
                "prices": price_minutes, "graded_prices": price_minutes}
    result = {}
    for key, (label, description, minutes, enabled, timer) in DEFINITIONS.items():
        record = saved.get(key, {})
        if not isinstance(record, dict):
            record = {}
        value = record.get("interval_minutes", defaults.get(key, minutes))
        if type(value) is not int or not 1 <= value <= 43200:
            value = defaults.get(key, minutes)
        active = record.get("enabled", enabled)
        active = active if type(active) is bool else enabled
        if key == "metadata":
            active = active and policy.get("automatic_metadata", True)
        if key == "discovery":
            active = active and policy.get("discover_sets", True)
        unit, amount = _display(value, record.get("unit"), record.get("amount"))
        result[key] = {"id": key, "label": label, "description": description,
                       "interval_minutes": value, "enabled": active, "timer_id": timer, "unit": unit, "amount": amount}
    return result


def _display(minutes, unit=None, amount=None):
    if unit in {"hours", "days", "minutes"} and type(amount) is int and amount * {"hours": 60, "days": 1440, "minutes": 1}[unit] == minutes:
        return unit, amount
    if minutes % 60 == 0 and minutes <= 1440:
        return "hours", minutes // 60
    if minutes % 1440 == 0:
        return "days", minutes // 1440
    return "minutes", minutes


def minutes(db, key):
    row = db.get(Setting, KEY)
    try:
        value = json.loads(row.value).get(key, {}).get("interval_minutes") if row else None
        if type(value) is int and 1 <= value <= 43200:
            return value
    except (ValueError, TypeError, AttributeError):
        pass
    if key in {"prices", "graded_prices"}:
        return _number(db, "price_sync_interval_minutes", 30)
    if key == "catalogue":
        return _number(db, "full_sync_interval_days", 7200, 1440)
    return DEFINITIONS[key][2]


def _set(db, key, value):
    row = db.get(Setting, key)
    if row is None:
        db.add(Setting(key=key, value=value))
    else:
        row.value = value


def save(db, key, interval_minutes, enabled, *, commit=True, unit=None, amount=None):
    if key not in DEFINITIONS:
        raise ValueError("Unknown fetch schedule")
    if type(interval_minutes) is not int or not 1 <= interval_minutes <= 43200 or type(enabled) is not bool:
        raise ValueError("Choose an interval from 1 minute to 30 days")
    if key not in {"prices", "graded_prices", "metadata"} and interval_minutes < 60:
        raise ValueError("This source requires an interval of at least one hour")
    values = configuration(db)
    unit, amount = _display(interval_minutes, unit, amount)
    values[key].update(interval_minutes=interval_minutes, enabled=enabled, unit=unit, amount=amount)
    _set(db, KEY, json.dumps({name: {field: value[field] for field in ("interval_minutes", "enabled", "unit", "amount")} for name, value in values.items()}))
    if key == "catalogue":
        _set(db, "full_sync_interval_days", str(interval_minutes // 1440 if interval_minutes % 1440 == 0 else interval_minutes / 1440))
    elif key == "prices":
        _set(db, "price_sync_interval_minutes", str(interval_minutes))
    if key in {"metadata", "discovery"}:
        policy_row = db.get(Setting, "sync_policy")
        try:
            policy = json.loads(policy_row.value) if policy_row else {}
        except (ValueError, TypeError):
            policy = {}
        if not isinstance(policy, dict):
            policy = {}
        policy["automatic_metadata" if key == "metadata" else "discover_sets"] = enabled
        _set(db, "sync_policy", json.dumps(policy))
    from services.fetch_schedule_state import prepare
    next_run = prepare(db, key, interval_minutes, reset=True)
    db.flush()
    if commit:
        db.commit()
    from services.scheduler import configure_schedule
    configure_schedule(key, interval_minutes, enabled, next_run_at=next_run)
    if commit and not enabled:
        from services.sync_jobs import _change
        kind = {"discovery": "discovery", "catalogue": "catalogue", "prices": "prices", "graded_prices": "pricecharting_details",
                "pricecharting_raw": "pricecharting_raw",
                "metadata": "metadata", "images": "catalogue_images", "variant_images": "variant_artwork",
                "shop_offers": "shop_offers"}[key]
        def cancel_automatic(value):
            value["queue"] = [job for job in value["queue"] if not (job.get("automatic") and job["kind"] == kind)]
            if value.get("active") and value["active"].get("automatic") and value["active"]["kind"] == kind:
                value["active"]["cancel_requested"] = True
        _change(db.get_bind(), cancel_automatic)
    return values[key]


def job_options(db, key, *, automatic=False):
    if key == "catalogue":
        return "catalogue", {"schedule_run": True}
    if key == "discovery":
        return "discovery", {"schedule_run": True}
    if key == "prices":
        return "prices", {"all_cards": True, "schedule_run": True}
    if key == 'pricecharting_raw':
        return 'pricecharting_raw', {'schedule_run': True}
    if key == "graded_prices":
        from services.catalogue_price_sync import scheduled_guide_ids
        ids, cached_only = scheduled_guide_ids(db)
        return "pricecharting_details", {"card_ids": sorted(ids), "details": True, "cached_only_ids": sorted(cached_only),
                                         "graded_only": True, "replace": not automatic, "schedule_run": True}
    if key == "metadata":
        return "metadata", {"groups": ["metadata", "images", "variants"], "schedule_run": True}
    if key == "images":
        return "catalogue_images", {"set_id": None, "lang": None, "replace": False}
    if key == "variant_images":
        return "variant_artwork", {"set_id": None, "lang": None, "replace": False, "refresh_index": True, "include_standard": False}
    if key == "shop_offers":
        return "shop_offers", {"mode": "full", "schedule_run": True}
    raise ValueError("Unknown fetch schedule")


def submit(db, key, *, automatic=False, start=False):
    if key not in DEFINITIONS:
        raise ValueError("Unknown fetch schedule")
    if automatic and not configuration(db)[key]["enabled"]:
        return {"status": "disabled"}
    kind, options = job_options(db, key, automatic=automatic)
    if key == "graded_prices" and not options["card_ids"]:
        return {"status": "empty", "message": "No graded cards or saved RAW guides need updates"}
    from services.sync_jobs import enqueue
    return enqueue(db, kind, automatic=automatic, start=start, **options)


def describe(db):
    from services.scheduler import scheduler
    from services.fetch_schedule_state import read
    rows = []
    for value in configuration(db).values():
        job = scheduler.get_job(value["timer_id"]) if scheduler.running else None
        next_run = getattr(job, "next_run_time", None)
        saved = read(db, value['id'])
        rows.append({**value, "next_run_at": (next_run.astimezone(dt.timezone.utc).isoformat() if next_run else saved.get('next_run_at')) if value["enabled"] else None,
                     'last_triggered_at': saved.get('last_triggered_at'), 'last_trigger_result': saved.get('last_result')})
    return {"schedules": rows}
