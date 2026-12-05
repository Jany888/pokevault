"""Coverage and selective catalogue refreshes using the existing schema."""

import copy
import datetime
import json
import re
import httpx

from sqlalchemy import and_, case, exists, func, literal, or_
from sqlalchemy.orm import load_only, selectinload

from models import Card, CardVariant, ChecklistEntry, CollectionItem, ImageCache, Set, Setting, UserSetting
from services import pokemon_api, tcgcollector
from services.card_metadata import _json_value_missing, record_set_printed_total
from services.card_visibility import get_configured_sync_languages
from services.checklists import confirmed_variant_definitions, freeze_official_variants

GROUPS = {"metadata", "images", "variants"}
CHECKED_PREFIX = 'catalogue_checked:'
GROUP_LABELS = {"metadata": "card details", "images": "catalogue images", "variants": "official variants"}
METADATA_FIELDS = {
    "name", "number", "rarity", "types", "supertype", "subtypes", "hp", "artist", "stage",
    "evolve_from", "suffix", "trainer_type", "energy_type", "card_effect", "regulation_mark",
    "attacks", "abilities", "weaknesses", "resistances", "dex_ids", "pokedex_entry_ids",
    "cardmarket_products", "retreat", "playable_fingerprint", "data_source_lang",
}


def scoped_cards(db, *, set_id=None, lang=None):
    query = db.query(Card).filter(Card.is_custom.is_(False), Card.tcg_card_id.startswith("tcgc"))
    languages = get_configured_sync_languages(db)
    query = query.filter(Card.lang.in_([lang] if lang else languages))
    if set_id:
        row = db.get(Set, set_id)
        if not row:
            return query.filter(False)
        manifest = db.get(Setting, f"sync_manifest:{row.id}")
        try:
            ids = json.loads(manifest.value) if manifest else None
        except (ValueError, TypeError):
            ids = None
        query = query.filter(Card.id.in_(ids) if isinstance(ids, list) and ids else Card.set_id == row.tcg_set_id, Card.lang == row.lang)
    return query


def missing_metadata():
    # Full imports explicitly record [] for unavailable fields. Do not repeatedly
    # fetch optional upstream fields (rarity, attacks, etc.) that do not exist.
    return or_(Card.supertype.is_(None), _json_value_missing(Card.cardmarket_products), _json_value_missing(Card.dex_ids))


def missing_group(group):
    if group == "images":
        return or_(Card.images_small.is_(None), Card.images_large.is_(None), Card.images_small == "", Card.images_large == "")
    if group == "variants":
        return or_(_json_value_missing(Card.variants_detailed), Card.variants_detailed == [])
    return missing_metadata()


def needs_group(card, group):
    if group == "images":
        return not card.images_small or not card.images_large
    if group == "variants":
        return not card.variants_detailed
    return card.supertype is None or card.cardmarket_products is None or card.dex_ids is None


def pending_group(group):
    checked = exists().where(and_(Setting.key == literal(CHECKED_PREFIX) + Card.id, Setting.value.contains(group)))
    return and_(missing_group(group), ~checked)


def coverage(db, *, set_id=None, lang=None):
    query = scoped_cards(db, set_id=set_id, lang=lang)
    counts = query.with_entities(
        func.count(Card.id), *[func.sum(case((missing_group(group), 1), else_=0)) for group in ("metadata", "images", "variants")],
        func.sum(case((Card.last_price_sync_attempt_at.isnot(None), 1), else_=0)), func.max(Card.last_price_sync_success_at),
    ).one()
    total = counts[0]
    pending = query.with_entities(*[func.sum(case((pending_group(group), 1), else_=0)) for group in ('metadata', 'images', 'variants')]).one()
    sets = db.query(Set).filter(Set.lang.in_([lang] if lang else get_configured_sync_languages(db))).order_by(Set.release_date.desc(), Set.id).all()
    return {"cards": total, "groups": {group: {"complete": total - int(missing or 0), "missing": int(missing or 0),
            "pending": int(waiting or 0), "unavailable": int(missing or 0) - int(waiting or 0)}
            for group, missing, waiting in zip(("metadata", "images", "variants"), counts[1:4], pending)},
            "prices_checked": int(counts[4] or 0), "last_price_update": counts[5].isoformat() if counts[5] else None,
            "sets": [{"id": row.id, "name": row.name, "lang": row.lang, "release_date": row.release_date, "expected_cards": row.total or 0} for row in sets],
            "upcoming_empty_sets": sum(not row.total for row in sets if not set_id or row.id == set_id)}


