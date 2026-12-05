"""Repair legacy Prize Pack enrollment without guessing ambiguous ownership."""
import datetime as dt
import json
import logging
import os
from pathlib import Path

from sqlalchemy import func, or_
from sqlalchemy.orm import Session, joinedload

from models import Binder, Card, CardVariant, ChecklistEntry, Set, Setting
from services.catalogue_membership import collection_variant_matches, prize_pack_name
from services.sqlite_database import create_snapshot

logger = logging.getLogger(__name__)


def repair_prize_collections(engine, *, apply=True, backup_dir=None, primary_assignments=None):
    report = {'entries_moved': 0, 'entries_merged': 0, 'empty_entries_removed': 0, 'unresolved_owned_entries': [], 'backup': None}
    with Session(engine, autoflush=False) as db:
        if apply and engine.dialect.name == 'sqlite':
            db.connection().exec_driver_sql('BEGIN IMMEDIATE')
        sets = {row.id: row for row in db.query(Set)}
        prizes = {key: row for key, row in sets.items() if prize_pack_name(row.name)}
        primary_sets = {(row.tcg_set_id or row.id, row.lang): row for row in sets.values()}
        entries = db.query(ChecklistEntry).join(Binder).join(CardVariant).options(
            joinedload(ChecklistEntry.binder), joinedload(ChecklistEntry.variant).joinedload(CardVariant.card),
        ).filter(Binder.binder_type == 'collection', CardVariant.is_custom.is_(False), or_(
            Binder.catalogue_set_id.in_(prizes), CardVariant.name.startswith('Play!', autoescape=True))).all()
        manifests = {}
        for key, value in db.query(Setting.key, Setting.value).filter(Setting.key.in_(['sync_manifest:' + key for key in prizes])):
            try:
                values = json.loads(value)
                manifests[key.removeprefix('sync_manifest:')] = set(values) if isinstance(values, list) else set()
            except (ValueError, TypeError):
                pass
        changes = []
        for entry in entries:
            card, current = entry.variant.card, sets.get(entry.binder.catalogue_set_id)
            primary = (primary_assignments or {}).get(card.id, card.set_id)
            if not current or collection_variant_matches(current, entry.variant.name, primary_set_id=primary):
                continue
            if not entry.owned_quantity:
                changes.append((entry, None))
                continue
            if prize_pack_name(entry.variant.name):
                destinations = [row for key, row in prizes.items() if row.lang == card.lang and card.id in manifests.get(key, set())]
                destination = destinations[0] if len(destinations) == 1 else None
            else:
                destination = primary_sets.get((primary, card.lang))
                if destination and prize_pack_name(destination.name):
                    destination = None
            if destination is None:
                report['unresolved_owned_entries'].append(entry.id)
            else:
                changes.append((entry, destination))
        report['entries_to_repair'] = len(changes)
        report['owned_entries_to_move'] = sum(destination is not None for _, destination in changes)
        report['empty_entries_to_remove'] = sum(destination is None for _, destination in changes)
        if not apply or not changes:
            return report
        path = engine.url.database
        if not path or path == ':memory:':
            raise ValueError('Prize Pack repair needs a file-backed database for its safety backup')
        directory = Path(backup_dir or os.getenv('BACKUP_DIR') or Path(path).resolve().parent.parent / 'backups')
        stamp = dt.datetime.now(dt.timezone.utc).strftime('%Y%m%dT%H%M%S%fZ')
        report['backup'] = str(create_snapshot(engine, directory / f'before-prize-collection-repair-{stamp}.sqlite3'))
        before = db.query(func.coalesce(func.sum(ChecklistEntry.owned_quantity), 0)).scalar()
        binders = {(row.user_id, row.catalogue_set_id): row for row in db.query(Binder).filter(Binder.binder_type == 'collection')}
        for entry, destination in changes:
            if destination is None:
                db.delete(entry)
                report['empty_entries_removed'] += 1
                continue
            key = entry.binder.user_id, destination.id
            target_list = binders.get(key)
            if target_list is None:
                target_list = Binder(user_id=key[0], catalogue_set_id=key[1], binder_type='collection', name=destination.name)
                db.add(target_list)
                db.flush()
                binders[key] = target_list
            target = db.query(ChecklistEntry).filter_by(binder_id=target_list.id, variant_id=entry.variant_id).first()
            if target:
                owned = target.owned_quantity + entry.owned_quantity
                if owned > 99:
                    raise ValueError(f'Merging entry {entry.id} would exceed 99 owned copies; repair rolled back')
                target.required_quantity = max(1, owned)
                target.owned_quantity = owned
                db.delete(entry)
                report['entries_merged'] += 1
            else:
                entry.binder = target_list
                entry.required_quantity = max(1, entry.owned_quantity)
                report['entries_moved'] += 1
            db.flush()
        if db.query(func.coalesce(func.sum(ChecklistEntry.owned_quantity), 0)).scalar() != before:
            raise ValueError('Ownership changed; Prize Pack repair rolled back')
        db.commit()
    logger.info('Prize Pack collection repair: %s', report)
    return report
