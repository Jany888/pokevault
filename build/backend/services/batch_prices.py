"""Refresh Collector quotes without refetching or replacing catalogue metadata."""

import copy
import datetime

from sqlalchemy.orm import selectinload

from models import Card
from services import pokemon_api, tcgcollector
from services.checklists import freeze_official_variants
from services.price_utils import PRICE_FIELDS, preserve_existing_prices_for_invalid_update


def _pricing(row):
    return {target: value / 100 for source, target in (
        ("marketPrice", "marketPrice"), ("lowSellingPrice", "lowPrice"),
        ("midSellingPrice", "midPrice"), ("highSellingPrice", "highPrice"),
    ) if type(value := row.get(source)) is int and value > 0}


def apply_price_rows(card, rows, attempted_at):
    quotes = {f"tcgc:{row['cardVariantTypeId']}": _pricing(row) for row in rows
              if isinstance(row, dict) and row.get("sourceName") == "TCGplayer" and row.get("cardVariantTypeId") is not None}
    detailed = copy.deepcopy(card.variants_detailed or [])
    if not detailed:
        detailed = [{**(variant.source_details or {}), "variantId": variant.source_variant_id, "label": variant.name}
                    for variant in card.checklist_variants if not variant.is_custom and variant.source_variant_id]
    summary = {}
    fresh = False
    for variant in detailed:
        quote = quotes.get(str(variant.get("variantId")))
        if not quote:
            continue  # A missing quote never erases a valid cached quote.
        fresh = True
        variant["pricing"] = {"tcgplayer": {"unit": "USD", **quote}}
        name = str(variant.get("label") or "").casefold()
        finish = variant.get("type")
        if name in {"normal", "normal holo", "holo", "reverse holo"} and finish in {"normal", "holo", "reverse"}:
            bucket = {"normal": "normal", "holo": "holofoil", "reverse": "reverse-holofoil"}[finish]
            summary.setdefault(bucket, quote)
    parsed = {"price_source_lang": None, **pokemon_api.extract_prices({"pricing": {"tcgplayer": summary}})}
    preserve_existing_prices_for_invalid_update(parsed, card)
    for field in PRICE_FIELDS:
        if field in parsed:
            setattr(card, field, parsed[field])
    if "price_source_lang" in parsed:
        card.price_source_lang = parsed["price_source_lang"]
    if fresh:
        card.variants_detailed = detailed
        card.last_price_sync_success_at = attempted_at
        freeze_official_variants(card)
    card.last_price_sync_attempt_at = attempted_at
    return fresh


def update_prices(db, card_ids, *, progress=None, refresh=False):
    if not card_ids:
        return []
    from services.pricecharting_prices import enabled, update_prices as update_pricecharting
    if enabled(db):
        return update_pricecharting(db, card_ids, progress=progress, refresh=refresh)
    with tcgcollector._client() as client:
        return _update_price_batches(db, card_ids, client, progress=progress)


def _update_price_batches(db, card_ids, client, *, progress=None):
    # Preload a batch and its frozen variants once instead of querying per card.
    updated = []
    for start in range(0, len(card_ids), tcgcollector.PRICE_BATCH_SIZE):
        batch_ids = card_ids[start:start + tcgcollector.PRICE_BATCH_SIZE]
        cards = db.query(Card).options(selectinload(Card.checklist_variants)).filter(Card.id.in_(batch_ids)).all()
        native = [card for card in cards if not card.data_source_lang or card.data_source_lang == card.lang]
        rows = tcgcollector.price_details([card.tcg_card_id for card in native], client=client)
        attempted_at = datetime.datetime.utcnow()
        fresh_cards = []
        from services import pricecharting_prices as cache
        for card in cards:
            if card not in native:
                card.last_price_sync_attempt_at = attempted_at
                continue
            success = apply_price_rows(card, rows.get(card.tcg_card_id, []), attempted_at)
            previous = cache.read(db, 'tcgc_price_attempt:' + card.id, {})
            cache.write(db, 'tcgc_price_attempt:' + card.id, {'at': attempted_at.isoformat() + 'Z', 'success_at': attempted_at.isoformat() + 'Z' if success else previous.get('success_at')})
            if success:
                fresh_cards.append(card)
                updated.append(card.id)
        db.flush()
        db.info.pop('pc_eur_valuation', None)
        db.info.pop('catalogue_pricing', None)
        from services.collector_prices import record_prices
        record_prices(db, fresh_cards)
        from services.sync_service import record_price_history_batch
        record_price_history_batch(db, fresh_cards)
        db.commit()
        if progress:
            progress(phase="prices", current=min(start + len(batch_ids), len(card_ids)), total=len(card_ids), message="Updating card prices in batches")
    return updated
