from decimal import Decimal

from fastapi import APIRouter, Depends, HTTPException, Query, Response

from database import get_db
from services.catalogue_prices import PricingContext, public_pricing_settings
from services.collector_prices import history_key
from services.pricecharting_prices import read
from services.shopping_cart import get_card

router = APIRouter()


@router.get('/history')
def history(card_id: str, variant_key: str, response: Response, currency: str | None = Query(None, max_length=3), db=Depends(get_db)):
    from services.checklists import confirmed_variant_definitions
    card = get_card(db, card_id)
    definitions = confirmed_variant_definitions(card)
    names = {item['key']: item['name'] for item in definitions}
    names.update({variant.normalized_name: variant.name for variant in card.checklist_variants if not variant.is_custom})
    if variant_key not in names:
        raise HTTPException(404, 'Card variant not found')
    configured = public_pricing_settings(db)['currency']
    if currency not in {None, configured, 'EUR'}:
        raise HTTPException(422, 'Use the configured currency or EUR')
    pricing = PricingContext(db, currency=currency or configured)
    stored = read(db, history_key(card_id, variant_key), {})
    points = []
    for point in stored.get('points', []):
        quote = pricing.quote((Decimal(str(point['usd'])), 'USD', 'TCGCollector history'))
        points.append({**point, 'amount': quote.get('amount'), 'eur_amount': quote.get('eur_quote', quote).get('amount')})
    response.headers['Cache-Control'] = 'no-store'
    from services.fetch_schedule_state import price_freshness
    attempt = read(db, 'tcgc_price_attempt:' + card.id, {})
    return {'points': points, 'condition': 'RAW (ungraded)', 'currency': pricing.currency, 'title': f'{card.name} · {names[variant_key]}', 'pending': False,
            'freshness': price_freshness(db, 'prices', attempt.get('success_at') or card.last_price_sync_success_at,
                                         attempt.get('at') or card.last_price_sync_attempt_at)}
