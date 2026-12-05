"""Daily TCGCollector variant observations, separate from graded PC history."""

import datetime as dt
import hashlib

from services import pricecharting_prices as store

PREFIX = 'tcgc_price_history:'


def history_key(card_id, variant_key):
    return PREFIX + hashlib.sha256((card_id + '\0' + variant_key).encode()).hexdigest()


def record_prices(db, cards):
    from services.catalogue_prices import PricingContext
    from services.checklists import confirmed_variant_definitions
    pricing = PricingContext(db, currency='USD')
    if not pricing.collector:
        return
    today = dt.datetime.now(dt.timezone.utc).date().isoformat()
    for card in cards:
        definitions = confirmed_variant_definitions(card)
        names = [item['name'] for item in definitions] or [item.name for item in card.checklist_variants if not item.is_custom]
        for name in names:
            quote = pricing.collector_quote(card, name, allow_fallback=False)
            if not quote:
                continue
            key = history_key(card.id, quote['history_variant_key'])
            previous = store.read(db, key, {})
            points = {point['date']: point for point in previous.get('points', [])}
            points[today] = {'date': today, 'usd': quote['source_amount'], 'origin': 'TCGCollector sync'}
            store.write(db, key, {'card_id': card.id, 'variant_key': quote['history_variant_key'], 'points': sorted(points.values(), key=lambda point: point['date'])[-1095:]})
