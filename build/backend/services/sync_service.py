import logging
import datetime
import math
import json
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Iterable, Mapping
from filelock import FileLock, Timeout as FileLockTimeout

from sqlalchemy.orm import Session, load_only
from sqlalchemy import func, or_, text, case
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert

from models import Card, Set, Setting, CollectionItem, WishlistItem, BinderCard, CardVariant, ChecklistEntry, PriceHistory, SyncLog, PortfolioSnapshot, CustomCardMatch, User, UserSetting
from services import pokemon_api, tcgcollector, telegram
from services.card_fallbacks import apply_cross_language_fallbacks, build_missing_language_cards_for_set
from services.card_metadata import enrich_missing_card_metadata
from services.card_numbers import candidate_card_ids, number_matches_candidate
from services.card_upsert import upsert_card, upsert_card_batch
from services.card_visibility import card_pair_filter, get_configured_sync_languages, get_pinned_set_language_pairs, sync_set_filter
from services.digital_sets import digital_sets_enabled, refresh_digital_catalogue_flags
from services.card_values import effective_market_price, normalize_price_field
from services.portfolio_valuation import calculate_portfolio_valuation, portfolio_snapshot_fields
from services.price_utils import PRICE_FIELDS, has_valid_price, is_valid_price
from services.tcgdex_languages import with_lang_suffix
from services.tcgdex_variants import detailed_variant_price, parse_detailed_variants

logger = logging.getLogger(__name__)

MIN_PRICE_CARDS_PER_SYNC = 1000
MAX_PRICE_CARDS_PER_SYNC = 5000  # TCGdex has no published rate limit; keep a hard safety cap.
MAX_METADATA_CARDS_PER_FULL_SYNC = 2000
PRICE_SYNC_COLLECTION_FRACTION = 0.75
MISSING_PRICE_SYNC_RATIO = 0.7
NO_PRICE_RETRY_COOLDOWN = datetime.timedelta(hours=24)
PRICE_SYNC_DB_CHUNK_SIZE = 400  # Stay below SQLite's common 999-parameter limit.
PRICE_HISTORY_UPSERT_CHUNK_SIZE = 100  # Seven bound values per row; safe for older SQLite builds.
PRICE_HISTORY_ADVISORY_LOCK_ID = 0x506F6B6550726963  # "PokePric" as a signed 64-bit int.
COMPLETE_SET_CARD_REFRESH_LIMIT = 25


def _user_price_field(db: Session, user_id: int | None) -> str:
    if user_id is None:
        return "price_trend"
    row = db.query(UserSetting).filter(
        UserSetting.user_id == user_id,
        UserSetting.key == "price_primary",
    ).first()
    return normalize_price_field(row.value if row else "price_trend")


def _has_any_price(card: Card | Mapping[str, Any]) -> bool:
    if isinstance(card, Card):
        from sqlalchemy.orm import object_session
        from services.pricecharting_prices import enabled, has_price
        db = object_session(card)
        if db is not None and enabled(db):
            return has_price(db, card)
    if has_valid_price(card):
        return True
    raw = card.get("variants_detailed") if isinstance(card, Mapping) else getattr(card, "variants_detailed", None)
    for entry in parse_detailed_variants(raw) or []:
        if detailed_variant_price(entry["definition"], entry["pricing"]) is not None:
            return True
        quote = (entry["pricing"] or {}).get("tcgplayer") or {}
        if quote.get("unit") == "USD" and any(is_valid_price(quote.get(field)) for field in ("marketPrice", "midPrice", "lowPrice")):
            return True
    return False


def _price_debug_snapshot(data) -> dict:
    """Small price summary for debug logs without dumping full card payloads."""
    if not data:
        return {}
    return {
        field: value
        for field in PRICE_FIELDS
        if (value := (data.get(field) if isinstance(data, dict) else getattr(data, field, None))) is not None
    }


def _as_utc_naive(value: datetime.datetime | None) -> datetime.datetime:
    if value is None:
        return datetime.datetime.min
    if value.tzinfo is not None and value.utcoffset() is not None:
        return value.astimezone(datetime.timezone.utc).replace(tzinfo=None)
    return value


def _chunks(values, size: int):
    values = list(values)
    for index in range(0, len(values), size):
        yield values[index:index + size]


def _price_sync_collection_size(db: Session) -> int:
    """Return the tracked collection size used to scale the price sync cap."""
    collection_quantity = db.query(func.coalesce(func.sum(CollectionItem.quantity), 0)).scalar() or 0
    wishlist_count = db.query(func.count(WishlistItem.id)).scalar() or 0
    binder_card_count = db.query(func.count(BinderCard.id)).scalar() or 0
    checklist_count = db.query(func.count(ChecklistEntry.id)).scalar() or 0
    return int(collection_quantity) + int(wishlist_count) + int(binder_card_count) + int(checklist_count)


def _price_sync_limit(db: Session) -> int:
    collection_size = _price_sync_collection_size(db)
    scaled_limit = math.ceil(collection_size * PRICE_SYNC_COLLECTION_FRACTION)
    return min(MAX_PRICE_CARDS_PER_SYNC, max(MIN_PRICE_CARDS_PER_SYNC, scaled_limit))


def _metadata_enrichment_limit(db: Session) -> int:
    return min(MAX_METADATA_CARDS_PER_FULL_SYNC, _price_sync_limit(db))


def _empty_price_sync_plan(sync_limit: int) -> dict:
    return {
        "ids": [],
        "sync_limit": sync_limit,
        "total_syncable": 0,
        "selected_missing": 0,
        "selected_priced": 0,
        "eligible_missing": 0,
        "cooldown_missing": 0,
        "priced": 0,
        "deferred": 0,
        "deferred_ids": [],
    }


