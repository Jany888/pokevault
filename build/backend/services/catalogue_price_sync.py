"""Resumable catalogue prices, with separate RAW and graded manual follow-ups."""

import datetime as dt

from models import Binder, BinderCard, Card, Setting, SyncLog
from services import pricecharting_prices as pc
from services.catalogue_sync import scoped_cards


def refresh_slice(db, job, progress):
    source = 'PriceCharting' if pc.enabled(db) else 'TCGCollector'
    query = scoped_cards(db, set_id=job.get("set_id"), lang=job.get("lang"))
    total = job.get("total") or query.count()
    cursor = job.get("price_cursor")
    if cursor:
        query = query.filter(Card.id > cursor)
    ids = [row[0] for row in query.with_entities(Card.id).order_by(Card.id).limit(25)]
    selected = ids[:24]
    current = job.get("current", 0)
    progress(total=total, current=current, message=f"{source} catalogue: {current}/{total} cards checked")

    def inner_progress(**values):
        progress(message=values.get("message", f"Reading {source} prices"))

    # This timestamp avoids repeatedly fetching the same set/product in slices
    # of one forced refresh. Normal scheduled jobs respect the configured cache.
    refresh = job["created_at"] if job.get("replace") else False
    from services.batch_prices import update_prices
    updated = update_prices(db, selected, progress=inner_progress, refresh=refresh)
    current += len(selected)
    updated_count = job.get("cards_updated", 0) + len(updated)
    more = len(ids) > len(selected)
    from services.sync_service import check_wishlist_alerts, take_portfolio_snapshot
    check_wishlist_alerts(db, updated)
    if not more:
        if not pc.enabled(db) and not job.get("automatic") and not job.get("schedule_run"):
            from services.sync_jobs import enqueue
            enqueue(db, 'pricecharting_raw', start=False, set_id=job.get('set_id'), lang=job.get('lang'))
            queue_graded_prices(db)
        # Alerts are evaluated per slice; the portfolio is captured once at end.
        take_portfolio_snapshot(db)
        db.add(SyncLog(started_at=dt.datetime.fromisoformat(job["created_at"]).replace(tzinfo=None),
                       finished_at=dt.datetime.utcnow(), status="success", sync_type="price",
                       cards_updated=updated_count, sets_updated=0))
    db.commit()
    progress(current=current, total=total, price_cursor=selected[-1] if selected else cursor, cards_updated=updated_count,
             message=f"{source} catalogue: {current}/{total} cards checked")
    return {"more": more, "current": current, "total": total, "cards_updated": updated_count,
            "price_cursor": selected[-1] if selected else cursor, "status": "success"}


def graded_price_ids(db):
    ids = {card_id for (card_id,) in db.query(BinderCard.card_id).join(Binder).filter(Binder.binder_type == 'graded')}
    for row in db.query(Setting).filter(Setting.key.startswith('shopping_cart_admin:')):
        value = pc.read(db, row.key, {})
        ids.update(item['card_id'] for item in value.get('items', []) if item.get('kind') == 'graded' and item.get('card_id'))
    return ids


def scheduled_guide_ids(db):
    """Refresh saved RAW guides as well, without searching for unmatched cards."""
    import json
    from services.card_visibility import get_configured_sync_languages
    products = set()
    for key, value in db.query(Setting.key, Setting.value).filter(Setting.key.startswith(pc.PRODUCT_PREFIX, autoescape=True)):
        try:
            record = json.loads(value)
            if record.get('prices', {}).get('Ungraded') is not None:
                products.add(key)
        except (ValueError, TypeError, AttributeError):
            pass
    cached = set()
    for value, in db.query(Setting.value).filter(Setting.key.startswith(pc.MATCH_PREFIX, autoescape=True)):
        try:
            record = json.loads(value)
            url = record.get('url')
            if record.get('card_id') and url and (record.get('validated') or record.get('status') == 'matched') and pc.PRODUCT_PREFIX + pc.digest(url) in products:
                cached.add(record['card_id'])
        except (ValueError, TypeError, AttributeError):
            pass
    visible = set()
    ids = sorted(cached)
    languages = get_configured_sync_languages(db)
    for start in range(0, len(ids), 800):
        visible.update(key for key, in db.query(Card.id).filter(Card.id.in_(ids[start:start + 800]), Card.lang.in_(languages), Card.is_custom.is_(False)))
    graded = graded_price_ids(db)
    return graded | visible, visible - graded


def queue_graded_prices(db):
    from services.sync_jobs import enqueue
    ids = graded_price_ids(db)
    if ids:
        enqueue(db, 'pricecharting_details', start=False, card_ids=sorted(ids), details=True, graded_only=True)
