"""Card detail metadata enrichment shared by sync and search."""

from __future__ import annotations

import datetime
import logging
from typing import Iterable

from sqlalchemy import JSON, and_, case, func, not_, or_
from sqlalchemy.orm import Session

from models import Card, Set
from services import pokemon_api, tcgcollector
from services.card_fallbacks import apply_cross_language_fallbacks
from services.card_upsert import upsert_card
from services.card_categories import POKEMON_SUPERTYPE_VALUES

logger = logging.getLogger(__name__)

DEFAULT_METADATA_ENRICHMENT_PER_FULL_SYNC = 500
METADATA_ENRICHMENT_PER_SEARCH_PAGE = 20
METADATA_ENRICHMENT_COOLDOWN = datetime.timedelta(days=7)
METADATA_FULL_REFRESH_COOLDOWN = datetime.timedelta(days=30)
ELEMENTAL_SUPERTYPE_VALUES = (*POKEMON_SUPERTYPE_VALUES, "energy")
# Cards fetched before the Collector parser stored attack/ability effects were
# attempted without that data. Those attempts do not delay the one-time effect
# backfill, which still goes through the normal paced enrichment queue.
EFFECTS_PARSER_CUTOVER = datetime.datetime(2026, 12, 8)


def _json_value_missing(column):
    """Match both SQL NULL and legacy JSON literal null values.

    SQLAlchemy JSON/JSONB columns historically persisted Python ``None`` as
    JSON ``null`` unless ``none_as_null`` was enabled. ``IS NULL`` alone does
    not match those rows, so metadata backfills must handle both forms.
    """
    return or_(column.is_(None), column == JSON.NULL)


def _missing_collector_effects_condition():
    """Collector Pokemon cards with neither attacks nor Abilities stored yet."""
    return and_(
        Card.id.like('tcgc%'),
        func.lower(Card.supertype).in_(POKEMON_SUPERTYPE_VALUES),
        or_(_json_value_missing(Card.attacks), Card.attacks == []),
        or_(_json_value_missing(Card.abilities), Card.abilities == []),
    )


def _card_missing_collector_effects(card: Card) -> bool:
    return bool(
        card
        and (card.id or '').startswith('tcgc')
        and (card.supertype or '').casefold() in POKEMON_SUPERTYPE_VALUES
        and not card.attacks
        and not card.abilities
    )


def _metadata_missing_condition():
    return or_(
        _missing_collector_effects_condition(),
        Card.rarity.is_(None),
        Card.supertype.is_(None),
        Card.subtypes.is_(None),
        and_(Card.types.is_(None), func.lower(Card.supertype).in_(ELEMENTAL_SUPERTYPE_VALUES)),
        and_(
            or_(_json_value_missing(Card.dex_ids), _json_value_missing(Card.cardmarket_products)),
            func.lower(Card.supertype).in_(POKEMON_SUPERTYPE_VALUES),
        ),
    )

_ANY_METADATA_FIELDS = (
    "rarity",
    "types",
    "supertype",
    "subtypes",
    "hp",
    "artist",
    "stage",
    "trainer_type",
    "energy_type",
    "regulation_mark",
)

_KEY_METADATA_FIELDS = (
    "rarity",
    "supertype",
    "subtypes",
)


def _has_value(value) -> bool:
    if value is None:
        return False
    if isinstance(value, str):
        return bool(value.strip())
    if isinstance(value, (list, dict, tuple, set)):
        return bool(value)
    return True


def _card_missing_key_metadata(card: Card) -> bool:
    if not any(_has_value(getattr(card, field, None)) for field in _ANY_METADATA_FIELDS):
        return True
    if any(not _has_value(getattr(card, field, None)) for field in _KEY_METADATA_FIELDS):
        return True
    if _card_missing_collector_effects(card):
        return True
    supertype = (card.supertype or "").strip().casefold()
    if supertype in ELEMENTAL_SUPERTYPE_VALUES and not _has_value(card.types):
        return True
    if supertype in POKEMON_SUPERTYPE_VALUES and (
        card.dex_ids is None or card.cardmarket_products is None
    ):
        return True
    return False


def _as_utc_naive(value: datetime.datetime) -> datetime.datetime:
    if value.tzinfo is not None and value.utcoffset() is not None:
        return value.astimezone(datetime.timezone.utc).replace(tzinfo=None)
    return value


def _metadata_enrichment_attempt_is_due(
    card: Card,
    *,
    now: datetime.datetime | None = None,
    cooldown: datetime.timedelta = METADATA_ENRICHMENT_COOLDOWN,
) -> bool:
    attempted_at = card.last_metadata_enrichment_attempt_at
    if attempted_at is None:
        return True
    checked_at = _as_utc_naive(now or datetime.datetime.utcnow())
    if _card_missing_collector_effects(card) and _as_utc_naive(attempted_at) < EFFECTS_PARSER_CUTOVER:
        return True
    return checked_at - _as_utc_naive(attempted_at) >= cooldown


