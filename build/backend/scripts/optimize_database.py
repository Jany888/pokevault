"""Inspect or add performance indexes without changing cards or user data.

Run inside the application container:
  python -m scripts.optimize_database
  python -m scripts.optimize_database --apply
"""

import argparse
import datetime as dt
import json
import os
from pathlib import Path


def optimize(engine, metadata, *, apply=False, backup_dir=None):
    from services.sqlite_database import create_snapshot, validate_schema, validate_snapshot
    from services.sqlite_performance import ensure_indexes, missing_indexes
    if not engine.url.database or engine.url.database == ':memory:':
        raise ValueError('Optimization requires an existing file-backed SQLite database')
    path = Path(engine.url.database).resolve()
    if not path.is_file():
        raise ValueError(f"Database not found: {path}")
    with engine.connect() as connection:
        validate_schema(connection, metadata)
        planned = [index.name for index in missing_indexes(connection, metadata)]
        integrity = connection.exec_driver_sql("PRAGMA quick_check").scalars().all()
        if integrity != ['ok']:
            raise ValueError("Database integrity check failed; no optimization applied")
    result = {"database": str(path), "integrity": "ok", "missing_indexes": planned, "applied": False}
    if not apply:
        return result
    directory = Path(backup_dir or os.getenv('BACKUP_DIR', '/app/backups')).resolve()
    timestamp = dt.datetime.now(dt.timezone.utc).strftime('%Y%m%d_%H%M%S_%f')
    backup = directory / f'before_optimize_{timestamp}.sqlite3'
    create_snapshot(engine, backup)
    validate_snapshot(backup, metadata)
    with engine.begin() as connection:
        connection.exec_driver_sql("BEGIN IMMEDIATE")
        result['created_indexes'] = ensure_indexes(connection, metadata)
        connection.exec_driver_sql("PRAGMA analysis_limit=1000")
        connection.exec_driver_sql("PRAGMA optimize=0x10002")
    result.update(applied=True, backup=str(backup))
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--apply', action='store_true', help='Back up, then add missing indexes and refresh planner statistics')
    parser.add_argument('--backup-dir', type=Path)
    args = parser.parse_args()
    from database import Base, engine
    import models  # Register the schema only; do not initialize or seed it.
    try:
        print(json.dumps(optimize(engine, Base.metadata, apply=args.apply, backup_dir=args.backup_dir), indent=2))
    except (ValueError, RuntimeError) as error:
        parser.exit(1, f'{error}\n')
    finally:
        engine.dispose()


if __name__ == '__main__':
    main()
