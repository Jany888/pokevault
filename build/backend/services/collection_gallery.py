"""Live collection-gallery counts without loading every missing card and its metadata."""

from sqlalchemy import case, func
from sqlalchemy.orm import joinedload, selectinload

from models import Binder, Card, CardVariant, ChecklistEntry
from services.catalogue_prices import PricingContext
from services.collection_hidden_cards import hidden_key, hidden_keys
from services.list_covers import metadata


def collection_gallery_summaries(db, user_id, sets, price_field='price_trend'):
    if not sets:
        return {}
    binders = db.query(Binder).filter(Binder.user_id == user_id, Binder.binder_type == 'collection',
                                     Binder.catalogue_set_id.in_([row.id for row in sets])).all()
    if not binders:
        return {}
    by_id = {binder.id: binder for binder in binders}
    result = {}
    for binder in binders:
        result[binder.id] = {'id': binder.id, 'name': binder.name, 'description': binder.description,
            'color': binder.color, 'type': 'collection', 'created_at': binder.created_at.isoformat() if binder.created_at else None,
            'is_public': bool(binder.is_public), 'is_trade_binder': False, 'set_id': binder.catalogue_set_id,
            'format': binder.format, 'target_size': binder.target_size, 'entry_count': 0, 'hidden_count': 0,
            'required_quantity': 0, 'collected_quantity': 0, 'owned_quantity': 0,
            'unpriced_owned_quantity': 0, 'missing_value': None, 'missing_value_quote': None,
            'valuation_scope': 'owned', **metadata(db, binder.id)}
    # Count every variant/copy in SQLite; missing card definitions never need
    # to become Python objects or receive quotes just to draw a progress bar.
    counts = db.query(ChecklistEntry.binder_id, func.count(ChecklistEntry.id), func.sum(ChecklistEntry.owned_quantity),
                      func.sum(case((ChecklistEntry.owned_quantity > 0, 1), else_=0))).filter(
        ChecklistEntry.binder_id.in_(by_id),
    ).group_by(ChecklistEntry.binder_id)
    for binder_id, total, owned, collected in counts:
        result[binder_id].update(entry_count=total, required_quantity=total, owned_quantity=owned, collected_quantity=collected)
    hidden = hidden_keys(db, user_id)
    if hidden:
        identities = db.query(ChecklistEntry.binder_id, ChecklistEntry.owned_quantity, CardVariant.card_id, CardVariant.normalized_name).join(
            CardVariant, CardVariant.id == ChecklistEntry.variant_id,
        ).filter(ChecklistEntry.binder_id.in_(by_id))
        for binder_id, owned, card_id, variant in identities:
            if hidden_key(by_id[binder_id].catalogue_set_id, binder_id, card_id, variant) in hidden:
                result[binder_id]['hidden_count'] += 1
                result[binder_id]['required_quantity'] -= 1
                result[binder_id]['collected_quantity'] -= int(owned > 0)
    # Hidden owned copies remain inventory and retain their valuation.
    variants = db.query(ChecklistEntry.binder_id, ChecklistEntry.owned_quantity, CardVariant).join(
        CardVariant, CardVariant.id == ChecklistEntry.variant_id,
    ).options(selectinload(CardVariant.card).options(joinedload(Card.set_ref), selectinload(Card.checklist_variants))).filter(
        ChecklistEntry.binder_id.in_(by_id), ChecklistEntry.owned_quantity > 0,
    ).all()
    pricing = PricingContext(db)
    pricing.prepare({variant.card for _binder_id, _owned, variant in variants})
    quotes = {binder_id: [] for binder_id in by_id}
    for binder_id, owned, variant in variants:
        quote = pricing.variant(variant, price_field)
        quotes[binder_id].append((quote, owned))
        if quote is None or quote['amount'] is None:
            result[binder_id]['unpriced_owned_quantity'] += owned
    for binder_id, summary in result.items():
        summary['owned_value_quote'] = pricing.total(quotes[binder_id])
        summary['owned_value'] = summary['owned_value_quote']['amount']
        summary['currency'] = pricing.currency
    return {by_id[binder_id].catalogue_set_id: summary for binder_id, summary in result.items()}