def _price_sync_plan(
    db: Session,
    *,
    now: datetime.datetime | None = None,
    force: bool = False,
    include_pinned_sets: bool = False,
    provider_prefix: str | None = None,
) -> dict:
    """Return selected card IDs with a fair price-sync split.

    By default, the queue covers exact collection/wishlist/binder cards. Full
    catalogue sync can also include every cached card in pinned localized sets
    so deselected-but-tracked set/language pairs continue to receive prices for
    the whole set, not just the card that created the pin.

    The old implementation converted collection and wishlist IDs through a
    Python set and then sliced the first 500 entries. Set iteration order is not
    stable, so larger collections could leave some cards unsynced forever by
    accident.

    The queue now scales with collection size, reserves capacity for both
    missing-price and already-priced cards, and cools down no-price retries so
    permanently unpriced upstream cards cannot monopolize every run.
    """
    now = now or datetime.datetime.utcnow()
    no_price_retry_before = now - NO_PRICE_RETRY_COOLDOWN
    latest_activity: dict[str, datetime.datetime] = {}
    include_digital = digital_sets_enabled(db)

    collection_rows = db.query(
        CollectionItem.card_id,
        func.max(CollectionItem.added_at),
    ).group_by(CollectionItem.card_id).all()
    wishlist_rows = db.query(
        WishlistItem.card_id,
        func.max(WishlistItem.created_at),
    ).group_by(WishlistItem.card_id).all()
    binder_rows = db.query(
        BinderCard.card_id,
        func.max(BinderCard.added_at),
    ).group_by(BinderCard.card_id).all()
    checklist_rows = db.query(
        CardVariant.card_id,
        func.max(ChecklistEntry.added_at),
    ).join(ChecklistEntry, ChecklistEntry.variant_id == CardVariant.id).group_by(CardVariant.card_id).all()

    for card_id, seen_at in [*collection_rows, *wishlist_rows, *binder_rows, *checklist_rows]:
        if not card_id:
            continue
        normalized_seen_at = _as_utc_naive(seen_at)
        if card_id not in latest_activity or normalized_seen_at > latest_activity[card_id]:
            latest_activity[card_id] = normalized_seen_at

    if include_pinned_sets:
        pinned_pairs = get_pinned_set_language_pairs(db)
        if pinned_pairs:
            pinned_card_query = db.query(Card.id).filter(
                card_pair_filter(pinned_pairs),
                Card.is_custom == False,
            )
            if not include_digital:
                pinned_card_query = pinned_card_query.filter(Card.is_digital == False)
            pinned_card_ids = [card_id for (card_id,) in pinned_card_query.all()]
            for card_id in pinned_card_ids:
                latest_activity.setdefault(card_id, datetime.datetime.min)

    if not latest_activity:
        return _empty_price_sync_plan(_price_sync_limit(db))

    from services.pricecharting_prices import enabled as pricecharting_enabled
    pc_mode = pricecharting_enabled(db)
    pc_attempted = set()
    if pc_mode:
        prefix = "pc_price_attempt:"
        for ids in _chunks(latest_activity.keys(), PRICE_SYNC_DB_CHUNK_SIZE):
            pc_attempted.update(key[len(prefix):] for (key,) in db.query(Setting.key).filter(Setting.key.in_([prefix + card_id for card_id in ids])))

    def last_attempt(card):
        return datetime.datetime.min if pc_mode and card.id not in pc_attempted else _as_utc_naive(card.last_price_sync_attempt_at)

    syncable_cards = []
    price_columns = [getattr(Card, field) for field in PRICE_FIELDS]
    for card_id_chunk in _chunks(latest_activity.keys(), PRICE_SYNC_DB_CHUNK_SIZE):
        cards = db.query(Card).options(
            load_only(
                Card.id,
                Card.updated_at,
                Card.last_price_sync_attempt_at,
                Card.last_price_sync_success_at,
                Card.is_custom,
                Card.is_digital,
                Card.tcg_card_id,
                Card.variants_detailed,
                *price_columns,
            )
        ).filter(Card.id.in_(card_id_chunk)).all()
        syncable_cards.extend(
            card for card in cards
            if not getattr(card, "is_custom", False) and getattr(card, "tcg_card_id", None)
            and (not provider_prefix or card.tcg_card_id.startswith(provider_prefix))
            and (include_digital or not getattr(card, "is_digital", False))
            and (force or pc_mode and card.id not in pc_attempted or _as_utc_naive(card.last_price_sync_success_at) <= now - datetime.timedelta(minutes=1))
        )

    sync_limit = _price_sync_limit(db)
    missing_limit = math.ceil(sync_limit * MISSING_PRICE_SYNC_RATIO)
    priced_limit = sync_limit - missing_limit

    missing_cards = []
    missing_cooldown_cards = []
    priced_cards = []

    for card in syncable_cards:
        attempted = last_attempt(card)
        if _has_any_price(card):
            priced_cards.append(card)
        elif force or attempted == datetime.datetime.min or attempted <= no_price_retry_before:
            missing_cards.append(card)
        else:
            missing_cooldown_cards.append(card)

    def missing_sort_key(card: Card):
        attempted = last_attempt(card)
        activity = latest_activity.get(card.id) or datetime.datetime.min
        # Never-attempted and oldest-attempted missing-price cards first. If
        # that ties, prefer recently added collection/wishlist/binder cards so new
        # no-price reports are picked up.
        return (
            attempted,
            datetime.datetime.max - activity,
            card.id,
        )

    def priced_sort_key(card: Card):
        # Already-priced cards rotate by oldest explicit price-sync attempt. For
        # rows from before this field existed, fall back to general updated_at.
        attempted = last_attempt(card)
        if attempted == datetime.datetime.min:
            attempted = _as_utc_naive(card.updated_at)
        return (attempted, card.id)

    missing_cards = sorted(missing_cards, key=missing_sort_key)
    priced_cards = sorted(priced_cards, key=priced_sort_key)

    if force:
        selected_missing = missing_cards
        selected_priced = priced_cards
        sync_limit = len(selected_missing) + len(selected_priced)
    else:
        selected_missing = missing_cards[:missing_limit]
        selected_priced = priced_cards[:priced_limit]

    remaining_capacity = sync_limit - len(selected_missing) - len(selected_priced)
    if remaining_capacity > 0:
        if len(selected_missing) < missing_limit:
            selected_priced.extend(priced_cards[priced_limit:priced_limit + remaining_capacity])
        elif len(selected_priced) < priced_limit:
            selected_missing.extend(missing_cards[missing_limit:missing_limit + remaining_capacity])

    selected_cards = [*selected_missing, *selected_priced]
    selected_ids = [card.id for card in selected_cards]
    deferred_count = max(0, len(missing_cards) + len(priced_cards) - len(selected_cards))

    if missing_cards:
        logger.debug(
            "Price sync queue: %s missing-price cards are eligible; first missing-price ids=%s",
            len(missing_cards),
            [card.id for card in missing_cards[:25]],
        )
    if missing_cooldown_cards:
        logger.debug(
            "Price sync queue: %s missing-price cards are on retry cooldown; first cooldown ids=%s",
            len(missing_cooldown_cards),
            [card.id for card in missing_cooldown_cards[:25]],
        )

    return {
        "ids": selected_ids,
        "sync_limit": sync_limit,
        "total_syncable": len(syncable_cards),
        "selected_missing": len(selected_missing),
        "selected_priced": len(selected_priced),
        "eligible_missing": len(missing_cards),
        "cooldown_missing": len(missing_cooldown_cards),
        "priced": len(priced_cards),
        "deferred": deferred_count,
        "deferred_ids": [card.id for card in [*missing_cards[len(selected_missing):], *priced_cards[len(selected_priced):]][:25]],
    }


