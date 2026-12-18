"""Filtering, faceting, and sorting queries for ShopOffer listings."""

import datetime as dt

from sqlalchemy import and_, case, exists, func, or_
from sqlalchemy.orm import Session, joinedload

from models import Binder, Card, CardVariant, ChecklistEntry, Set, Shop, ShopOffer, WishlistItem

CONDITION_ORDER = ('MT', 'NM', 'EX', 'GD', 'LP', 'PL', 'PO')
CONDITION_RANK = {code: index for index, code in enumerate(CONDITION_ORDER)}
NEW_BADGE_WINDOW = dt.timedelta(days=7)


def shop_new_cutoff(shop: Shop | None, *, now: dt.datetime | None = None) -> dt.datetime | None:
    """Return the naive-UTC timestamp cutoff for offers considered 'New' for a shop (auto-expires after 7 days)."""
    if shop is None or not isinstance(shop.last_sync_counts, dict):
        return None
    raw = shop.last_sync_counts.get('latest_new_at')
    if not raw:
        return None
    try:
        parsed = dt.datetime.fromisoformat(str(raw).replace('Z', '+00:00'))
    except ValueError:
        return None
    if parsed.tzinfo is not None:
        parsed = parsed.astimezone(dt.timezone.utc).replace(tzinfo=None)
    ref_now = now or dt.datetime.now(dt.timezone.utc).replace(tzinfo=None)
    if ref_now.tzinfo is not None:
        ref_now = ref_now.astimezone(dt.timezone.utc).replace(tzinfo=None)
    if (ref_now - parsed) > NEW_BADGE_WINDOW:
        return None
    return parsed


def user_card_ownership_map(db: Session, user_id: int | None, card_ids: list[str] | set[str]) -> dict[str, dict]:
    """Return per-card ownership summary ({owned_quantity, needed_quantity, wishlisted, status}) for one user."""
    if not user_id or not card_ids:
        return {}
    unique_ids = sorted({cid for cid in card_ids if cid})
    if not unique_ids:
        return {}
    summary: dict[str, dict] = {
        cid: {'owned_quantity': 0, 'needed_quantity': 0, 'wishlisted': False, 'status': 'unowned'}
        for cid in unique_ids
    }
    for start in range(0, len(unique_ids), 500):
        chunk = unique_ids[start:start + 500]
        rows = (
            db.query(
                CardVariant.card_id,
                func.coalesce(func.sum(ChecklistEntry.owned_quantity), 0).label('owned'),
                func.coalesce(
                    func.sum(
                        case(
                            (ChecklistEntry.required_quantity > ChecklistEntry.owned_quantity, ChecklistEntry.required_quantity - ChecklistEntry.owned_quantity),
                            else_=0,
                        )
                    ),
                    0,
                ).label('needed'),
            )
            .join(ChecklistEntry, ChecklistEntry.variant_id == CardVariant.id)
            .join(Binder, Binder.id == ChecklistEntry.binder_id)
            .filter(Binder.user_id == user_id, CardVariant.card_id.in_(chunk))
            .group_by(CardVariant.card_id)
            .all()
        )
        for card_id, owned, needed in rows:
            entry = summary.get(card_id)
            if entry is not None:
                entry['owned_quantity'] = int(owned or 0)
                entry['needed_quantity'] = int(needed or 0)

        wish_rows = (
            db.query(WishlistItem.card_id)
            .filter(WishlistItem.user_id == user_id, WishlistItem.card_id.in_(chunk))
            .all()
        )
        for (card_id,) in wish_rows:
            entry = summary.get(card_id)
            if entry is not None:
                entry['wishlisted'] = True

    for entry in summary.values():
        if entry['needed_quantity'] > 0 or entry['wishlisted']:
            entry['status'] = 'needed'
        elif entry['owned_quantity'] > 0:
            entry['status'] = 'owned'
        else:
            entry['status'] = 'unowned'
    return summary


