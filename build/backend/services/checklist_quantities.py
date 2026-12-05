"""Independent binder copy targets while preserving existing SQLite constraints."""

from sqlalchemy.orm import object_session

from models import UserSetting

PREFIX = 'binder_required_target:'


def _key(binder_id, variant_id):
    return f'{PREFIX}{binder_id}:{variant_id}'


def _targets(db, user_id):
    cache_key = (PREFIX, user_id)
    if cache_key not in db.info:
        values = {}
        for key, value in db.query(UserSetting.key, UserSetting.value).filter(
            UserSetting.user_id == user_id, UserSetting.key.startswith(PREFIX, autoescape=True),
        ):
            try:
                quantity = int(value)
            except (ValueError, TypeError):
                continue
            if 1 <= quantity <= 99:
                values[key] = quantity
        db.info[cache_key] = values
    return db.info[cache_key]


def binder_target_quantity(entry):
    db = object_session(entry)
    if db is None:
        return entry.required_quantity
    return _targets(db, entry.binder.user_id).get(_key(entry.binder_id, entry.variant_id), entry.required_quantity)


def required_quantity(entry):
    from services.trade_binders import is_trade_binder
    if is_trade_binder(entry.binder):
        return entry.owned_quantity
    if entry.binder.binder_type == 'collection':
        return 1
    if entry.binder.binder_type == 'binder' and entry.owned_quantity >= entry.required_quantity:
        db = object_session(entry)
        if db is not None:
            return _targets(db, entry.binder.user_id).get(_key(entry.binder_id, entry.variant_id), entry.required_quantity)
    return entry.required_quantity


def save_binder_targets(db, binder, quantities, *, preserve=False):
    """Batch targets, retaining planning goals while a binder holds trade stock."""
    wanted = {_key(binder.id, variant_id): required for variant_id, (required, owned) in quantities.items() if owned > required or preserve and owned != required}
    # New normal entries have no metadata; only surplus needs an extra write.
    if not wanted and not _targets(db, binder.user_id):
        return
    keys = [_key(binder.id, variant_id) for variant_id in quantities]
    rows = {}
    for start in range(0, len(keys), 500):
        rows.update({row.key: row for row in db.query(UserSetting).filter(
            UserSetting.user_id == binder.user_id, UserSetting.key.in_(keys[start:start + 500]),
        )})
    for key in keys:
        row = rows.get(key)
        if key in wanted:
            if row is None:
                db.add(UserSetting(user_id=binder.user_id, key=key, value=str(wanted[key])))
            else:
                row.value = str(wanted[key])
        elif row is not None:
            db.delete(row)
    db.info.pop((PREFIX, binder.user_id), None)


def clear_binder_targets(db, binder, variant_id=None):
    query = db.query(UserSetting).filter(UserSetting.user_id == binder.user_id)
    query = query.filter(UserSetting.key == _key(binder.id, variant_id)) if variant_id is not None else query.filter(
        UserSetting.key.startswith(f'{PREFIX}{binder.id}:', autoescape=True))
    query.delete(synchronize_session=False)
    db.info.pop((PREFIX, binder.user_id), None)