def _mark_price_sync_attempt(card_data: dict, attempted_at: datetime.datetime) -> dict:
    """Stamp parsed card data with price-sync attempt/success metadata."""
    card_data["last_price_sync_attempt_at"] = attempted_at
    if _has_any_price(card_data):
        card_data["last_price_sync_success_at"] = attempted_at
    return card_data


def _get_tcgdex_sync_languages(db: Session) -> list[str]:
    """Get normalized TCGdex sync languages from settings."""
    return get_configured_sync_languages(db)


def _ensure_pinned_set_rows(db: Session, pinned_pairs: set[tuple[str, str]]) -> int:
    """Ensure tracked inactive-language set rows exist and refresh metadata.

    Full catalogue sync only fetches the global set list for enabled languages.
    If a tracked card pins a disabled language/set pair, keep that set row alive
    and reasonably fresh so the card's set page remains reachable.
    """
    updated = 0
    for tcg_id, set_lang in sorted(pinned_pairs):
        existing = db.query(Set).filter(
            Set.lang == set_lang,
            or_(Set.tcg_set_id == tcg_id, Set.id == tcg_id, Set.id == with_lang_suffix(tcg_id, set_lang)),
        ).first()
        try:
            detail = pokemon_api.get_set_detail(tcg_id, lang=set_lang)
        except Exception as exc:
            logger.debug("Failed to refresh pinned set %s_%s: %s", tcg_id, set_lang, exc)
            detail = None

        if detail:
            parsed = pokemon_api.parse_set_for_db(detail)
            parsed["id"] = with_lang_suffix(tcg_id, set_lang)
            parsed["tcg_set_id"] = tcg_id
            parsed["lang"] = set_lang
            upsert_set(db, parsed)
            updated += 1
        elif not existing:
            db.add(Set(
                id=with_lang_suffix(tcg_id, set_lang),
                tcg_set_id=tcg_id,
                name=tcg_id,
                total=0,
                lang=set_lang,
            ))
            updated += 1
    if updated:
        db.commit()
    return updated


def upsert_set(db: Session, set_data: dict):
    """Insert or update a set in the database."""
    existing = db.query(Set).filter(Set.id == set_data["id"]).first()
    if existing:
        for key, value in set_data.items():
            if key != "id" and value is not None:
                if key == "printed_total" and not value:
                    continue
                setattr(existing, key, value)
    else:
        existing = Set(**set_data, is_new=True)
        db.add(existing)
    return existing


def _parse_unique_sync_sets(sets_data: list[dict]) -> tuple[list[dict], int]:
    """Parse and dedupe fetched set rows by DB key before adding them to a session."""
    parsed_by_id: dict[str, dict] = {}
    duplicate_count = 0
    for set_data in sets_data:
        parsed = pokemon_api.parse_set_for_db(set_data)
        parsed["lang"] = set_data.get("_lang", "en")
        if parsed["id"] in parsed_by_id:
            duplicate_count += 1
        parsed_by_id[parsed["id"]] = parsed
    return list(parsed_by_id.values()), duplicate_count


def _build_set_card_list_cache(sets_data: list[dict]) -> dict[tuple[str, str], list[dict]]:
    """Keep card lists already fetched with set details for the card sync pass."""
    cache: dict[tuple[str, str], list[dict]] = {}
    for set_data in sets_data:
        tcg_id = set_data.get("id")
        cards = set_data.get("cards")
        if not tcg_id or not isinstance(cards, list):
            continue
        cache[(tcg_id, set_data.get("_lang", "en"))] = cards
    return cache


def _get_set_cards_for_sync(
    tcg_id: str,
    set_lang: str,
    card_list_cache: dict[tuple[str, str], list[dict]],
) -> list[dict]:
    cached_cards = card_list_cache.get((tcg_id, set_lang))
    if cached_cards is not None:
        return cached_cards
    set_detail = pokemon_api.get_set_cards(tcg_id, lang=set_lang)
    cards_data = set_detail.get("cards", [])
    return cards_data if isinstance(cards_data, list) else []


