"""Reversible per-collection variant visibility using existing user settings."""

import hashlib
import json
from sqlalchemy import insert

from sqlalchemy.orm import object_session

from models import UserSetting

PREFIX = 'collection_hidden:'


def _key(entry):
    return hidden_key(entry.binder.catalogue_set_id, entry.binder_id, entry.variant.card_id, entry.variant.normalized_name)


def hidden_key(set_id, binder_id, card_id, variant_key):
    identity = [set_id or f'list:{binder_id}', card_id, variant_key]
    return PREFIX + hashlib.sha256(json.dumps(identity, ensure_ascii=True).encode()).hexdigest()


def hidden_keys(db, user_id):
    cache_key = (PREFIX, user_id)
    if cache_key not in db.info:
        db.info[cache_key] = {key for (key,) in db.query(UserSetting.key).filter(
            UserSetting.user_id == user_id,
            UserSetting.key.startswith(PREFIX, autoescape=True), UserSetting.value == 'true',
        )}
    return db.info[cache_key]


def is_hidden(entry):
    if entry.binder.binder_type != 'collection':
        return False
    db = object_session(entry)
    if db is None:
        return False
    return _key(entry) in hidden_keys(db, entry.binder.user_id)


def set_hidden(db, entry, hidden):
    key = _key(entry)
    row = db.query(UserSetting).filter(UserSetting.user_id == entry.binder.user_id, UserSetting.key == key).first()
    if hidden:
        if row is None:
            db.add(UserSetting(user_id=entry.binder.user_id, key=key, value='true'))
        else:
            row.value = 'true'
    elif row is not None:
        db.delete(row)
    db.info.pop((PREFIX, entry.binder.user_id), None)


def set_hidden_many(db, entries, hidden):
    """Update a selection in bounded queries, preserving unrelated visibility."""
    if not entries:
        return
    user_id = entries[0].binder.user_id
    keys = [_key(entry) for entry in entries]
    rows = {}
    for start in range(0, len(keys), 500):
        rows.update({row.key: row for row in db.query(UserSetting).filter(UserSetting.user_id == user_id,
            UserSetting.key.in_(keys[start:start + 500]))})
    additions = []
    for key in keys:
        row = rows.get(key)
        if hidden:
            if row is None:
                additions.append({'user_id': user_id, 'key': key, 'value': 'true'})
            else:
                row.value = 'true'
        elif row is not None:
            db.delete(row)
    if additions:
        db.execute(insert(UserSetting), additions)
    db.info.pop((PREFIX, user_id), None)