def card_needs_metadata_enrichment(card: Card, *, now: datetime.datetime | None = None) -> bool:
    """Return true for brief or partially populated rows missing important base metadata.

    Cards still missing fields but attempted within METADATA_ENRICHMENT_COOLDOWN
    are skipped. Metadata attempts use their own timestamp so catalogue, image,
    and price updates cannot postpone or prematurely trigger another attempt.
    """
    if not card or card.is_custom or not (card.tcg_card_id or card.id):
        return False
    if not _card_missing_key_metadata(card):
        return False
    return _metadata_enrichment_attempt_is_due(card, now=now)


def _card_detail_id(card: Card) -> str | None:
    if card.tcg_card_id:
        return card.tcg_card_id
    if not card.id:
        return None
    tcg_id, _lang = pokemon_api.strip_lang_suffix(card.id)
    return tcg_id


def _clear_missing_set_reference(db: Session, parsed: dict) -> None:
    set_id = parsed.get("set_id")
    if not set_id:
        return
    set_exists = db.query(Set.id).filter((Set.tcg_set_id == set_id) | (Set.id == set_id)).first()
    if not set_exists:
        parsed["set_id"] = None


def record_set_printed_total(db: Session, card_data: dict, lang: str) -> None:
    """Keep a card's printed denominator as set metadata for future image jobs."""
    info = card_data.get("set") or {}
    counts = info.get("cardCount") or {}
    total = counts.get("official")
    if isinstance(total, bool) or not isinstance(total, int) or not 1 <= total <= 99999 or not info.get("id"):
        return
    source_lang = card_data.get("_lang") or lang
    for row in db.query(Set).filter(or_(Set.tcg_set_id == info["id"], Set.id == info["id"]), Set.lang == source_lang):
        row.printed_total = total


def enrich_card_metadata(
    db: Session,
    card: Card,
    *,
    metadata_only: bool = False,
) -> Card | None:
    """Fetch full TCGdex detail and upsert metadata, optionally preserving price state."""
    detail_id = _card_detail_id(card)
    if not detail_id:
        return None
    card_lang = card.lang or "en"
    card_data = pokemon_api.get_card(detail_id, lang=card_lang)
    if not card_data:
        return None

    record_set_printed_total(db, card_data, card_lang)

    parsed = pokemon_api.parse_card_for_db(card_data, lang=card_lang)
    if metadata_only:
        parsed = apply_cross_language_fallbacks(db, parsed, price_enabled=False)
    else:
        parsed = apply_cross_language_fallbacks(db, parsed)
    _clear_missing_set_reference(db, parsed)
    return upsert_card(db, parsed, metadata_only=metadata_only)


def enrich_cards_metadata(
    db: Session,
    cards: Iterable[Card],
    *,
    limit: int,
    commit_every: int = 50,
    force: bool = False,
    ignore_cooldown: bool = False,
    metadata_only: bool = False,
    cooldown: datetime.timedelta = METADATA_ENRICHMENT_COOLDOWN,
) -> dict:
    """Enrich up to limit cards, atomically claiming each upstream attempt.

    ``force`` bypasses the generic missing-metadata predicate for specialized
    backfills. ``ignore_cooldown`` also bypasses the seven-day retry window,
    while an optimistic timestamp comparison still rejects stale concurrent
    claims. ``metadata_only`` refreshes catalogue fields without touching price
    values or price-sync attempt timestamps. ``commit_every`` remains accepted
    for compatibility; claims and results are committed per card so they are
    visible to concurrent workers.
    """
    del commit_every
    result = {
        "attempted": 0,
        "updated": 0,
        "missing": 0,
        "failed": 0,
        "deferred": 0,
        "ids": [],
    }
    selected: list[tuple[str, datetime.datetime | None]] = []
    for card in cards:
        if len(selected) >= limit:
            break
        if not card or card.is_custom or not (card.tcg_card_id or card.id):
            continue
        if not ignore_cooldown and not _metadata_enrichment_attempt_is_due(card, cooldown=cooldown):
            continue
        if force or _card_missing_key_metadata(card):
            selected.append((card.id, card.last_metadata_enrichment_attempt_at))

    for card_id, observed_attempt_at in selected:
        attempted_at = datetime.datetime.utcnow()
        cooldown_cutoff = attempted_at - cooldown
        if _card_missing_collector_effects(db.get(Card, card_id)):
            cooldown_cutoff = max(cooldown_cutoff, EFFECTS_PARSER_CUTOVER)
        if ignore_cooldown:
            claim_filter = (
                Card.last_metadata_enrichment_attempt_at.is_(None)
                if observed_attempt_at is None
                else Card.last_metadata_enrichment_attempt_at == observed_attempt_at
            )
        else:
            claim_filter = or_(
                Card.last_metadata_enrichment_attempt_at.is_(None),
                Card.last_metadata_enrichment_attempt_at <= cooldown_cutoff,
            )
        claimed = (
            db.query(Card)
            .filter(
                Card.id == card_id,
                claim_filter,
            )
            .update(
                {Card.last_metadata_enrichment_attempt_at: attempted_at},
                synchronize_session=False,
            )
        )
        if not claimed:
            db.rollback()
            result["deferred"] += 1
            continue

        # Persist the claim before the network request so another search or
        # sync worker cannot fetch the same incomplete card concurrently.
        db.commit()
        claimed_card = db.query(Card).filter(Card.id == card_id).first()
        if not claimed_card:
            continue

        result["attempted"] += 1
        try:
            enriched = enrich_card_metadata(db, claimed_card, metadata_only=metadata_only)
            if enriched:
                result["updated"] += 1
                result["ids"].append(enriched.id)
            else:
                result["missing"] += 1
            db.commit()
        except tcgcollector.CollectorUnavailable:
            db.rollback()
            raise
        except Exception as exc:
            db.rollback()
            result["failed"] += 1
            logger.warning("Failed to enrich card metadata for %s: %s", card_id, exc)

    return result