def _sync_set_card_catalogue(
    db: Session,
    sets_to_sync: list[Set],
    *,
    card_list_cache: dict[tuple[str, str], list[dict]],
    complete_set_refresh_limit: int = COMPLETE_SET_CARD_REFRESH_LIMIT,
    force: bool = False,
    progress=None,
) -> dict:
    """Refresh incomplete/fallback set card lists plus a bounded complete-set batch."""
    result = {
        "sets_refreshed": 0,
        "complete_sets_refreshed": 0,
        "complete_sets_skipped": 0,
        "image_card_ids": [],
    }
    complete_refresh_remaining = max(0, complete_set_refresh_limit)
    from services.catalogue_membership import prize_pack_name
    prize_sets = {row.tcg_set_id or row.id for row in sets_to_sync if prize_pack_name(row.name)}
    # Legacy imports assigned reused IDs to a Prize Pack. Refresh those source
    # lists once even if their manifests are complete, so normal sync repairs it.
    prize_repairs = {source for source, in db.query(Card.set_id).join(CardVariant).filter(
        Card.set_id.in_(prize_sets), CardVariant.is_custom.is_(False), ~CardVariant.name.startswith('Play!', autoescape=True)).distinct()} if prize_sets else set()
    counts = {(set_id, lang): (count, fallback) for set_id, lang, count, fallback in db.query(
        Card.set_id, Card.lang, func.count(Card.id), func.max(case((or_(Card.data_source_lang.isnot(None), Card.image_source_lang.isnot(None), Card.price_source_lang.isnot(None)), 1), else_=0)),
    ).group_by(Card.set_id, Card.lang)}
    manifests = {row.key: row for row in db.query(Setting).filter(Setting.key.startswith("sync_manifest:"))}
    known_ids = {row[0] for row in db.query(Card.id)} if manifests else set()

    for set_index, set_obj in enumerate(sets_to_sync):
        if progress:
            progress(phase="catalogue", current=set_index, total=len(sets_to_sync), message=f"Checking {set_obj.name}")
        tcg_id = set_obj.tcg_set_id or set_obj.id
        set_lang = set_obj.lang or "en"
        set_log_id = set_obj.id
        existing_card_count, has_fallback_cards = counts.get((tcg_id, set_lang), (0, False))
        set_total = set_obj.total or 0
        manifest_key = f"sync_manifest:{set_obj.id}"
        manifest = manifests.get(manifest_key)
        manifest_complete = False
        if manifest:
            try:
                saved_ids = json.loads(manifest.value)
                manifest_complete = bool(saved_ids) and len(saved_ids) >= set_total and set(saved_ids) <= known_ids
            except (ValueError, TypeError):
                pass
        is_complete_native_set = (
            (existing_card_count >= set_total
            and existing_card_count > 0
            and not has_fallback_cards) or manifest_complete
        )
        if is_complete_native_set and not force and tcg_id not in prize_repairs:
            if complete_refresh_remaining <= 0:
                result["complete_sets_skipped"] += 1
                continue
            complete_refresh_remaining -= 1
            result["complete_sets_refreshed"] += 1

        try:
            cards_data = _get_set_cards_for_sync(tcg_id, set_lang, card_list_cache)
            # Update set total if needed
            if cards_data and not set_obj.total:
                set_obj.total = len(cards_data)
                set_total = len(cards_data)

            native_card_ids: set[str] = set()
            native_rows = []
            for card_data in cards_data:
                parsed = pokemon_api.parse_card_for_db(
                    card_data,
                    default_set_id=tcg_id,
                    lang=set_lang,
                )
                from services.pricecharting_prices import enabled as pricecharting_enabled
                if not pricecharting_enabled(db) and tcg_id.startswith("tcgc") and "pricing" in card_data:
                    parsed["last_price_sync_attempt_at"] = datetime.datetime.utcnow()
                    if _has_any_price(parsed):
                        parsed["last_price_sync_success_at"] = parsed["last_price_sync_attempt_at"]
                if not tcg_id.startswith("tcgc"):
                    parsed = apply_cross_language_fallbacks(db, parsed)
                card_id = parsed["id"]
                if card_id in native_card_ids:
                    logger.warning(
                        "Skipping duplicate native card %s while syncing set %s",
                        card_id,
                        set_log_id,
                    )
                    continue
                native_rows.append(parsed)
                native_card_ids.add(card_id)

            image_ids = [row["id"] for row in native_rows if row["id"] not in known_ids and (row.get("images_small") or row.get("images_large"))]
            upsert_card_batch(db, native_rows)

            # SessionLocal uses autoflush=False. Make native rows visible to the
            # missing-language fallback query before it decides which IDs to add.
            db.flush()

            if set_total and len(native_card_ids) < set_total:
                if _db_dialect_name(db) == "sqlite":
                    db.commit()
                fallback_cards = build_missing_language_cards_for_set(
                    db,
                    tcg_id,
                    set_lang,
                    expected_total=set_total,
                )
                fallback_card_ids: set[str] = set()
                for parsed in fallback_cards:
                    card_id = parsed["id"]
                    if card_id in native_card_ids:
                        logger.warning(
                            "Skipping fallback card %s because a native card "
                            "is already queued for set %s",
                            card_id,
                            set_log_id,
                        )
                        continue
                    if card_id in fallback_card_ids:
                        logger.warning(
                            "Skipping duplicate fallback card %s while syncing set %s",
                            card_id,
                            set_log_id,
                        )
                        continue
                    upsert_card(db, parsed, partial=True)
                    fallback_card_ids.add(card_id)

            set_obj.updated_at = datetime.datetime.utcnow()
            if tcg_id.startswith("tcgc"):
                if manifest:
                    manifest.value = json.dumps(sorted(native_card_ids))
                else:
                    manifest = Setting(key=manifest_key, value=json.dumps(sorted(native_card_ids)))
                    db.add(manifest)
                    manifests[manifest_key] = manifest
                known_ids.update(native_card_ids)
            result["sets_refreshed"] += 1
            db.commit()
            result["image_card_ids"].extend(image_ids)
        except tcgcollector.CollectorUnavailable:
            db.rollback()
            raise
        except Exception as exc:
            db.rollback()
            if tcg_id.startswith("tcgc"):
                raise
            logger.warning(
                "Failed to sync cards for set %s: %s",
                set_log_id,
                exc,
            )
            try:
                fallback_cards = build_missing_language_cards_for_set(
                    db,
                    tcg_id,
                    set_lang,
                    expected_total=set_total,
                )
                if fallback_cards:
                    fallback_card_ids: set[str] = set()
                    for parsed in fallback_cards:
                        card_id = parsed["id"]
                        if card_id in fallback_card_ids:
                            logger.warning(
                                "Skipping duplicate fallback card %s while recovering set %s",
                                card_id,
                                set_log_id,
                            )
                            continue
                        upsert_card(db, parsed, partial=True)
                        fallback_card_ids.add(card_id)
                    set_obj.updated_at = datetime.datetime.utcnow()
                    result["sets_refreshed"] += 1
                    db.commit()
            except Exception as fallback_exc:
                db.rollback()
                logger.warning(
                    "Failed to create fallback cards for set %s: %s",
                    set_log_id,
                    fallback_exc,
                )

    if prize_sets and result['sets_refreshed']:
        db.commit()
        from services.prize_collection_repair import repair_prize_collections
        result['prize_collection_repair'] = repair_prize_collections(db.get_bind())
        db.expire_all()
    return result


