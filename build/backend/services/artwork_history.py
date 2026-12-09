"""Undoable artwork changes in existing Settings and binary image tables."""
import datetime as dt
import json
import logging
import uuid

from models import Card, CardVariant, ImageCache, Setting

PREFIX = 'artwork_history:'
IMAGE_PREFIX = 'artwork-history-image:'
logger = logging.getLogger(__name__)


def snapshot(db, card_id, variant_id, action):
    from services.card_image_overrides import image_key
    from services.variant_artwork_store import image_key as downloaded_key, record
    identifier = uuid.uuid4().hex
    variants = db.query(CardVariant).filter(CardVariant.card_id == card_id)
    if variant_id is not None:
        variants = variants.filter(CardVariant.id == variant_id)
    targets = variants.all()
    images = {}
    for kind, key in [('manual', image_key(card_id, variant_id)), ('downloaded', downloaded_key(card_id, variant_id) if variant_id is not None else None)]:
        row = db.query(ImageCache).filter(ImageCache.image_key == key).first() if key else None
        images[kind] = row is not None
        if row:
            db.add(ImageCache(image_key=f'{IMAGE_PREFIX}{identifier}:{kind}', data=row.data, content_type=row.content_type))
    card = db.get(Card, card_id)
    data = {'id': identifier, 'card_id': card_id, 'card_name': card.name if card else card_id, 'number': card.number if card else None,
            'variant_id': variant_id, 'variant': next((variant.name for variant in targets if variant.id == variant_id), 'All variants / default image'),
            'action': action, 'created_at': dt.datetime.now(dt.timezone.utc).isoformat(), 'images': images,
            'reviews': {str(variant.id): record(db, variant.id) for variant in targets}}
    db.add(Setting(key=PREFIX + identifier, value=json.dumps(data)))
    logger.debug('Artwork history saved action=%s card_id=%s variant_id=%s history_id=%s', action, card_id, variant_id, identifier)
    return data


def get(db, identifier):
    row = db.get(Setting, PREFIX + identifier)
    return json.loads(row.value) if row else None


def restore(db, entry):
    from services.card_image_overrides import image_key
    from services.variant_artwork_store import PREFIX as REVIEW_PREFIX, image_key as downloaded_key
    snapshot(db, entry['card_id'], entry['variant_id'], 'Undo: ' + entry['action'])
    for kind, key in [('manual', image_key(entry['card_id'], entry['variant_id'])), ('downloaded', downloaded_key(entry['card_id'], entry['variant_id']) if entry['variant_id'] is not None else None)]:
        if key is None:
            continue
        saved = db.query(ImageCache).filter(ImageCache.image_key == f"{IMAGE_PREFIX}{entry['id']}:{kind}").first()
        current = db.query(ImageCache).filter(ImageCache.image_key == key).first()
        if saved:
            if current is None:
                current = ImageCache(image_key=key)
                db.add(current)
            current.data, current.content_type, current.cached_at = saved.data, saved.content_type, dt.datetime.utcnow()
        elif current is not None:
            db.delete(current)
    for variant_id, value in entry['reviews'].items():
        target = db.get(CardVariant, int(variant_id))
        if target is None or target.card_id != entry['card_id']:
            continue
        row = db.get(Setting, REVIEW_PREFIX + variant_id)
        if value:
            if row is None:
                row = Setting(key=REVIEW_PREFIX + variant_id)
                db.add(row)
            row.value = json.dumps({**value, 'updated_at': dt.datetime.now(dt.timezone.utc).isoformat()})
        elif row:
            db.delete(row)
    from services.image_hash_scanner import mark_card_changed
    mark_card_changed(db, entry['card_id'])
    db.flush()
    db.commit()
    logger.debug('Artwork change undone history_id=%s card_id=%s', entry['id'], entry['card_id'])
