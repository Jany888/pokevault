"""Eligibility, durable review state, and bounded artwork work on the shared queue."""

import copy
import json
import httpx
from types import SimpleNamespace

from sqlalchemy.orm import joinedload, selectinload

from models import Card, CardVariant, Set, Setting
from services.card_image_overrides import get_override
from services.catalogue_sync import scoped_cards
from services.card_visibility import get_configured_sync_languages
from services.checklists import confirmed_variant_definitions, freeze_official_variants
from services import pricecharting_artwork as provider
from services.variant_artwork_store import get_image, record, save_image, save_record

CONFIG_PREFIX = "variant_artwork_config:"
SPECIAL_RARITIES = ("full art", "ultra rare", "rare ultra", "secret", "illustration", "hyper", "shiny", "gold star")


def configuration(db, set_row):
    row = db.get(Setting, CONFIG_PREFIX + set_row.id)
    try:
        saved = json.loads(row.value) if row else {}
    except (ValueError, TypeError):
        saved = {}
    if not isinstance(saved, dict):
        saved = {}
    known = {"delta reign": 103, "ex dragon frontiers": 101}
    # A previous manual count must not override the catalogue's printed size.
    return {"set_url": saved.get("set_url") or provider.suggested_url(set_row.name),
            "main_total": set_row.printed_total or known.get(provider.normalized(set_row.name))}


def save_configuration(db, set_row, values):
    config = {**configuration(db, set_row), **{key: value for key, value in values.items() if key == "set_url"}}
    config["set_url"] = provider.set_url(config["set_url"])
    row = db.get(Setting, CONFIG_PREFIX + set_row.id)
    if row is None:
        row = Setting(key=CONFIG_PREFIX + set_row.id)
        db.add(row)
    row.value = json.dumps({"set_url": config["set_url"]})
    db.commit()
    return config


def finish(variant, set_name):
    if variant.is_custom:
        return "other"
    name = provider.normalized(variant.name)
    if name in {"normal", "non holo", "non holofoil", "non foil"}:
        return "normal"
    if name in {"normal holo", "holo", "holofoil"}:
        return "holo"
    if name in {"reverse", "reverse holo", "reverse holofoil"}:
        return "reverse"
    if name == "expansion stamp holo" and set_name.lower().startswith("ex "):
        return "reverse"
    return "special_reverse" if "reverse" in name else "other"


def candidates(db, job):
    set_row = db.get(Set, job["set_id"])
    config = configuration(db, set_row)
    if job.get("artwork_config", {}).get("set_url"):
        config["set_url"] = job["artwork_config"]["set_url"]
    query = scoped_cards(db, set_id=set_row.id).options(selectinload(Card.checklist_variants))
    if job.get("card_ids"):
        query = query.filter(Card.id.in_(job["card_ids"]))
    cards = query.order_by(Card.id).all()
    if not config.get("main_total"):
        # Older imports may lack the printed denominator. Infer only from
        # confirmed ordinary reverse pairs already present in this collection.
        # Never use the total including secret cards or the highest card number.
        numbers = []
        for card in cards:
            number = str(card.number or "").strip()
            if card.is_custom or card.data_source_lang and card.data_source_lang != card.lang or not number.isdigit():
                continue
            if any(label in provider.normalized(f"{card.rarity or ''} {card.supertype or ''}") for label in SPECIAL_RARITIES):
                continue
            variants = [variant for variant in card.checklist_variants if not variant.is_custom]
            if not card.official_variants_locked:
                variants += [SimpleNamespace(name=item["name"], is_custom=False) for item in confirmed_variant_definitions(card)]
            kinds = {finish(variant, set_row.name) for variant in variants}
            if "reverse" in kinds and kinds & {"normal", "holo"}:
                numbers.append(int(number))
        config["main_total"] = max(numbers, default=None)
    targets = []
    excluded = 0
    for card in cards:
        if card.is_custom or card.data_source_lang and card.data_source_lang != card.lang:
            excluded += 1
            continue
        rarity = provider.normalized(f"{card.rarity or ''} {card.supertype or ''}")
        number = str(card.number or "").strip()
        total = config.get("main_total")
        if any(label in rarity for label in SPECIAL_RARITIES) or (number.isdigit() and total and int(number) > total):
            excluded += 1
            continue
        freeze_official_variants(card)
        typed = [(v, finish(v, set_row.name)) for v in card.checklist_variants if not v.is_custom]
        standards = {kind for _, kind in typed if kind in {"normal", "holo"}}
        if not standards or not any(kind in {"reverse", "special_reverse"} for _, kind in typed):
            excluded += 1
            continue
        for variant, kind in typed:
            if kind not in {"reverse", "special_reverse"} and not (job.get("include_standard") and kind in standards):
                continue
            reason = ""
            if card.lang != "en":
                reason = "No verified PriceCharting mapping for this language; upload an image"
            elif not number.isdigit():
                reason = "Card number is ambiguous or belongs to a special numbering series"
            elif not total:
                reason = "No reliable reverse holo range in the catalogue data; image needs review"
            elif kind == "special_reverse":
                reason = "Special reverse pattern or edition needs manual review"
            targets.append({"variant": variant, "finish": kind, "standards": sorted(standards), "reason": reason})
    db.flush()
    return targets, excluded, config


