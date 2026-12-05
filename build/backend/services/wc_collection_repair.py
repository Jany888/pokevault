"""Offline, backed-up correction of legacy WC list assignments on existing installs."""

from datetime import datetime, timezone
from functools import lru_cache
import json
import logging
import os
from pathlib import Path

from sqlalchemy import func, or_
from sqlalchemy.orm import Session, joinedload

from models import Binder, Card, CardVariant, ChecklistEntry, Set, Setting
from services.catalogue_membership import collection_variant_matches, wc_deck_key
from services.sqlite_database import create_snapshot

logger = logging.getLogger(__name__)
REPAIR_KEY = 'wc_collection_membership_repair_v1'


@lru_cache(maxsize=1)
def verified_catalogue():
    return json.loads((Path(__file__).resolve().parent.parent / 'static' / 'wc_collection_membership.json').read_text(encoding='utf-8'))


def repair_wc_collections(engine, *, apply=True, backup_dir=None, catalogue=None):
    """No remote calls or schema changes. One atomic repair, guarded by revision."""
    if engine.dialect.name != 'sqlite':
        return {'status': 'unsupported_database'}
    data = catalogue if catalogue is not None else verified_catalogue()
    language = data['language']
    wc_ids = set(data['collections'])
    report = {'status': 'applied' if apply else 'dry_run', 'cards_reassigned': 0,
              'entries_moved': 0, 'entries_merged': 0, 'empty_entries_removed': 0,
              'memberships_repaired': 0, 'sets_added': 0, 'backup': None}
    with Session(engine, autoflush=False) as db:
        if apply:
            db.connection().exec_driver_sql('BEGIN IMMEDIATE')
        if db.get(Setting, REPAIR_KEY):
            return {**report, 'status': 'already_applied'}
        sets = db.query(Set).filter(Set.lang == language).all()
        by_source = {(row.tcg_set_id or row.id): row for row in sets}
        by_deck = {wc_deck_key(row.name): row for row in sets if wc_deck_key(row.name)}
        by_id = {row.id: row for row in sets}
        cards = db.query(Card).filter(Card.lang == language, Card.is_custom.is_(False),
                                      Card.tcg_card_id.in_(data['cards'])).all()
        changes = [card for card in cards if card.set_id in wc_ids and data['cards'][card.tcg_card_id] != card.set_id]
        entries = db.query(ChecklistEntry).join(Binder).join(CardVariant).join(Card).options(
            joinedload(ChecklistEntry.binder), joinedload(ChecklistEntry.variant).joinedload(CardVariant.card),
        ).filter(Binder.binder_type == 'collection', Card.lang == language, Card.is_custom.is_(False),
                 CardVariant.is_custom.is_(False), or_(Card.tcg_card_id.in_(data['cards']), CardVariant.name.startswith('WC Deck '))).all()
        invalid = []
        for entry in entries:
            current_set = by_id.get(entry.binder.catalogue_set_id)
            primary = data['cards'].get(entry.variant.card.tcg_card_id, entry.variant.card.set_id)
            if current_set and not collection_variant_matches(current_set, entry.variant.name, primary_set_id=primary):
                invalid.append((entry, primary))
        manifests = {}
        known = {card.id for card in cards}
        for source_id, definition in data['collections'].items():
            row = by_source.get(source_id)
            if row is None:
                continue
            expected = {f'{card_id}_{language}' for card_id in definition['cards']} & known
            saved = db.get(Setting, f'sync_manifest:{row.id}')
            try:
                values = json.loads(saved.value) if saved else []
                old = {value for value in values if isinstance(value, str)} if isinstance(values, list) else set()
            except (TypeError, ValueError):
                old = set()
            # Keep historical members so a source catalogue change cannot hide
            # a saved WC printing. Variant scoping keeps regular finishes out.
            if expected - old:
                manifests[row.id] = (saved, sorted(old | expected))
        report.update(cards_reassigned=len(changes), memberships_repaired=len(manifests))
        if not apply:
            report['entries_to_reassign'] = len(invalid)
            return report
        if changes or invalid or manifests:
            db_path = engine.url.database
            if not db_path or db_path == ':memory:':
                raise ValueError('WC repair requires a file-backed database for its safety backup')
            directory = Path(backup_dir or os.getenv('BACKUP_DIR') or Path(db_path).resolve().parent.parent / 'backups')
            stamp = datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S%fZ')
            report['backup'] = str(create_snapshot(engine, directory / f'before-wc-collection-repair-{stamp}.sqlite3'))
        owned_before = db.query(func.coalesce(func.sum(ChecklistEntry.owned_quantity), 0)).scalar()

        def ensure_set(source_id):
            if source_id not in by_source:
                info = data['sets'].get(source_id)
                if not info:
                    raise ValueError(f'Unverified destination expansion {source_id}; repair rolled back')
                row = Set(id=f'{source_id}_{language}', tcg_set_id=source_id, lang=language, **info)
                db.add(row)
                db.flush()
                by_source[source_id] = row
                by_id[row.id] = row
                if wc_deck_key(row.name):
                    by_deck[wc_deck_key(row.name)] = row
                report['sets_added'] += 1
            return by_source[source_id]

        for card in changes:
            original = data['cards'][card.tcg_card_id]
            ensure_set(original)
            card.set_id = original
        for set_id, (saved, members) in manifests.items():
            if saved:
                saved.value = json.dumps(members)
            else:
                db.add(Setting(key=f'sync_manifest:{set_id}', value=json.dumps(members)))
        destinations = {(row.user_id, row.catalogue_set_id): row for row in db.query(Binder).filter(Binder.binder_type == 'collection')}
        existing = {(entry.binder.user_id, entry.binder.catalogue_set_id, entry.variant_id): entry for entry in entries}
        for entry, primary in invalid:
            deck = wc_deck_key(entry.variant.name)
            if deck:
                destination = by_deck.get(deck)
                if destination is None:
                    source_id = next((key for key, info in data['collections'].items() if wc_deck_key(info['name']) == deck), None)
                    if source_id is None:
                        raise ValueError(f'Unverified WC variant destination for entry {entry.id}; repair rolled back')
                    destination = ensure_set(source_id)
            else:
                destination = ensure_set(primary)
            user_id = entry.binder.user_id
            target_list = destinations.get((user_id, destination.id))
            # Unowned, incorrectly auto-enrolled definitions need no new list.
            # Opening the right collection enrolls its complete valid checklist.
            if entry.owned_quantity == 0:
                db.delete(entry)
                report['empty_entries_removed'] += 1
                continue
            if target_list is None:
                target_list = Binder(user_id=user_id, name=destination.name, binder_type='collection', catalogue_set_id=destination.id)
                db.add(target_list)
                db.flush()
                destinations[user_id, destination.id] = target_list
            target = existing.get((user_id, destination.id, entry.variant_id))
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
                existing[user_id, destination.id, entry.variant_id] = entry
                report['entries_moved'] += 1
        db.flush()
        owned_after = db.query(func.coalesce(func.sum(ChecklistEntry.owned_quantity), 0)).scalar()
        if owned_before != owned_after:
            raise ValueError('Ownership total changed; WC repair rolled back')
        db.add(Setting(key=REPAIR_KEY, value=json.dumps(report)))
        db.commit()
        logger.info('WC collection repair: %s', json.dumps(report))
        return report
