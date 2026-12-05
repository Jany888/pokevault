"""Trade Binder designation in existing user settings; no schema changes."""

import json
import logging
import os
from datetime import datetime, timezone
from pathlib import Path
from sqlalchemy import and_, cast, literal, String
from sqlalchemy.orm import Session, object_session

from models import Binder, ChecklistEntry, Setting, UserSetting

PREFIX = 'trade_binder:'
STOCK_REVISION = 'trade_binder_stock:1'
logger = logging.getLogger(__name__)


def stock_quantity(required, owned):
    """Keep known stock; old zero-owned entries use their recorded copy count."""
    return owned if owned > 0 else required


def normalize_stock(db, binder):
    from services.checklist_quantities import binder_target_quantity, save_binder_targets
    entries = db.query(ChecklistEntry).filter(ChecklistEntry.binder_id == binder.id).all()
    if not entries:
        return 0
    changed = 0
    original_targets = {}
    for entry in entries:
        target = binder_target_quantity(entry)
        quantity = stock_quantity(target, entry.owned_quantity)
        original_targets[entry.variant_id] = (target, quantity)
        if (entry.required_quantity, entry.owned_quantity) != (quantity, quantity):
            entry.required_quantity = entry.owned_quantity = quantity
            changed += 1
    save_binder_targets(db, binder, original_targets, preserve=True)
    return changed


def trade_binder_ids(db, user_id):
    key = (PREFIX, user_id)
    if key not in db.info:
        rows = db.query(UserSetting.key).filter(UserSetting.user_id == user_id,
            UserSetting.key.startswith(PREFIX, autoescape=True), UserSetting.value == 'true')
        db.info[key] = {int(value[len(PREFIX):]) for (value,) in rows if value[len(PREFIX):].isdigit()}
    return db.info[key]


def is_trade_binder(binder):
    if binder.binder_type != 'binder':
        return False
    db = object_session(binder)
    return db is not None and binder.id in trade_binder_ids(db, binder.user_id)


def set_trade_binder(db, binder, enabled):
    key = PREFIX + str(binder.id)
    row = db.query(UserSetting).filter(UserSetting.user_id == binder.user_id, UserSetting.key == key).first()
    if enabled:
        if row is None:
            db.add(UserSetting(user_id=binder.user_id, key=key, value='true'))
        else:
            row.value = 'true'
        normalize_stock(db, binder)
    elif row is not None:
        db.delete(row)
    db.info.pop((PREFIX, binder.user_id), None)


def upgrade_trade_binder_stock(engine, *, apply=True, backup_dir=None):
    """Back up and normalize existing trade inventory once; no schema changes."""
    from services.sqlite_database import create_snapshot
    report = {'status': 'dry_run', 'entries_updated': 0, 'backup': None}
    with Session(engine, autoflush=False) as db:
        if apply:
            db.connection().exec_driver_sql('BEGIN IMMEDIATE')
            if db.get(Setting, STOCK_REVISION):
                return {**report, 'status': 'already_applied'}
        binders = db.query(Binder).join(UserSetting, and_(UserSetting.user_id == Binder.user_id,
            UserSetting.key == literal(PREFIX) + cast(Binder.id, String), UserSetting.value == 'true'
        )).filter(Binder.binder_type == 'binder').all()
        for binder in binders:
            report['entries_updated'] += db.query(ChecklistEntry).filter(ChecklistEntry.binder_id == binder.id,
                (ChecklistEntry.required_quantity != ChecklistEntry.owned_quantity) | (ChecklistEntry.owned_quantity == 0)).count()
        if not apply:
            return report
        if report['entries_updated']:
            path = engine.url.database
            if not path or path == ':memory:':
                raise ValueError('Trade Binder stock upgrade requires a file-backed database for its backup')
            directory = Path(backup_dir or os.getenv('BACKUP_DIR') or Path(path).resolve().parent.parent / 'backups')
            stamp = datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S%fZ')
            report['backup'] = str(create_snapshot(engine, directory / f'before-trade-binder-stock-{stamp}.sqlite3'))
        for binder in binders:
            normalize_stock(db, binder)
        report['status'] = 'applied'
        db.add(Setting(key=STOCK_REVISION, value=json.dumps(report)))
        db.commit()
    logger.info('Trade Binder stock upgrade: %s', report)
    return report