def refresh_catalogue_slice(db, job, progress):
    """One resumable job for all collections; never enqueue hundreds of jobs."""
    if "set_ids" not in job:
        languages = get_configured_sync_languages(db)
        if job.get("lang"):
            languages = [job["lang"]] if job["lang"] in languages else []
        sets = db.query(Set.id).filter(Set.lang.in_(languages), Set.tcg_set_id.startswith("tcgc")).order_by(Set.release_date.desc(), Set.name, Set.id).all()
        progress(set_ids=[set_id for (set_id,) in sets], set_index=0, current=0, total=len(sets),
                 completed_downloaded=0, completed_reviewed=0, completed_variants=0, completed_excluded=0, failed=0,
                 message=f"Preparing reverse holo images for {len(sets)} collections")
    index = job.get("set_index", 0)
    set_ids = job.get("set_ids", [])
    if index >= len(set_ids):
        return {"more": False, "current": index, "failed": job.get("failed", 0)}
    row = db.get(Set, set_ids[index])
    child = copy.deepcopy(job.get("set_job"))
    if row is not None:
        child = child or {"set_id": row.id, "artwork_config": configuration(db, row),
                          "replace": job.get("replace", False), "refresh_index": job.get("refresh_index", False),
                          "include_standard": job.get("include_standard", False)}

        def child_progress(**values):
            child.update(values)
            progress(set_job=child, current=index, total=len(set_ids),
                     downloaded=job.get("completed_downloaded", 0) + child.get("downloaded", 0),
                     reviewed=job.get("completed_reviewed", 0) + child.get("reviewed", 0),
                     processed_variants=job.get("completed_variants", 0) + child.get("current", 0),
                     message=f"{row.name} ({index + 1}/{len(set_ids)} collections): {child.get('message', 'Checking reverse holo images')}")

        result = refresh_slice(db, child, child_progress)
        if result.get("more"):
            return {"more": True, "current": index, "failed": job.get("failed", 0)}
    else:
        result, child = {}, {}
    downloaded = job.get("completed_downloaded", 0) + result.get("downloaded", 0)
    reviewed = job.get("completed_reviewed", 0) + result.get("reviewed", 0)
    failed = job.get("failed", 0) + result.get("failed", 0)
    excluded = job.get("completed_excluded", 0) + child.get("excluded", 0)
    processed = job.get("completed_variants", 0) + result.get("current", 0)
    index += 1
    progress(set_job=None, set_index=index, current=index, completed_downloaded=downloaded, completed_reviewed=reviewed,
             completed_variants=processed, completed_excluded=excluded, downloaded=downloaded, reviewed=reviewed, failed=failed,
             message=f"Reverse holo images: {index}/{len(set_ids)} collections · {downloaded} downloaded · {reviewed} need review · {excluded} cards excluded")
    return {"more": index < len(set_ids), "current": index, "downloaded": downloaded, "reviewed": reviewed, "failed": failed}