def _sets_for_card_catalogue_sync(db: Session) -> list[Set]:
    """Return syncable sets oldest-first so complete-set refreshes rotate."""
    return db.query(Set).filter(sync_set_filter(db)).order_by(Set.updated_at.asc(), Set.id.asc()).all()


def record_price_history_batch(
    db: Session,
    cards: Iterable[Card],
    *,
    recorded_on: datetime.date | None = None,
) -> int:
    """Upsert one daily price-history row per card near the sync commit.

    Full and price syncs may overlap. Buffering their history rows until all
    network work is complete avoids holding database locks throughout the
    long-running sync. PostgreSQL serializes only this short final write phase;
    sorted batches provide a deterministic lock order on every database, while
    ON CONFLICT handles rows committed by an earlier sync.
    """
    cards_by_id = {
        card.id: card
        for card in cards
        if card is not None and card.id
    }
    if not cards_by_id:
        return 0

    recorded_on = recorded_on or datetime.date.today()
    rows = [
        {
            "card_id": card_id,
            "date": recorded_on,
            "price_low": card.price_low,
            "price_mid": card.price_mid,
            "price_high": card.price_high,
            "price_market": card.price_market,
            "price_trend": card.price_trend,
        }
        for card_id, card in sorted(cards_by_id.items())
    ]
    from services.pricecharting_prices import enabled
    if enabled(db):
        from services.catalogue_prices import PricingContext
        pricing = PricingContext(db, currency="EUR")
        rows = [{"card_id": card_id, "date": recorded_on, **dict.fromkeys(("price_low", "price_mid", "price_high", "price_market", "price_trend"), quote["amount"])}
                for card_id, card in sorted(cards_by_id.items()) if (quote := pricing.card(card)) and quote["amount"] is not None]

    if _db_dialect_name(db) == "postgresql":
        db.execute(
            text("SELECT pg_advisory_xact_lock(:lock_id)"),
            {"lock_id": PRICE_HISTORY_ADVISORY_LOCK_ID},
        )

    # Keep card inserts/updates ahead of their history rows for FK safety. The
    # application session disables autoflush, so make that ordering explicit.
    db.flush()
    insert_fn = pg_insert if _db_dialect_name(db) == "postgresql" else sqlite_insert
    for row_chunk in _chunks(rows, PRICE_HISTORY_UPSERT_CHUNK_SIZE):
        stmt = insert_fn(PriceHistory).values(row_chunk).on_conflict_do_nothing(
            index_elements=["card_id", "date"]
        )
        db.execute(stmt)
    return len(rows)


def check_wishlist_alerts(db: Session, updated_card_ids: list):
    """Check wishlist items for price alerts and send Telegram notifications."""
    if not updated_card_ids:
        return

    wishlist_items = db.query(WishlistItem).join(Card).filter(
        WishlistItem.card_id.in_(updated_card_ids)
    ).all()

    now = datetime.datetime.utcnow()
    yesterday = now - datetime.timedelta(hours=23)

    for item in wishlist_items:
        card = item.card
        price_field = _user_price_field(db, item.user_id)
        current_price = effective_market_price(card, price_field=price_field)
        if not card or current_price is None:
            continue

        # Don't spam - max once per 23 hours
        if item.notified_at and item.notified_at > yesterday:
            continue

        triggered = False
        alert_type = None

        if item.price_alert_above and current_price >= item.price_alert_above:
            triggered = True
            alert_type = "above"
        elif item.price_alert_below and current_price <= item.price_alert_below:
            triggered = True
            alert_type = "below"

        if triggered:
            threshold = item.price_alert_above if alert_type == "above" else item.price_alert_below
            telegram.send_price_alert(
                card.name, current_price, threshold, alert_type, db=db, user_id=item.user_id
            )
            item.notified_at = now

    db.commit()


def take_portfolio_snapshot(db: Session, user_id: int | None = None):
    """Insert one or more portfolio snapshots with the current UTC timestamp."""
    now = datetime.datetime.utcnow()

    if user_id is None:
        user_ids = [row.id for row in db.query(User.id).all()]
    else:
        user_ids = [user_id]

    for scoped_user_id in user_ids:
        price_field = _user_price_field(db, scoped_user_id)
        valuation = calculate_portfolio_valuation(db, scoped_user_id, price_field)

        snapshot = PortfolioSnapshot(
            date=now,
            user_id=scoped_user_id,
            **portfolio_snapshot_fields(valuation),
        )
        db.add(snapshot)
    db.commit()


