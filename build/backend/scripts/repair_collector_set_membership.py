"""Restore canonical expansion IDs without replacing cards or personal data.

Dry run:
  python scripts/repair_collector_set_membership.py --database /app/db/pokevault.sqlite3 --set tcgc11645 --set tcgc11680
Add --apply to back up the database and apply only the displayed set-ID changes.
"""

import argparse
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path
import re
import sqlite3
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from services import tcgcollector


def repair_plan(db, sets, language):
    canonical = {}
    for set_id in sets:
        payload = tcgcollector.set_cards(set_id, language, prices=False)
        if not payload or not isinstance(payload.get('cards'), list):
            raise ValueError(f'Could not verify the source card list for {set_id}')
        for card in payload['cards']:
            card_id = f"{card['id']}_{language}"
            primary = card.get('set', {}).get('id')
            if not primary:
                raise ValueError(f'Missing original expansion for {card_id}')
            if card_id in canonical and canonical[card_id] != primary:
                raise ValueError(f'Conflicting original expansions for {card_id}')
            canonical[card_id] = primary
    changes = []
    for card_id, primary in sorted(canonical.items()):
        row = db.execute('SELECT name, number, set_id FROM cards WHERE id=? AND lang=? AND is_custom=0', (card_id, language)).fetchone()
        if row is None or row[2] == primary:
            continue
        if db.execute('SELECT 1 FROM sets WHERE (tcg_set_id=? OR id=?) AND lang=?', (primary, primary, language)).fetchone() is None:
            raise ValueError(f'Original expansion {primary} is not in the local catalogue')
        changes.append((card_id, row[0], row[1], row[2], primary))
    return changes


def apply_plan(path, changes, backup_dir):
    if not changes:
        return None
    backup_dir.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S%fZ')
    backup = backup_dir / f'before-reprint-membership-{stamp}.sqlite3'
    with closing(sqlite3.connect(path.as_uri() + '?mode=rw', uri=True)) as db:
        # SQLite backup includes committed WAL contents, unlike copying the file.
        with closing(sqlite3.connect(backup)) as target:
            db.backup(target)
        db.execute('PRAGMA foreign_keys=ON')
        db.execute('BEGIN IMMEDIATE')
        try:
            for card_id, _name, _number, previous, primary in changes:
                result = db.execute('UPDATE cards SET set_id=? WHERE id=? AND set_id IS ? AND is_custom=0', (primary, card_id, previous))
                if result.rowcount != 1:
                    raise ValueError(f'{card_id} changed after verification; no repairs applied')
            db.commit()
        except BaseException:
            db.rollback()
            raise
    return backup


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--database', type=Path, help='SQLite file; defaults to the application database, including legacy filename fallback')
    parser.add_argument('--set', dest='sets', action='append', default=[], help='Collector set ID, e.g. tcgc11645')
    parser.add_argument('--all-reprints', action='store_true', help='Verify all downloaded Play! Prize Pack and WC Deck source collections')
    parser.add_argument('--language', choices=tuple(tcgcollector.REGIONS), default='en')
    parser.add_argument('--backup-dir', type=Path)
    parser.add_argument('--apply', action='store_true')
    args = parser.parse_args()
    if args.database:
        path = args.database.resolve()
    else:
        from database import engine
        if engine.url.get_backend_name() != 'sqlite':
            parser.error('This repair command requires SQLite')
        path = Path(engine.url.database).resolve()
    if not path.is_file() or any(not re.fullmatch(r'tcgc\d+', value) for value in args.sets):
        parser.error('Provide an existing SQLite database and valid tcgc set IDs')
    with closing(sqlite3.connect(path.as_uri() + '?mode=ro', uri=True)) as db:
        db.execute('PRAGMA query_only=ON')
        if args.all_reprints:
            args.sets.extend(row[0] for row in db.execute("SELECT tcg_set_id FROM sets WHERE lang=? AND (name LIKE 'Play!%Prize Pack%' OR name LIKE 'WC Deck %')", (args.language,)))
        args.sets = sorted(set(args.sets))
        if not args.sets:
            parser.error('Choose --set or --all-reprints')
        changes = repair_plan(db, args.sets, args.language)
    for card_id, name, number, previous, primary in changes:
        print(f'{card_id}: {name} #{number}: {previous} -> {primary}')
    print(f'{len(changes)} expansion assignments verified; card IDs, ownership, variants and images are preserved.')
    if args.apply:
        backup = apply_plan(path, changes, (args.backup_dir or path.parent.parent / 'backups').resolve())
        print(f'Applied. Backup: {backup}' if backup else 'No primary assignment changes needed.')
        from services.sqlite_database import create_sqlite_engine
        from services.prize_collection_repair import repair_prize_collections
        engine = create_sqlite_engine('sqlite:///' + path.as_posix())
        try:
            print('Collection enrollment:', repair_prize_collections(engine, backup_dir=args.backup_dir))
        finally:
            engine.dispose()
    else:
        from sqlalchemy import create_engine
        from services.prize_collection_repair import repair_prize_collections
        engine = create_engine('sqlite://', creator=lambda: sqlite3.connect(path.as_uri() + '?mode=ro', uri=True))
        try:
            print('Collection enrollment preview:', repair_prize_collections(engine, apply=False, primary_assignments={row[0]: row[4] for row in changes}))
        finally:
            engine.dispose()
        print('Dry run. Add --apply to create a backup and apply these changes.')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