def refresh_slice(db, job, progress):
    if not job.get("set_id"):
        return refresh_catalogue_slice(db, job, progress)
    if not job.get("prepared"):
        targets, excluded, config = candidates(db, job)
        plans = []
        for target in targets:
            variant = target["variant"]
            old = record(db, variant.id)
            if get_override(db, variant.card_id, variant.id) or get_override(db, variant.card_id):
                if old:
                    save_record(db, variant, "manual", "Your uploaded image is protected")
                continue
            if old.get("status") == "dismissed" or get_image(db, variant.card_id, variant.id) and not job.get("replace"):
                continue
            plans.append({"id": variant.id, "finish": target["finish"], "standards": target["standards"], "reason": target["reason"]})
        db.commit()
        progress(prepared=True, artwork_config=config, plans=plans, excluded=excluded, current=0, total=len(plans), downloaded=0, reviewed=0,
                 message=f"Checking {len(plans)} confirmed variants; {excluded} cards excluded")
    plans = job.get("plans", [])
    index = int(job.get("current", 0))
    config = job.get("artwork_config") or configuration(db, db.get(Set, job["set_id"]))
    downloaded, reviewed = job.get("downloaded", 0), job.get("reviewed", 0)
    rows = None
    blocked_reason = None
    # One metadata lookup per slice; cached/seeded indexes avoid repeated requests.
    if any(not plan["reason"] for plan in plans[index:]):
        try:
            rows = provider.load_index(db, config["set_url"], refresh=bool(job.get("refresh_index") and not index), progress=progress)
        except provider.PriceChartingBlocked:
            # A provider-wide refusal says nothing about any individual image.
            # The queue retains this slice and resumes it after the server delay.
            raise
        except (provider.ArtworkUnavailable, httpx.HTTPError, ValueError, OSError) as exc:
            blocked_reason = str(exc)
    batch = plans[index:] if blocked_reason else plans[index:index + 8]
    for plan in batch:
        variant = db.query(CardVariant).options(joinedload(CardVariant.card)).filter(CardVariant.id == plan["id"]).first()
        if variant is None:
            index += 1
            continue
        progress(current=index, message=f"Variant artwork: {variant.card.name} #{variant.card.number} · {variant.name}")
        # Check again after network waits: uploads made during a job always win.
        db.expire_all()
        if record(db, variant.id).get("status") == "dismissed":
            pass
        elif get_override(db, variant.card_id, variant.id) or get_override(db, variant.card_id):
            save_record(db, variant, "manual", "Your uploaded image is protected")
        else:
            reason = plan["reason"] or blocked_reason
            match = None
            if not reason:
                match, reason = provider.match_image(variant.card, variant, plan["finish"], rows, plan["standards"])
            if reason:
                save_record(db, variant, "review", reason, set_id=job["set_id"])
                reviewed += 1
            else:
                try:
                    data, content_type = provider.download_image(match["image_url"])
                    db.expire_all()
                    if record(db, variant.id).get("status") == "dismissed":
                        pass
                    elif get_override(db, variant.card_id, variant.id) or get_override(db, variant.card_id):
                        save_record(db, variant, "manual", "Your uploaded image is protected")
                    else:
                        save_image(db, variant, data, content_type, set_id=job["set_id"], source_url=match["url"], source_image_url=match["image_url"], source_title=match["title"])
                        downloaded += 1
                except (httpx.HTTPError, ValueError, OSError) as exc:
                    save_record(db, variant, "review", f"Image download needs review: {exc}", set_id=job["set_id"], source_url=match["url"])
                    reviewed += 1
        db.commit()
        index += 1
        progress(current=index, downloaded=downloaded, reviewed=reviewed)
    message = f"{downloaded} images downloaded · {reviewed} need review · {job.get('excluded', 0)} cards excluded"
    if blocked_reason:
        message += f" · {blocked_reason}"
    progress(message=message)
    return {"more": index < len(plans), "current": index, "downloaded": downloaded, "reviewed": reviewed,
            "failed": 1 if blocked_reason else 0, "message": message}