def check_custom_card_matches(db: Session):
    """Check if any custom cards now have an equivalent card available via the TCGdex API.

    For each custom card that has both set_id and number:
    - Tries a bounded set of literal, padded, and unpadded TCGdex card ids.
    - Confirms the returned localId matches the custom card number.
    - If found and not already matched (pending/migrated), creates a CustomCardMatch
      and sends a Telegram notification.
    """
    custom_cards = db.query(Card).filter(
        Card.is_custom == True,
        Card.custom_owner_id.isnot(None),
    ).all()
    if not custom_cards:
        return

    logger.info(f"Checking {len(custom_cards)} custom cards for API matches...")

    for card in custom_cards:
        if not card.set_id or not card.number:
            continue

        # Skip if already has a pending or migrated match
        existing_match = db.query(CustomCardMatch).filter(
            CustomCardMatch.custom_card_id == card.id,
            CustomCardMatch.status.in_(["pending", "migrated"]),
        ).first()
        if existing_match:
            continue

        card_lang = card.lang or "en"
        # The number as entered is often not the number TCGdex stores, and the
        # padding is inconsistent between sets: me02 #12 is me02-012 upstream
        # while base1 #4 is base1-4, so building the id verbatim misses either
        # way. A number still carrying its set total ("001/093") missed too.
        try:
            api_card = None
            api_card_id = None
            for candidate in candidate_card_ids(card.set_id, card.number):
                found = pokemon_api.get_card(candidate, lang=card_lang)
                # Confirm rather than trust: "74a" must not be satisfied by the
                # card numbered "74", which is a different, real card.
                if not found:
                    continue
                # Confirm only when the catalogue says which number it holds.
                # An absent localId is not a contradiction: the id we asked for
                # is itself the constraint, and some payloads omit the field.
                local_id = found.get("localId")
                if local_id is not None and not number_matches_candidate(card.number, local_id):
                    continue
                api_card, api_card_id = found, candidate
                break
            if api_card:
                match = CustomCardMatch(
                    custom_card_id=card.id,
                    api_card_id=api_card_id,
                    matched_at=datetime.datetime.utcnow(),
                    status="pending",
                )
                db.add(match)
                db.commit()

                set_name = card.set_id
                telegram.send_message(
                    f"🔄 Card '<b>{card.name}</b>' ({set_name} #{card.number}) is now available in the catalogue! "
                    f"Open the app to migrate the card data.",
                    db=db,
                    user_id=card.custom_owner_id,
                )
                logger.info(f"API match found for custom card '{card.id}' → '{api_card_id}'")
        except Exception as e:
            logger.warning(f"Failed to check API match for custom card {card.id}: {e}")


# A full sync takes ~20 min. A "running" full-sync row older than this is
# treated as orphaned (left by a crash or container restart) so a stale row can
# never block future syncs forever.
FULL_SYNC_STALE_AFTER = datetime.timedelta(minutes=60)
FULL_SYNC_ADVISORY_LOCK_ID = 0x506F6B6546756C6C  # "PokeFull" as a signed 64-bit int.
FULL_SYNC_INTERRUPTED = "The previous full sync was interrupted before it finished."


def _full_sync_in_progress(db: Session) -> bool:
    """True if another full sync is actively running.

    Guards against two overlapping full syncs racing and colliding on card
    primary keys. Works across processes and callers (scheduler, API, manual)
    because it checks the shared sync_log table rather than an in-process flag.
    """
    cutoff = datetime.datetime.utcnow() - FULL_SYNC_STALE_AFTER
    return db.query(SyncLog.id).filter(
        SyncLog.sync_type == "full",
        SyncLog.status == "running",
        SyncLog.started_at >= cutoff,
    ).first() is not None


def _db_dialect_name(db: Session) -> str | None:
    bind = db.get_bind()
    dialect = getattr(bind, "dialect", None)
    return getattr(dialect, "name", None)


def _full_sync_file_lock_path(db: Session) -> Path | None:
    if _db_dialect_name(db) != "sqlite":
        return None
    database = db.get_bind().url.database
    if database in {None, "", ":memory:"}:
        return None
    return Path(database).resolve().with_suffix(".full-sync.lock")


@contextmanager
def _full_sync_lock(db: Session):
    """Yield True only when this process owns the full-sync lock.

    PostgreSQL advisory locks are atomic across connections and processes. Keep
    the lock on a dedicated connection because perform_full_sync intentionally
    commits throughout a long-running sync, which would release a transaction
    lock or return a session-level lock to the pool too early.
    """
    path = _full_sync_file_lock_path(db)
    if path is not None:
        lock = FileLock(path)
        try:
            lock.acquire(timeout=0)
        except FileLockTimeout:
            yield False
            return
        try:
            yield True
        finally:
            lock.release()
        return
    if _db_dialect_name(db) != "postgresql":
        yield not _full_sync_in_progress(db)
        return

    bind = db.get_bind()
    lock_conn = bind.connect()
    acquired = False
    try:
        acquired = bool(lock_conn.execute(
            text("SELECT pg_try_advisory_lock(:lock_id)"),
            {"lock_id": FULL_SYNC_ADVISORY_LOCK_ID},
        ).scalar())
        yield acquired
    finally:
        if acquired:
            unlocked = False
            try:
                unlocked = bool(lock_conn.execute(
                    text("SELECT pg_advisory_unlock(:lock_id)"),
                    {"lock_id": FULL_SYNC_ADVISORY_LOCK_ID},
                ).scalar())
                if not unlocked:
                    logger.warning("Full sync advisory lock was not held at release time")
            except Exception:
                logger.exception("Failed to release full sync advisory lock")
            if not unlocked:
                lock_conn.invalidate()
        lock_conn.close()


def full_sync_is_running(db: Session) -> bool:
    if _full_sync_file_lock_path(db) is None:
        return _full_sync_in_progress(db)
    with _full_sync_lock(db) as lock_acquired:
        return not lock_acquired


