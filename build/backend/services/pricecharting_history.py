"""Exact-product USD history in the existing portable Settings cache."""

import datetime as dt
import json
import math
import re

# These six historical series are published in the public product page.
# Other conditions accumulate their own observations; never borrow RAW/PSA data.
SERIES = {"used": "Ungraded", "cib": "Grade 7", "new": "Grade 8",
          "graded": "Grade 9", "boxonly": "Grade 9.5", "manualonly": "PSA 10"}


def positive(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value) and value > 0


def parse_history(soup):
    for script in soup.find_all("script"):
        match = re.search(r"VGPC\.chart_data\s*=\s*", script.get_text())
        if not match:
            continue
        try:
            data, _ = json.JSONDecoder().raw_decode(script.get_text()[match.end():].lstrip())
        except (ValueError, TypeError):
            continue
        if not isinstance(data, dict):
            continue
        result = {}
        for source, label in SERIES.items():
            points = {}
            rows = data.get(source, [])
            for row in rows[-3000:] if isinstance(rows, list) else []:
                if not isinstance(row, list) or len(row) != 2 or not positive(row[0]) or not positive(row[1]):
                    continue
                try:
                    date = dt.datetime.fromtimestamp(row[0] / 1000, dt.timezone.utc).date().isoformat()
                    if not "1990-01-01" <= date <= dt.datetime.now(dt.timezone.utc).date().isoformat():
                        continue
                except (ValueError, OverflowError, OSError):
                    continue
                points[date] = {"date": date, "usd": round(row[1] / 100, 4), "origin": "PriceCharting history"}
            if points:
                result[label] = sorted(points.values(), key=lambda p: p["date"])
        return result
    return {}


def observe(record, labels=None):
    """One latest observed quote per UTC day and condition, bounded to 3 years."""
    from services.pricecharting_prices import checked_time
    observations = record.setdefault("observations", {})
    for label in record.get("prices", {}) if labels is None else labels:
        value = record["prices"].get(label)
        date = checked_time(record.get("checked_at") if label == "Ungraded" else record.get("full_checked_at")).date().isoformat()
        if not positive(value) or date < "1990-01-01":
            continue
        points = {point["date"]: point for point in observations.get(label, [])}
        points[date] = {"date": date, "usd": value, "origin": "Recorded during sync"}
        observations[label] = sorted(points.values(), key=lambda p: p["date"])[-1095:]


def points(record, label):
    combined = {point["date"]: point for point in record.get("history", {}).get(label, [])}
    combined.update({point["date"]: point for point in record.get("observations", {}).get(label, [])})
    # Older caches also have a current quote, so a newly enabled graph starts
    # with a real observation while the public historical guide is fetched.
    if not combined:
        observe(record)
        combined = {point["date"]: point for point in record.get("observations", {}).get(label, [])}
    return sorted(combined.values(), key=lambda p: p["date"])
