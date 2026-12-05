"""Repair verified primary expansions, preserving reprint-list memberships."""

from datetime import datetime, timezone
import hashlib
import json
import logging
import os
from pathlib import Path

from sqlalchemy.orm import Session
from sqlalchemy import update
from models import Card, Set, Setting
from services.sqlite_database import create_snapshot

logger = logging.getLogger(__name__)


def packaged_assignments():
    return json.loads((Path(__file__).resolve().parent.parent / 'static' / 'primary_set_assignments.json').read_text(encoding='utf-8'))


def repair_primary_sets(engine, *, catalogue=None, apply=True, backup_dir=None):
    """One atomic, offline update; no checklist/variant/image/ownership changes."""
    data = catalogue if catalogue is not None else packaged_assignments()
    revision = hashlib.sha256(json.dumps(data['cards'], sort_keys=True).encode()).hexdigest()[:20]
    marker = 'primary_set_repair:' + revision
    report = {'status': 'dry_run', 'verified_cards': len(data['cards']), 'cards_reassigned': 0, 'sets_added': 0, 'backup': None}
    with Session(engine, autoflush=False) as db:
        if apply:
            db.connection().exec_driver_sql('BEGIN IMMEDIATE')
            if db.get(Setting, marker):
                return {**report, 'status': 'already_applied'}
        # A complete scan is cheap and avoids exceeding SQLite parameter limits.
        cards = db.query(Card.id, Card.set_id, Card.lang).filter(Card.is_custom.is_(False))
        changes = [(card, data['cards'][card.id]) for card in cards
                   if card.id in data['cards'] and card.set_id != data['cards'][card.id]]
        sets = {(row.tcg_set_id or row.id, row.lang): row for row in db.query(Set)}
        missing = {}
        for card, destination in changes:
            if (destination, card.lang) not in sets:
                key = f'{destination}_{card.lang}'
                definition = data.get('sets', {}).get(key)
                if not definition or definition['tcg_set_id'] != destination or definition['lang'] != card.lang:
                    raise ValueError(f'Unverified destination {key}; repair rolled back')
                missing[key] = definition
        report.update(cards_reassigned=len(changes), sets_added=len(missing))
        if not apply:
            return report
        if changes:
            path = engine.url.database
            if not path or path == ':memory:':
                raise ValueError('Primary expansion repair needs a file-backed database for its backup')
            directory = Path(backup_dir or os.getenv('BACKUP_DIR') or Path(path).resolve().parent.parent / 'backups')
            stamp = datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S%fZ')
            report['backup'] = str(create_snapshot(engine, directory / f'before-primary-set-repair-{stamp}.sqlite3'))
        for key, definition in missing.items():
            db.add(Set(id=key, **definition))
        if changes:
            db.execute(update(Card), [{'id': card.id, 'set_id': destination} for card, destination in changes])
        report['status'] = 'applied'
        db.add(Setting(key=marker, value=json.dumps(report)))
        db.commit()
    logger.info('Verified primary expansion repair: %s', report)
    return report
