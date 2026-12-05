from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query, Response
from pydantic import BaseModel, ConfigDict, Field

from api.auth import get_current_user, get_optional_user
from database import get_db
from models import Set, Setting, User
from services import pricecharting_prices as pc
from services.catalogue_prices import PricingContext
from services.checklists import freeze_official_variants, get_card

router = APIRouter()


def graded_match_rows(db):
    # RAW matching now has a catalogue job too; its matches/reviews must be visible.
    return db.query(Setting).filter(Setting.key.startswith(pc.MATCH_PREFIX, autoescape=True))


@router.get("/history")
def price_history(response: Response, background_tasks: BackgroundTasks, url: str = Query(max_length=500),
                  condition: str = Query("Ungraded", max_length=50), card_id: str | None = Query(None, max_length=100),
                  currency: str | None = Query(None, max_length=3), db=Depends(get_db), user=Depends(get_optional_user)):
    from models import Card
    from services.pricecharting_history import points
    from services.catalogue_prices import public_pricing_settings
    from decimal import Decimal
    try:
        url = pc.product_url(url)
    except ValueError as error:
        raise HTTPException(422, str(error)) from None
    if condition not in pc.LABELS:
        raise HTTPException(422, "Choose a published PriceCharting condition")
    configured = public_pricing_settings(db)["currency"]
    if currency not in {None, configured, "EUR"}:
        raise HTTPException(422, "Use the configured display currency or EUR")
    record = pc.read(db, pc.PRODUCT_PREFIX + pc.digest(url), {})
    # Public reads never cause upstream requests or reveal list/ownership data.
    # Only authenticated, verified card mappings may queue a guide refresh.
    if user and card_id and ("history" not in record or pc.stale({"checked_at": record.get("full_checked_at")}, db)):
        card = db.get(Card, card_id)
        if card and not card.is_custom and any(pc.cached_variant(db, card, item["name"])[0].get("url") == url
                                               for item in pc.confirmed_variant_definitions(card)):
            queue_guide(db, background_tasks, card.id)
    pricing = PricingContext(db, currency=currency or configured)
    values = []
    for point in points(record, condition):
        converted = pricing.quote((Decimal(str(point["usd"])), "USD", "PriceCharting history"))
        values.append({**point, "amount": converted.get("amount"),
                       "eur_amount": converted.get("eur_quote", converted).get("amount")})
    response.headers["Cache-Control"] = "no-store"
    pending = False
    if user and card_id:
        from services.sync_jobs import state
        jobs = state(db)
        pending = any(job and job.get("kind") == "pricecharting_details" and card_id in job.get("card_ids", [])
                      and not job.get("cancel_requested") for job in [jobs.get("active"), *jobs.get("queue", [])])
    from services.fetch_schedule_state import price_freshness
    return {"points": values, "condition": condition, "currency": pricing.currency, "source_url": url,
            "title": record.get("title"), "checked_at": record.get("full_checked_at", record.get("checked_at")),
            "conversion": "Historical USD values converted using today's configured bank rates",
            "conversion_unavailable": bool(values and all(point["amount"] is None for point in values)),
            "pending": pending,
            "grade_estimate": condition.startswith("Grade "),
            'freshness': price_freshness(db, 'pricecharting_raw' if condition == 'Ungraded' else 'graded_prices',
                                       record.get('checked_at') if condition == 'Ungraded' else record.get('full_checked_at', record.get('checked_at')),
                                       pc.read(db, 'pc_price_attempt:' + card_id, {}).get('at') if condition == 'Ungraded' and card_id else pc.product_attempt(db, url).get('checked_at'))}


def queue_raw_prices(db, background_tasks, cards):
    if background_tasks is None or not pc.enabled(db):
        return
    ids = []
    for card in cards:
        if card.is_custom:
            continue
        requested = pc.read(db, "pc_price_raw_request:" + card.id, {})
        if not requested or pc.stale({"checked_at": requested.get("at")}, db):
            ids.append(card.id)
    if not ids:
        return
    from services.sync_jobs import enqueue, kick
    try:
        enqueue(db, "pricecharting_details", start=False, card_ids=ids, details=False)
        for card_id in ids:
            pc.write(db, "pc_price_raw_request:" + card_id, {"at": pc.now()})
        db.commit()
        background_tasks.add_task(kick, db.get_bind())
    except ValueError:
        pass


class ProductMapping(BaseModel):
    model_config = ConfigDict(extra="forbid")
    variant_key: str = Field(min_length=1, max_length=100)
    url: str = Field(min_length=1, max_length=500)


class SetMapping(BaseModel):
    model_config = ConfigDict(extra="forbid")
    url: str = Field(min_length=1, max_length=500)