def perform_full_sync(db: Session, *, force_catalogue=False, set_id=None, lang=None, progress=None, catalogue_only=False, sync_type="full") -> dict:
    """Perform a full sync cycle: sets + cards + prices."""
    with _full_sync_lock(db) as lock_acquired:
        if not lock_acquired:
            logger.info("Full sync skipped: another full sync is already running")
            return {"cards_updated": 0, "sets_updated": 0, "status": "skipped"}
        if _full_sync_file_lock_path(db) is not None:
            interrupted = db.query(SyncLog).filter(
                SyncLog.sync_type == "full", SyncLog.status == "running",
            ).update({
                SyncLog.status: "error",
                SyncLog.finished_at: datetime.datetime.utcnow(),
                SyncLog.error_message: FULL_SYNC_INTERRUPTED,
            })
            if interrupted:
                db.commit()
                logger.info("Recovered %s interrupted full sync record(s)", interrupted)
        options = {}
        if force_catalogue: options["force_catalogue"] = True
        if set_id: options["set_id"] = set_id
        if lang: options["lang"] = lang
        if progress: options["progress"] = progress
        if catalogue_only: options["catalogue_only"] = True
        if sync_type != "full": options["sync_type"] = sync_type
        return _perform_full_sync_locked(db, **options)


def _perform_full_sync_locked(db: Session, *, force_catalogue=False, set_id=None, lang=None, progress=None, catalogue_only=False, sync_type="full") -> dict:
    log = SyncLog(started_at=datetime.datetime.utcnow(), status="running", sync_type=sync_type)
    db.add(log)
    db.commit()

    cards_updated = 0
    sets_updated = 0
    updated_card_ids = []
    price_history_cards = []

    try:
        if progress:
            progress(phase="sets", current=0, total=0, message="Checking set releases and upcoming sets")
        if force_catalogue:
            tcgcollector._set_index.cache_clear()
        # 1. Sync all sets first
        sync_languages = [lang] if lang else _get_tcgdex_sync_languages(db)
        include_digital = digital_sets_enabled(db)
        flag_result = refresh_digital_catalogue_flags(db)
        db.commit()
        if flag_result["sets_marked"] or flag_result["cards_marked"]:
            logger.info(
                "Marked %s digital sets and %s digital cards before full sync",
                flag_result["sets_marked"],
                flag_result["cards_marked"],
            )
        pinned_set_pairs = get_pinned_set_language_pairs(db)
        logger.info("Syncing sets for languages: %s", ", ".join(sync_languages))
        sets_data = pokemon_api.get_all_sets(languages=sync_languages, include_digital=include_digital)
        set_card_list_cache = _build_set_card_list_cache(sets_data)
        parsed_sets, duplicate_sets = _parse_unique_sync_sets(sets_data)
        if duplicate_sets:
            logger.warning(
                "TCGdex returned %s duplicate set ids in the sync list; keeping the last row for each id",
                duplicate_sets,
            )
        known_set_ids = {s.id for s in db.query(Set.id).all()}

        for parsed in parsed_sets:
            is_new = parsed["id"] not in known_set_ids
            upsert_set(db, parsed)
            if is_new:
                # Mark as new
                s = db.query(Set).filter(Set.id == parsed["id"]).first()
                if s:
                    s.is_new = True
            sets_updated += 1

        db.commit()
        logger.info(f"Synced {sets_updated} sets")

        pinned_sets_updated = _ensure_pinned_set_rows(db, pinned_set_pairs)
        if pinned_sets_updated:
            logger.info("Refreshed %s pinned set-language rows", pinned_sets_updated)

        # 1b. Enrich sets that are missing release_date, logo or abbreviation
        #     Uses individual /sets/{id} calls (one-time cost ~140 calls on first sync)
        sets_needing_detail = db.query(Set).filter(
            Set.release_date == None,
            sync_set_filter(db),
        ).all()
        if sets_needing_detail:
            logger.info(f"Fetching detail for {len(sets_needing_detail)} sets missing release_date...")
            for s in sets_needing_detail:
                try:
                    # Use tcg_set_id for the TCGdex API call (not the composite DB key)
                    tcg_id = s.tcg_set_id or s.id
                    set_lang = s.lang or "en"
                    detail = pokemon_api.get_set_detail(tcg_id, lang=set_lang)
                    if detail:
                        parsed = pokemon_api.parse_set_for_db(detail)
                        for key, value in parsed.items():
                            if key not in ("id", "tcg_set_id") and value is not None:
                                if key == "printed_total" and not value:
                                    continue
                                setattr(s, key, value)
                except Exception as e:
                    logger.warning(f"Failed to fetch detail for set {s.id}: {e}")
            db.commit()
            logger.info("Set detail enrichment complete")

        # 2a. Sync all cards for all globally enabled languages plus any
        # disabled-language set that is pinned by collection, wishlist, or binder
        # cards. This keeps tracked localized sets complete without making the
        # entire disabled language visible again.
        sets_to_sync = [row for row in _sets_for_card_catalogue_sync(db) if (row.tcg_set_id or "").startswith("tcgc")]
        logger.info(
            "Syncing full card catalogue for %s sets (%s pinned set-language pairs)...",
            len(sets_to_sync),
            len(pinned_set_pairs),
        )
        if set_id:
            sets_to_sync = [row for row in sets_to_sync if row.id == set_id]
        if lang:
            sets_to_sync = [row for row in sets_to_sync if row.lang == lang]
        catalogue_result = _sync_set_card_catalogue(
            db,
            sets_to_sync,
            card_list_cache=set_card_list_cache,
            complete_set_refresh_limit=0, force=force_catalogue, progress=progress,
        )
        logger.info(
            "Full card catalogue sync complete: refreshed %s set card lists "
            "(%s complete-set refreshes, %s complete sets deferred by refresh limit)",
            catalogue_result["sets_refreshed"],
            catalogue_result["complete_sets_refreshed"],
            catalogue_result["complete_sets_skipped"],
        )

        # Missing details are handled by the coordinated background metadata job.

        if catalogue_only:
            log.sync_type = sync_type
            log.finished_at = datetime.datetime.utcnow()
            log.status = "success"
            log.sets_updated = sets_updated
            log.cards_updated = len(catalogue_result.get("image_card_ids", []))
            db.commit()
            return {"cards_updated": log.cards_updated, "sets_updated": sets_updated, "status": "success",
                    "image_card_ids": catalogue_result.get("image_card_ids", [])}

        # 3. Update prices for collection, wishlist, binder cards, and every
        # cached card in pinned disabled-language sets. Use the same fair dynamic
        # priority queue as the price-only sync so a full sync cannot keep
        # skipping cards when the per-run cap applies.
        price_plan = _price_sync_plan(db, force=False, include_pinned_sets=True, provider_prefix="tcgc")
        checked_this_run = {card_id for (card_id,) in db.query(Card.id).filter(Card.last_price_sync_attempt_at >= log.started_at)}
        selected_ids = [card_id for card_id in price_plan["ids"] if card_id not in checked_this_run]
        skipped_count = price_plan["deferred"]
        logger.info(
            "Full sync: updating prices for %s of %s collection/wishlist/binder/pinned-set cards "
            "(limit=%s, missing=%s/%s, priced=%s/%s, cooldown_no_price=%s)%s...",
            len(selected_ids),
            price_plan["total_syncable"],
            price_plan["sync_limit"],
            price_plan["selected_missing"],
            price_plan["eligible_missing"],
            price_plan["selected_priced"],
            price_plan["priced"],
            price_plan["cooldown_missing"],
            f" ({skipped_count} deferred)" if skipped_count else "",
        )

        if skipped_count:
            logger.debug("Full sync deferred price ids after cap: %s", price_plan["deferred_ids"])

        from services.batch_prices import update_prices
        price_updated_ids = update_prices(db, selected_ids, progress=progress)
        updated_card_ids.extend(price_updated_ids)
        cards_updated += len(price_updated_ids)
        db.commit()

        # 3. Check wishlist alerts
        check_wishlist_alerts(db, updated_card_ids)

        # 4. Take portfolio snapshot
        take_portfolio_snapshot(db)

        # 5. Check if any custom cards now have API equivalents
        try:
            check_custom_card_matches(db)
        except Exception as e:
            logger.warning(f"Custom card match check failed (non-fatal): {e}")

        # Update sync log
        log.finished_at = datetime.datetime.utcnow()
        log.cards_updated = cards_updated
        log.sets_updated = sets_updated
        log.status = "success"
        db.commit()

        logger.info(f"Full sync complete: {cards_updated} cards, {sets_updated} sets updated")
        return {"cards_updated": cards_updated, "sets_updated": sets_updated, "status": "success"}

    except (Exception, KeyboardInterrupt) as e:
        from services.sync_jobs import JobCancelled
        error = FULL_SYNC_INTERRUPTED if isinstance(e, KeyboardInterrupt) else str(e)
        logger.error("Full sync failed: %s", error)
        db.rollback()
        log.finished_at = datetime.datetime.utcnow()
        log.status = "cancelled" if isinstance(e, JobCancelled) else "error"
        log.error_message = error
        db.commit()
        raise


