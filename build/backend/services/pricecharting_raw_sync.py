"""Initial matching and refresh of RAW prices from bulk set listings."""
import logging
import datetime as dt
from sqlalchemy import and_, or_
from models import Card
from services.catalogue_sync import scoped_cards
from services import pricecharting_prices as pc

logger = logging.getLogger(__name__)


def refresh_slice(db, job, progress):
    query = scoped_cards(db, set_id=job.get('set_id'), lang=job.get('lang')).filter(
        Card.lang.in_(['en', 'ja']), Card.set_id.isnot(None), Card.set_id != '',
        or_(Card.data_source_lang.is_(None), Card.data_source_lang == Card.lang))
    total = job.get('total') or query.count()
    cursor = job.get('price_cursor')
    if cursor:
        if 'raw_set_cursor' in job:
            query = query.filter(or_(Card.set_id > job['raw_set_cursor'], and_(Card.set_id == job['raw_set_cursor'], Card.id > cursor)))
        else:
            query = query.filter(Card.id > cursor)  # Compatible with an older interrupted RAW job.
    rows = query.with_entities(Card.id, Card.set_id).order_by(Card.set_id, Card.id).limit(97).all()
    selected = [key for key, _ in rows[:96]]
    set_cursor = rows[min(96, len(rows)) - 1][1] if rows else job.get('raw_set_cursor')
    current = job.get('current', 0)
    progress(total=total, current=current, message=f'PriceCharting RAW: {current}/{total} cards matched/refreshed')
    if selected:
        pc.website.check_available()
        updated = pc.update_prices(db, selected, details=False, raw_only=True, refresh=job['created_at'],
                                   progress=lambda **values: progress(message=values.get('message', 'Reading PriceCharting set prices')))
        pc.website.check_available()
    else:
        updated = []
    current += len(selected)
    count = job.get('cards_updated', 0) + len(updated)
    more = len(rows) > len(selected)
    if not more:
        pc.write(db, 'pc_raw_refresh_summary', {'completed_at': dt.datetime.now(dt.timezone.utc).isoformat(),
                 'cards_checked': current, 'cards_priced': count, 'set_id': job.get('set_id')})
        db.commit()
    message = f'PriceCharting RAW: {current}/{total} checked; {count} cards priced. Unmatched variants keep their fallback.'
    progress(current=current, total=total, price_cursor=selected[-1] if selected else cursor, raw_set_cursor=set_cursor, cards_updated=count, message=message)
    logger.info('PriceCharting RAW refresh checked=%s total=%s cards_priced=%s more=%s set_id=%s', current, total, count, more, job.get('set_id'))
    return {'more': more, 'current': current, 'total': total, 'cards_updated': count,
            'price_cursor': selected[-1] if selected else cursor, 'raw_set_cursor': set_cursor, 'message': message}
