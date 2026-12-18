"""Batch exact-variant availability, keeping collection and binder targets reserved."""

from sqlalchemy import Integer, String, and_, case, cast, func, literal, or_
from sqlalchemy.orm import joinedload

from models import Binder, CardVariant, ChecklistEntry, Set, Shop, ShopOffer, UserSetting
from services.card_visibility import visible_set_filter
from services.checklist_quantities import PREFIX as TARGET_PREFIX
from services.collection_hidden_cards import is_hidden
from services.trade_binders import is_trade_binder, trade_binder_ids


def _shop_availability_by_card(db, card_ids, *, public=False):
    if not card_ids:
        return {}
    by_card = {}
    ids = sorted(card_ids)
    for start in range(0, len(ids), 500):
        query = (
            db.query(ShopOffer, Shop)
            .join(Shop, Shop.id == ShopOffer.shop_id)
            .filter(
                ShopOffer.card_id.in_(ids[start:start + 500]),
                ShopOffer.is_active.is_(True),
                ShopOffer.quantity > 0,
                ShopOffer.category == 'singles',
                Shop.is_hidden.is_(False),
            )
        )
        if public:
            query = query.filter(Shop.is_public.is_(True))
        query = query.order_by(Shop.is_favorite.desc(), Shop.name, ShopOffer.price.is_(None), ShopOffer.price, ShopOffer.id)
        for offer, shop in query.all():
            by_card.setdefault(offer.card_id, []).append({
                'source_type': 'shop',
                'shop_id': shop.id,
                'shop_name': shop.name,
                'shop_slug': shop.slug,
                'shop_icon': shop.icon,
                'shop_is_favorite': bool(shop.is_favorite),
                'offer_id': offer.id,
                'product_name': offer.product_name,
                'set_name': offer.set_name,
                'product_url': offer.product_url or shop.url,
                'variant_key': offer.variant_key,
                'variant_match': 'exact' if offer.variant_key else 'card',
                'quantity': offer.quantity,
                'price': offer.price,
                'currency': offer.currency,
                'condition': offer.condition,
                'language': offer.language,
                'is_reverse_holo': bool(offer.is_reverse_holo),
                'is_foil': bool(offer.is_foil),
                'is_first_edition': bool(offer.is_first_edition),
                'last_synced_at': shop.last_synced_at.isoformat() if shop.last_synced_at else None,
            })
    return by_card


def _matching_shop_offers(offers, variant_key):
    if not offers:
        return []
    if variant_key is None:
        return list(offers)
    return [row for row in offers if row['variant_key'] is None or row['variant_key'] == variant_key]


def annotate_availability(db, items, user_id, *, target=None, target_entries=None, public=False):
    card_ids = {item.get('card', item).get('id') for item in items}
    card_ids.discard(None)
    sources = {}
    shop_sources = _shop_availability_by_card(db, card_ids, public=public)
    trade_ids = trade_binder_ids(db, user_id)
    allowed_target = target is None or target.binder_type in {'collection', 'binder', 'deck'} and not is_trade_binder(target)
    excluded = set()
    if card_ids and allowed_target:
        if target is not None:
            if target_entries is None:
                target_entries = db.query(ChecklistEntry).join(CardVariant).options(joinedload(ChecklistEntry.variant)).filter(
                    ChecklistEntry.binder_id == target.id, CardVariant.card_id.in_(card_ids),
                ).all()
            excluded = {(entry.variant.card_id, entry.variant.normalized_name) for entry in target_entries
                        if entry.owned_quantity > 0 or is_hidden(entry)}
        ids = sorted(card_ids)
        trade = and_(Binder.binder_type == 'binder', Binder.id.in_(trade_ids))
        target_key = literal(TARGET_PREFIX) + cast(Binder.id, String) + literal(':') + cast(CardVariant.id, String)
        reserved = case((Binder.binder_type == 'collection', 1), (trade, 0),
                        else_=func.coalesce(cast(UserSetting.value, Integer), ChecklistEntry.required_quantity))
        collection_sets = {}
        for start in range(0, len(ids), 500):
            query = db.query(CardVariant.card_id, CardVariant.normalized_name, CardVariant.name,
                             ChecklistEntry.owned_quantity, Binder.id, Binder.name, Binder.binder_type,
                             reserved.label('reserved'), trade.label('is_trade_binder'), Binder.catalogue_set_id).join(
                ChecklistEntry, ChecklistEntry.variant_id == CardVariant.id,
            ).join(Binder, Binder.id == ChecklistEntry.binder_id).outerjoin(UserSetting, and_(
                UserSetting.user_id == Binder.user_id, UserSetting.key == target_key,
            )).filter(
                CardVariant.card_id.in_(ids[start:start + 500]), ChecklistEntry.owned_quantity > reserved,
                Binder.user_id == user_id, Binder.binder_type.in_(['binder', 'collection']),
            )
            if public:
                query = query.filter(or_(and_(Binder.binder_type == 'binder', Binder.is_public.is_(True)),
                                         Binder.binder_type == 'collection'))
            for card_id, key, variant, owned, list_id, name, kind, required, is_trade, set_id in query.order_by(Binder.name, Binder.id, CardVariant.id):
                if (card_id, key) in excluded:
                    continue
                sources.setdefault(card_id, []).append({'variant_key': key, 'variant': variant,
                    'list_id': list_id, 'list_name': name, 'list_type': kind, 'is_trade_binder': bool(is_trade),
                    'quantity': owned - required, 'owned_quantity': owned, 'reserved_quantity': required})
                if kind == 'collection':
                    collection_sets[list_id] = set_id
        if public and collection_sets:
            visible_sets = {set_id for (set_id,) in db.query(Set.id).filter(
                Set.id.in_(set(collection_sets.values())), visible_set_filter(db, user_id),
            )}
            sources = {card_id: [row for row in rows if row['list_type'] != 'collection' or collection_sets[row['list_id']] in visible_sets]
                       for card_id, rows in sources.items()}
    for item in items:
        card_id = item.get('card', item).get('id')
        matches = sources.get(card_id, [])
        shop_matches = shop_sources.get(card_id, [])
        key = item.get('variant_key')
        item['availability'] = [row for row in matches if key is None or row['variant_key'] == key]
        item['shop_availability'] = _matching_shop_offers(shop_matches, key)
        for option in item.get('variants', []):
            option['availability'] = [row for row in matches if row['variant_key'] == option['key']]
            option['shop_availability'] = _matching_shop_offers(shop_matches, option['key'])
    return items