def _priority(db):
    owned = exists().where(and_(CardVariant.card_id == Card.id, ChecklistEntry.variant_id == CardVariant.id, ChecklistEntry.owned_quantity > 0))
    legacy_owned = exists().where(and_(CollectionItem.card_id == Card.id, CollectionItem.quantity > 0))
    # Decode preferences once, instead of scanning JSON text for every candidate.
    ids = set()
    for value, in db.query(UserSetting.value).filter(UserSetting.key.startswith('pokedex:')):
        try:
            card_id = json.loads(value).get('preferred_card_id')
            if isinstance(card_id, str):
                ids.add(card_id)
        except (ValueError, TypeError, AttributeError):
            pass
    preferred = Card.id.in_(ids)
    return case((or_(owned, legacy_owned), 0), (preferred, 1), else_=2)


def refresh_slice(db, job, progress, *, limit=40):
    groups = job.get("groups") or ["metadata"]
    replace = job.get("replace", False)
    manual = not job.get("automatic", False)
    query = scoped_cards(db, set_id=job.get("set_id"), lang=job.get("lang"))
    if job.get("card_ids"):
        query = query.filter(Card.id.in_(job["card_ids"]))
    if replace or manual:
        if job.get("cursor"):
            query = query.filter(Card.id > job["cursor"])
        if not replace:
            query = query.filter(or_(*(pending_group(group) for group in groups)))
        query = query.order_by(Card.id)
    else:
        query = query.filter(or_(*(pending_group(group) for group in groups)), or_(
            Card.last_metadata_enrichment_attempt_at.is_(None),
            Card.last_metadata_enrichment_attempt_at <= datetime.datetime.utcnow() - datetime.timedelta(days=7),
        )).order_by(_priority(db), Card.last_metadata_enrichment_attempt_at.asc(), Card.id)
    if not job.get("total"):
        job["total"] = job.get("current", 0) + query.order_by(None).count()
        progress(phase="metadata", current=job.get("current", 0), total=job["total"], message=f"Preparing {', '.join(GROUP_LABELS[group] for group in groups)}")
    cards = query.options(selectinload(Card.checklist_variants)).limit(limit + 1).all()
    more = len(cards) > limit
    cards = cards[:limit]
    checked_rows = {row.key: row for row in db.query(Setting).filter(Setting.key.in_([CHECKED_PREFIX + card.id for card in cards]))}
    done = job.get("current", 0)
    failed = job.get("failed", 0)
    image_ids = set(job.get("image_card_ids", []))
    for card in cards:
        previous_attempt = card.last_metadata_enrichment_attempt_at
        attempted_at = datetime.datetime.utcnow()
        claim = Card.last_metadata_enrichment_attempt_at == previous_attempt if previous_attempt is not None else Card.last_metadata_enrichment_attempt_at.is_(None)
        claimed = db.query(Card).filter(Card.id == card.id, claim).update({Card.last_metadata_enrichment_attempt_at: attempted_at}, synchronize_session=False)
        if not claimed:
            db.rollback()
            continue
        db.commit()
        try:
            raw = tcgcollector.card_detail(card.tcg_card_id, card.lang, prices=False)
            if raw:
                old_images = (card.images_small, card.images_large)
                record_set_printed_total(db, raw, card.lang)
                parsed = pokemon_api.parse_card_for_db(raw, lang=card.lang)
                if "metadata" in groups and (replace or needs_group(card, "metadata")):
                    for field in METADATA_FIELDS:
                        value = parsed.get(field)
                        if value is not None and (replace or getattr(card, field, None) in (None, "", [])):
                            setattr(card, field, value)
                if "images" in groups and (replace or needs_group(card, "images")):
                    for field in ("images_small", "images_large", "image_source_lang"):
                        if parsed.get(field) is not None and (replace or not getattr(card, field)):
                            setattr(card, field, parsed.get(field))
                    if replace and (parsed.get("images_small") or parsed.get("images_large")):
                        # Evict only downloaded catalogue bytes. Uploaded-art,
                        # manual photo caches and user overrides have other keys.
                        prefix = f"card:{card.id}:"
                        for cached in db.query(ImageCache).options(load_only(ImageCache.id, ImageCache.image_key)).filter(ImageCache.image_key.startswith(prefix, autoescape=True)):
                            if re.fullmatch(re.escape(prefix) + r"(?:small|large):[a-f0-9]{40}", cached.image_key):
                                db.delete(cached)
                if "variants" in groups and (replace or needs_group(card, "variants")):
                    detailed = copy.deepcopy(parsed.get("variants_detailed") or [])
                    old_prices = {v.get("variantId"): v["pricing"] for v in card.variants_detailed or [] if v.get("pricing")}
                    for variant in detailed:
                        if variant.get("variantId") in old_prices:
                            variant["pricing"] = old_prices[variant["variantId"]]
                    card.variants_detailed = detailed
                    for field in ("variants_flags", "variants_normal", "variants_reverse", "variants_holo", "variants_first_edition"):
                        if parsed.get(field) is not None:
                            setattr(card, field, parsed[field])
                    # Add/update source variants by stable key. Existing entries,
                    # custom variants, prices and uploaded art are never deleted.
                    card.official_variants_locked = False
                    definitions = {definition["key"]: definition for definition in confirmed_variant_definitions(card)}
                    for variant in card.checklist_variants:
                        definition = definitions.get(variant.normalized_name)
                        if definition and not variant.is_custom:
                            variant.name = definition["name"]
                            variant.source_details = definition["definition"]
                    freeze_official_variants(card)
                if manual and set(groups) != GROUPS:
                    # This was a selective refresh, not a full-card check.
                    # Remaining groups must not inherit its automatic cooldown.
                    card.last_metadata_enrichment_attempt_at = None
                key = CHECKED_PREFIX + card.id
                marker = checked_rows.get(key)
                completed = set(marker.value.split(',')) if marker else set()
                completed.update(groups)
                if marker:
                    marker.value = ','.join(sorted(completed))
                else:
                    marker = Setting(key=key, value=','.join(sorted(completed)))
                    db.add(marker)
                    checked_rows[key] = marker
                db.commit()
                if old_images != (card.images_small, card.images_large):
                    if len(image_ids) < 900:
                        image_ids.add(card.id)
                    else:
                        job["image_scope_all"] = True
            else:
                failed += 1
        except tcgcollector.CollectorUnavailable:
            db.rollback()
            card.last_metadata_enrichment_attempt_at = previous_attempt
            db.commit()
            raise
        except httpx.HTTPError:
            db.rollback()
            card.last_metadata_enrichment_attempt_at = previous_attempt
            db.commit()
            raise
        except Exception:
            db.rollback()
            failed += 1
        done += 1
        job.update(current=done, failed=failed)
        if replace or manual:
            job["cursor"] = card.id
        progress(phase="metadata", current=done, failed=failed, cursor=job.get("cursor"), image_card_ids=sorted(image_ids), image_scope_all=job.get("image_scope_all", False), message=f"Fetching {', '.join(GROUP_LABELS[group] for group in groups)}: {card.name}")
    return {"more": more, "current": done, "failed": failed, "cursor": job.get("cursor"), "image_card_ids": sorted(image_ids)}