def perform_price_sync(db: Session, *, force: bool = False, set_id=None, lang=None, all_cards=False, checked_after=None, progress=None) -> dict:
    """Perform a price sync for collection, wishlist, and binder cards.

    The regular small sync uses the fair queue, cap, and no-price cooldown.
    A forced price sync refreshes all tracked cards and bypasses the no-price
    cooldown so manual Settings price syncs can repair previously zeroed prices.
    """
    log = SyncLog(started_at=datetime.datetime.utcnow(), status="running", sync_type="price")
    db.add(log)
    db.commit()

    cards_updated = 0
    updated_card_ids = []
    price_history_cards = []

    try:
        if set_id or lang or all_cards:
            from services.catalogue_sync import scoped_cards
            ids = [row[0] for row in scoped_cards(db, set_id=set_id, lang=lang).with_entities(Card.id).order_by(Card.id)]
            price_plan = {**_empty_price_sync_plan(len(ids)), "ids": ids, "total_syncable": len(ids)}
        else:
            price_plan = _price_sync_plan(db, force=force, provider_prefix="tcgc")
        selected_ids = price_plan["ids"]
        if checked_after:
            already_checked = {card_id for (card_id,) in db.query(Card.id).filter(Card.last_price_sync_attempt_at >= checked_after)}
            selected_ids = [card_id for card_id in selected_ids if card_id not in already_checked]
        skipped_count = price_plan["deferred"]
        logger.info(
            "%s price sync: updating prices for %s of %s collection/wishlist/binder cards "
            "(limit=%s, missing=%s/%s, priced=%s/%s, cooldown_no_price=%s)%s...",
            "Forced" if force else "Small",
            len(selected_ids),
            price_plan["total_syncable"],
            price_plan["sync_limit"],
            price_plan["selected_missing"],
            price_plan["eligible_missing"],
            price_plan["selected_priced"],
            price_plan["priced"],
            price_plan["cooldown_missing"],
            f" ({skipped_count} deferred)" if skipped_count else "",
        )

        if skipped_count:
            logger.debug("Price sync deferred ids after cap: %s", price_plan["deferred_ids"])

        from services.batch_prices import update_prices
        price_updated_ids = update_prices(db, selected_ids, progress=progress, refresh=force)
        updated_card_ids.extend(price_updated_ids)
        cards_updated += len(price_updated_ids)
        db.commit()

        # Check wishlist alerts
        check_wishlist_alerts(db, updated_card_ids)

        # Take portfolio snapshot
        take_portfolio_snapshot(db)

        # Update sync log
        log.finished_at = datetime.datetime.utcnow()
        log.cards_updated = cards_updated
        log.sets_updated = 0
        log.status = "success"
        db.commit()

        logger.info(f"Price sync complete: {cards_updated} cards updated")
        return {"cards_updated": cards_updated, "sets_updated": 0, "status": "success"}

    except Exception as e:
        logger.error(f"Price sync failed: {e}")
        from services.sync_jobs import JobCancelled
        db.rollback()
        log.finished_at = datetime.datetime.utcnow()
        log.status = "cancelled" if isinstance(e, JobCancelled) else "error"
        log.error_message = str(e)
        db.commit()
        raise


def perform_sync(db: Session) -> dict:
    """Alias for perform_full_sync (backward compatibility)."""
    return perform_full_sync(db)