def enrich_card_metadata_ids_in_background(card_ids: Iterable[str]) -> None:
    """Enrich search results after the response using an independent DB session."""
    unique_ids = list(dict.fromkeys(card_id for card_id in card_ids if card_id))
    if not unique_ids:
        return

    from database import SessionLocal

    db = SessionLocal()
    try:
        from services.sync_jobs import enqueue
        enqueue(db, "metadata", automatic=True, groups=["metadata", "images", "variants"], card_ids=unique_ids[:METADATA_ENRICHMENT_PER_SEARCH_PAGE])
    except Exception:
        db.rollback()
        logger.exception("Background card metadata enrichment failed")
    finally:
        db.close()


def enrich_missing_card_metadata(
    db: Session,
    *,
    limit: int = DEFAULT_METADATA_ENRICHMENT_PER_FULL_SYNC,
    provider_prefix: str | None = None,
) -> dict:
    """Enrich missing rows, then fairly refresh due full-detail catalogue cards.

    Both queues share one per-sync request limit. Missing metadata stays first
    priority; complete rows rotate by oldest last-attempt timestamp and are
    refreshed no more than once per 30 days.
    """
    limit = max(int(limit or 0), 0)
    now = datetime.datetime.utcnow()
    cooldown_cutoff = now - METADATA_ENRICHMENT_COOLDOWN
    catalogue_filter = Card.tcg_card_id.startswith(provider_prefix) if provider_prefix else Card.tcg_card_id.isnot(None)
    due = or_(
        Card.last_metadata_enrichment_attempt_at.is_(None),
        Card.last_metadata_enrichment_attempt_at <= cooldown_cutoff,
        and_(_missing_collector_effects_condition(), Card.last_metadata_enrichment_attempt_at < EFFECTS_PARSER_CUTOVER),
    )
    candidates = (
        db.query(Card)
        .filter(
            Card.is_custom == False,
            catalogue_filter,
            due,
            _metadata_missing_condition(),
        )
        .order_by(
            case((Card.last_metadata_enrichment_attempt_at.is_(None), 0), else_=1),
            Card.last_metadata_enrichment_attempt_at.asc(),
            Card.id.asc(),
        )
        .limit(limit)
        .all()
    )
    result = enrich_cards_metadata(db, candidates, limit=limit, force=True)
    result["refreshed"] = 0
    remaining = max(limit - result["attempted"], 0)
    if not remaining:
        return result

    refresh_cutoff = now - METADATA_FULL_REFRESH_COOLDOWN
    refresh_candidates = (
        db.query(Card)
        .filter(
            Card.is_custom.is_(False),
            catalogue_filter,
            or_(
                Card.last_metadata_enrichment_attempt_at.is_(None),
                Card.last_metadata_enrichment_attempt_at <= refresh_cutoff,
            ),
            not_(_metadata_missing_condition()),
        )
        .order_by(
            case((Card.last_metadata_enrichment_attempt_at.is_(None), 0), else_=1),
            Card.last_metadata_enrichment_attempt_at.asc(),
            Card.id.asc(),
        )
        .limit(remaining)
        .all()
    )
    refreshed = enrich_cards_metadata(
        db,
        refresh_candidates,
        limit=remaining,
        force=True,
        metadata_only=True,
    )
    result["refreshed"] = refreshed["attempted"]
    for key in ("attempted", "updated", "missing", "failed", "deferred"):
        result[key] += refreshed[key]
    return result