def _apply_ownership_filter(query, user_id: int | None, ownership: str):
    if not user_id or not ownership or ownership == 'all':
        return query
    owned_exists = exists().where(
        and_(
            CardVariant.card_id == ShopOffer.card_id,
            ChecklistEntry.variant_id == CardVariant.id,
            Binder.id == ChecklistEntry.binder_id,
            Binder.user_id == user_id,
            ChecklistEntry.owned_quantity > 0,
        )
    )
    needed_checklist = exists().where(
        and_(
            CardVariant.card_id == ShopOffer.card_id,
            ChecklistEntry.variant_id == CardVariant.id,
            Binder.id == ChecklistEntry.binder_id,
            Binder.user_id == user_id,
            ChecklistEntry.owned_quantity < ChecklistEntry.required_quantity,
        )
    )
    needed_wishlist = exists().where(
        and_(
            WishlistItem.card_id == ShopOffer.card_id,
            WishlistItem.user_id == user_id,
        )
    )
    if ownership == 'unowned':
        return query.filter(ShopOffer.card_id.isnot(None), ~owned_exists)
    if ownership == 'needed':
        return query.filter(ShopOffer.card_id.isnot(None), or_(needed_checklist, needed_wishlist))
    if ownership == 'owned':
        return query.filter(ShopOffer.card_id.isnot(None), owned_exists)
    return query


def is_offer_new(offer: ShopOffer, cutoff: dt.datetime | None) -> bool:
    if cutoff is None or offer.first_seen_at is None or not offer.is_active:
        return False
    seen = offer.first_seen_at
    if seen.tzinfo is not None:
        seen = seen.astimezone(dt.timezone.utc).replace(tzinfo=None)
    return seen >= cutoff


def _parse_csv_tokens(raw: str | None, *, transform=str.strip) -> list[str]:
    if not raw:
        return []
    tokens = []
    for part in str(raw).split(','):
        cleaned = transform(part.strip())
        if cleaned and cleaned not in tokens:
            tokens.append(cleaned)
    return tokens


def shop_offer_facets(db: Session, shop_id: int, *, include_inactive: bool = False) -> dict:
    """Return available filter values (sets, rarities, conditions, languages, price bounds) for a shop."""
    base = (
        db.query(
            ShopOffer.set_name,
            Set.name.label('card_set_name'),
            Card.rarity,
            ShopOffer.condition,
            ShopOffer.language,
            ShopOffer.price,
        )
        .outerjoin(Card, Card.id == ShopOffer.card_id)
        .outerjoin(Set, (Set.tcg_set_id == Card.set_id) & (Set.lang == Card.lang))
        .filter(ShopOffer.shop_id == shop_id)
    )
    if not include_inactive:
        base = base.filter(ShopOffer.is_active.is_(True))

    sets_seen: dict[str, str] = {}
    rarities_seen: dict[str, str] = {}
    conditions_seen: set[str] = set()
    languages_seen: set[str] = set()
    min_p = None
    max_p = None

    for offer_set, card_set, rarity, cond, lang, price in base.all():
        chosen_set = (card_set or offer_set or '').strip()
        if chosen_set:
            sets_seen.setdefault(chosen_set.casefold(), chosen_set)
        if rarity and rarity.strip():
            r_clean = rarity.strip()
            rarities_seen.setdefault(r_clean.casefold(), r_clean)
        if cond and cond.strip():
            conditions_seen.add(cond.strip().upper())
        if lang and lang.strip():
            languages_seen.add(lang.strip().lower())
        if price is not None:
            min_p = price if min_p is None else min(min_p, price)
            max_p = price if max_p is None else max(max_p, price)

    ordered_conditions = sorted(
        conditions_seen,
        key=lambda code: (CONDITION_RANK.get(code, 99), code),
    )

    return {
        'sets': sorted(sets_seen.values(), key=str.casefold),
        'rarities': sorted(rarities_seen.values(), key=str.casefold),
        'conditions': ordered_conditions,
        'languages': sorted(languages_seen),
        'price_bounds': {'min': min_p, 'max': max_p},
    }