@router.get("/sets")
def source_sets(db=Depends(get_db), user: User = Depends(get_current_user)):
    from services.card_visibility import get_configured_sync_languages
    rows = db.query(Set).filter(Set.lang.in_(get_configured_sync_languages(db)), Set.lang.in_(["en", "ja"]), Set.tcg_set_id.startswith("tcgc")).order_by(Set.release_date.desc(), Set.name).all()
    result = []
    for row in rows:
        try:
            url = pc.set_configuration(db, row)
        except ValueError:
            url = ""
        result.append({"id": row.id, "name": row.name, "lang": row.lang, "url": url})
    return {"sets": result}


@router.put("/sets/{set_id}")
def map_source_set(set_id: str, body: SetMapping, background_tasks: BackgroundTasks, db=Depends(get_db), user: User = Depends(get_current_user)):
    row = db.get(Set, set_id)
    from services.card_visibility import get_configured_sync_languages
    if not row or row.lang not in {"en", "ja"} or row.lang not in get_configured_sync_languages(db):
        raise HTTPException(422, "Choose an enabled English or Japanese collection")
    try:
        url = pc.website.set_url(body.url)
        if pc.product_language(url) != row.lang:
            raise ValueError("The PriceCharting set must use the same card language")
    except ValueError as error:
        raise HTTPException(422, str(error)) from None
    pc.write(db, pc.SET_PREFIX + row.id, {"url": url})
    db.commit()
    from services.sync_jobs import enqueue, kick
    try:
        from models import Card, Binder, BinderCard
        from services.catalogue_price_sync import graded_price_ids
        ids = [card_id for (card_id,) in db.query(Card.id).filter(Card.id.in_(graded_price_ids(db)), Card.set_id == row.tcg_set_id, Card.lang == row.lang)]
        result = enqueue(db, 'pricecharting_raw', start=False, set_id=row.id, replace=True)
        if ids:
            enqueue(db, "pricecharting_details", start=False, card_ids=ids, details=True, graded_only=True, replace=True)
    except ValueError as error:
        raise HTTPException(409, str(error)) from None
    background_tasks.add_task(kick, db.get_bind())
    return {"saved": True, **result}


def queue_guide(db, background_tasks, card_id, *, force=False):
    requested = pc.read(db, "pc_price_request:" + card_id, {})
    if not force and requested and not pc.stale({"checked_at": requested.get("at")}, db):
        return
    from services.sync_jobs import enqueue, kick
    try:
        enqueue(db, "pricecharting_details", start=False, card_ids=[card_id], graded_only=True, replace=force)
        pc.write(db, "pc_price_request:" + card_id, {"at": pc.now()})
        db.commit()
        background_tasks.add_task(kick, db.get_bind())
    except ValueError:
        pass


@router.get("/cards/{card_id}")
def guide(card_id: str, background_tasks: BackgroundTasks, response: Response, variant_key: str | None = None,
          db=Depends(get_db), user: User = Depends(get_current_user)):
    card = get_card(db, user.id, card_id, lock=True)
    freeze_official_variants(card)
    db.flush()
    db.commit()
    variants = [variant for variant in card.checklist_variants if not variant.is_custom]
    variant = next((item for item in variants if item.normalized_name == variant_key), None) if variant_key else next(iter(variants), None)
    if variant is None and variant_key in {"normal", "holo", "reverse holo"}:
        from services.variant_artwork import finish
        expected = {"normal": "normal", "holo": "holo", "reverse holo": "reverse"}[variant_key]
        matches = [item for item in variants if finish(item, card.set_ref.name if card.set_ref else "") == expected]
        variant = matches[0] if len(matches) == 1 else None
    if variant is None and variant_key:
        name = pc.resolve_name(card, variant_key)
        matches = [item for item in variants if item.name.casefold() == name.casefold()]
        variant = matches[0] if len(matches) == 1 else None
    response.headers["Cache-Control"] = "no-store"
    if not variant:
        return {"variants": [{"key": item.normalized_name, "name": item.name} for item in variants], "prices": [], "status": "unavailable"}
    pricing = PricingContext(db)
    cached, mapping = pricing.pc_record(card, variant.name)
    prices = [{"label": "RAW (ungraded)" if label == "Ungraded" else label, "value": label,
               "quote": pricing.variant(variant) if label == 'Ungraded' else pricing.pc_quote(card, variant.name, label)} for label in pc.LABELS]
    if not cached.get("full") or pc.stale({"checked_at": cached.get("full_checked_at", cached.get("checked_at"))}, db):
        queue_guide(db, background_tasks, card.id)
    source_url = cached.get("url") or mapping.get("url")
    attempt = pc.product_attempt(db, source_url)
    db.commit()
    return {"variants": [{"key": item.normalized_name, "name": item.name} for item in variants], "variant_key": variant.normalized_name,
            "prices": prices, "status": mapping.get("status", "pending"), "reason": mapping.get("reason"),
            "source_url": source_url, "checked_at": cached.get("checked_at"), "full": cached.get("full", False),
            "fetch_error": attempt.get("error"), "last_fetch_attempt_at": attempt.get("checked_at")}


