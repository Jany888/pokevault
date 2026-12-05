"""Inspect the packaged WC collection repair; --apply backs up and repairs it."""

import argparse
import json
from pathlib import Path


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--database', type=Path, help='Existing SQLite file; otherwise use the application database')
    parser.add_argument('--backup-dir', type=Path)
    parser.add_argument('--apply', action='store_true')
    args = parser.parse_args()
    if args.database:
        path = args.database.resolve()
        if not path.is_file():
            parser.error('Choose an existing database; this command does not create one')
        from services.sqlite_database import create_sqlite_engine
        engine = create_sqlite_engine(f'sqlite:///{path.as_posix()}')
    else:
        from database import engine
    from services.wc_collection_repair import repair_wc_collections
    print(json.dumps(repair_wc_collections(engine, apply=args.apply, backup_dir=args.backup_dir), indent=2))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