def _apply_offer_filters_and_sort(
    query,
    *,
    category: str = 'all',
    q: str = '',
    set_name: str = '',
    rarity: str = '',
    condition: str = '',
    language: str = '',
    min_price: float | None = None,
    max_price: float | None = None,
    matched_only: bool = False,
    ownership: str = 'all',
    user_id: int | None = None,
    sort: str = 'singles_first',
):
    if category != 'all':
        query = query.filter(ShopOffer.category == category)
    if matched_only:
        query = query.filter(ShopOffer.card_id.isnot(None))

    query = _apply_ownership_filter(query, user_id, ownership)

    term = (q or '').strip()
    if term:
        like = f'%{term}%'
        query = query.filter(
            or_(
                ShopOffer.product_name.ilike(like),
                ShopOffer.set_name.ilike(like),
                Set.name.ilike(like),
                ShopOffer.card_number.ilike(like),
                Card.name.ilike(like),
                ShopOffer.comment.ilike(like),
                ShopOffer.category_label.ilike(like),
            )
        )

    set_term = (set_name or '').strip()
    if set_term:
        set_cf = set_term.casefold()
        query = query.filter(
            or_(
                func.lower(Set.name) == set_cf,
                func.lower(ShopOffer.set_name) == set_cf,
                func.lower(Card.set_id) == set_cf,
            )
        )

    rarity_term = (rarity or '').strip()
    if rarity_term:
        query = query.filter(func.lower(Card.rarity) == rarity_term.casefold())

    conditions = _parse_csv_tokens(condition, transform=str.upper)
    if conditions:
        query = query.filter(func.upper(ShopOffer.condition).in_(conditions))

    languages = _parse_csv_tokens(language, transform=str.lower)
    if languages:
        query = query.filter(func.lower(ShopOffer.language).in_(languages))

    if min_price is not None:
        query = query.filter(ShopOffer.price.isnot(None), ShopOffer.price >= float(min_price))
    if max_price is not None:
        query = query.filter(ShopOffer.price.isnot(None), ShopOffer.price <= float(max_price))

    total = query.count()

    singles_rank = case((ShopOffer.category == 'singles', 0), else_=1)
    cond_rank = case(
        *((func.upper(ShopOffer.condition) == code, rank) for code, rank in CONDITION_RANK.items()),
        else_=99,
    )
    lower_name = func.lower(ShopOffer.product_name)

    if sort == 'price_asc':
        query = query.order_by(ShopOffer.price.is_(None), ShopOffer.price.asc(), lower_name.asc(), ShopOffer.id.asc())
    elif sort == 'price_desc':
        query = query.order_by(ShopOffer.price.is_(None), ShopOffer.price.desc(), lower_name.asc(), ShopOffer.id.asc())
    elif sort == 'name_asc':
        query = query.order_by(lower_name.asc(), ShopOffer.price.is_(None), ShopOffer.price.asc(), ShopOffer.id.asc())
    elif sort == 'name_desc':
        query = query.order_by(lower_name.desc(), ShopOffer.price.is_(None), ShopOffer.price.asc(), ShopOffer.id.asc())
    elif sort == 'condition_best':
        query = query.order_by(ShopOffer.condition.is_(None), cond_rank.asc(), ShopOffer.price.is_(None), ShopOffer.price.asc(), ShopOffer.id.asc())
    elif sort == 'condition_worst':
        query = query.order_by(ShopOffer.condition.is_(None), cond_rank.desc(), ShopOffer.price.is_(None), ShopOffer.price.asc(), ShopOffer.id.asc())
    elif sort == 'quantity_desc':
        query = query.order_by(ShopOffer.quantity.desc(), lower_name.asc(), ShopOffer.id.asc())
    elif sort == 'newest':
        query = query.order_by(ShopOffer.first_seen_at.desc(), singles_rank, ShopOffer.id.desc())
    else:
        query = query.order_by(singles_rank, lower_name.asc(), ShopOffer.price.is_(None), ShopOffer.price.asc(), ShopOffer.id.asc())

    return query, total