@router.post("/cards/{card_id}/refresh")
def refresh(card_id: str, background_tasks: BackgroundTasks, db=Depends(get_db), user: User = Depends(get_current_user)):
    get_card(db, user.id, card_id)
    queue_guide(db, background_tasks, card_id, force=True)
    return {"status": "queued"}


@router.put("/cards/{card_id}/mapping")
def set_mapping(card_id: str, body: ProductMapping, background_tasks: BackgroundTasks, db=Depends(get_db), user: User = Depends(get_current_user)):
    card = get_card(db, user.id, card_id, lock=True)
    freeze_official_variants(card)
    db.flush()
    variant = next((item for item in card.checklist_variants if item.normalized_name == body.variant_key and not item.is_custom), None)
    if not variant:
        raise HTTPException(422, "Choose a confirmed card variant")
    try:
        url = pc.product_url(body.url)
    except ValueError as error:
        raise HTTPException(422, str(error)) from None
    if pc.product_language(url) != card.lang:
        raise HTTPException(422, "Link a product in this card's language. English price fallback is controlled separately in Settings.")
    # An administrator explicitly associates this URL with the printing/finish;
    # queued fetching still verifies that a real public card guide is returned.
    key = pc.match_key(card.id, variant.name)
    previous = pc.read(db, key, {})
    verified = previous if previous.get("url") == url and previous.get("validated") else {}
    pc.write(db, key, {"card_id": card.id, "variant": variant.name, "variant_id": variant.id,
             "url": url, "title": variant.name, "manual": True, "status": "pending", "language": card.lang})
    if verified:
        pc.write(db, key, {**verified, "manual": True})
    db.commit()
    queue_guide(db, background_tasks, card_id, force=True)
    return {"saved": True}


@router.get("/status")
def status(db=Depends(get_db), user: User = Depends(get_current_user)):
    counts = {"matched": 0, "review": 0, "pending": 0}
    for row in graded_match_rows(db):
        import json
        try:
            value = json.loads(row.value)
            counts[value.get("status", "pending")] = counts.get(value.get("status", "pending"), 0) + 1
        except (ValueError, AttributeError):
            continue
    connection = pc.website.connection_status()
    if not connection["blocked"]:
        # Waiting queue records preserve a provider pause after an app restart.
        import time
        import datetime as dt
        import math
        from services.sync_jobs import state
        waiting = [job for job in state(db)["queue"] if job.get("provider_reason") and job.get("not_before", 0) > time.time()]
        if waiting:
            job = max(waiting, key=lambda item: item["not_before"])
            connection = {**connection, "blocked": True, "reason": job["provider_reason"], "http_status": job.get("provider_status"),
                          "retry_after_seconds": math.ceil(job["not_before"] - time.time()),
                          "retry_at": dt.datetime.fromtimestamp(job["not_before"], dt.timezone.utc).isoformat()}
    return {"provider": "PriceCharting", "default": "Preferred available RAW source / PriceCharting graded", "counts": counts,
            "companies": pc.COMPANIES, "connection": connection, 'raw_refresh': pc.read(db, 'pc_raw_refresh_summary', {})}


@router.get("/reviews")
def reviews(page: int = Query(1, ge=1), db=Depends(get_db), user: User = Depends(get_current_user)):
    import json
    rows = []
    for row in graded_match_rows(db):
        try:
            item = json.loads(row.value)
            if item.get("status") == "review":
                rows.append(item)
        except (ValueError, AttributeError):
            continue
    rows.sort(key=lambda item: (item.get("card_id", ""), item.get("variant", "")))
    payload = []
    from models import Card, CardVariant
    from services.checklists import card_payload
    selected = rows[(page - 1) * 20:page * 20]
    cards = {card.id: card for card in db.query(Card).filter(Card.id.in_([item.get("card_id") for item in selected]))}
    keys = dict(db.query(CardVariant.id, CardVariant.normalized_name).filter(CardVariant.id.in_([item.get("variant_id") for item in selected])))
    for item in selected:
        card = cards.get(item.get("card_id"))
        if card:
            payload.append({**item, "variant_key": keys.get(item.get("variant_id"), item.get("variant", "").casefold()), "card": card_payload(card)})
    return {"items": payload, "total": len(rows), "page": page}