def query_shop_offers(
    db: Session,
    shop_id: int,
    *,
    category: str = 'all',
    q: str = '',
    set_name: str = '',
    rarity: str = '',
    condition: str = '',
    language: str = '',
    min_price: float | None = None,
    max_price: float | None = None,
    matched_only: bool = False,
    new_only: bool = False,
    new_cutoff: dt.datetime | None = None,
    ownership: str = 'all',
    user_id: int | None = None,
    include_inactive: bool = False,
    sort: str = 'singles_first',
    page: int = 1,
    page_size: int = 48,
) -> tuple[list[ShopOffer], int]:
    """Query filtered, sorted, paginated ShopOffer rows for one shop."""
    if min_price is not None and max_price is not None and min_price > max_price:
        raise ValueError('Minimum price must not exceed maximum price')

    if new_only and new_cutoff is None:
        return [], 0

    query = (
        db.query(ShopOffer)
        .outerjoin(Card, Card.id == ShopOffer.card_id)
        .outerjoin(Set, (Set.tcg_set_id == Card.set_id) & (Set.lang == Card.lang))
        .options(joinedload(ShopOffer.card).joinedload(Card.set_ref))
        .filter(ShopOffer.shop_id == shop_id)
    )
    if not include_inactive:
        query = query.filter(ShopOffer.is_active.is_(True))
    if new_only and new_cutoff is not None:
        query = query.filter(ShopOffer.is_active.is_(True), ShopOffer.first_seen_at >= new_cutoff)

    query, total = _apply_offer_filters_and_sort(
        query,
        category=category,
        q=q,
        set_name=set_name,
        rarity=rarity,
        condition=condition,
        language=language,
        min_price=min_price,
        max_price=max_price,
        matched_only=matched_only,
        ownership=ownership,
        user_id=user_id,
        sort=sort,
    )
    rows = query.offset((page - 1) * page_size).limit(page_size).all()
    return rows, total


def query_all_shop_offers(
    db: Session,
    *,
    category: str = 'all',
    q: str = '',
    set_name: str = '',
    rarity: str = '',
    condition: str = '',
    language: str = '',
    min_price: float | None = None,
    max_price: float | None = None,
    matched_only: bool = False,
    new_only: bool = False,
    ownership: str = 'all',
    user_id: int | None = None,
    public: bool = False,
    sort: str = 'price_asc',
    page: int = 1,
    page_size: int = 36,
) -> tuple[list[ShopOffer], int, dict[int, dt.datetime | None]]:
    """Query active offers across all visible non-hidden shops for side-by-side comparison."""
    if min_price is not None and max_price is not None and min_price > max_price:
        raise ValueError('Minimum price must not exceed maximum price')

    shops_query = db.query(Shop).filter(Shop.is_hidden.is_(False))
    if public:
        shops_query = shops_query.filter(Shop.is_public.is_(True))
    visible_shops = shops_query.all()
    cutoffs = {shop.id: shop_new_cutoff(shop) for shop in visible_shops}
    visible_ids = [shop.id for shop in visible_shops]
    if not visible_ids:
        return [], 0, cutoffs

    query = (
        db.query(ShopOffer)
        .join(Shop, Shop.id == ShopOffer.shop_id)
        .outerjoin(Card, Card.id == ShopOffer.card_id)
        .outerjoin(Set, (Set.tcg_set_id == Card.set_id) & (Set.lang == Card.lang))
        .options(joinedload(ShopOffer.shop), joinedload(ShopOffer.card).joinedload(Card.set_ref))
        .filter(ShopOffer.shop_id.in_(visible_ids), ShopOffer.is_active.is_(True))
    )
    if new_only:
        new_clauses = [
            and_(ShopOffer.shop_id == sid, ShopOffer.first_seen_at >= cutoff)
            for sid, cutoff in cutoffs.items()
            if cutoff is not None
        ]
        if not new_clauses:
            return [], 0, cutoffs
        query = query.filter(or_(*new_clauses))

    query, total = _apply_offer_filters_and_sort(
        query,
        category=category,
        q=q,
        set_name=set_name,
        rarity=rarity,
        condition=condition,
        language=language,
        min_price=min_price,
        max_price=max_price,
        matched_only=matched_only,
        ownership=ownership,
        user_id=user_id,
        sort=sort,
    )
    rows = query.offset((page - 1) * page_size).limit(page_size).all()
    return rows, total, cutoffs
