"""Copy legacy disk/SQLite images into the persistent card-image folder.

python scripts/migrate_card_images.py --to-root /app/data/card-images
Optionally add --from-root /app/db/card-images for an old disk cache.
The database and source files are read-only; valid destination images win.
"""
import argparse
from contextlib import closing
import datetime as dt
from pathlib import Path
import sqlite3
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from services import card_image_files as files


def migrate(database, destination, sources=()):
    database, destination = Path(database).resolve(), Path(destination).resolve()
    copied = kept = invalid = 0
    def copy(key, data, kind, version=None):
        nonlocal copied, kept
        if files.read(key, root=destination):
            kept += 1
        else:
            files.write(key, data, kind, version=version, root=destination)
            copied += 1
    with closing(sqlite3.connect(database.as_uri() + '?mode=ro', uri=True)) as db:
        db.execute('PRAGMA query_only=ON')
        for key, data, kind, version in db.execute('SELECT image_key,data,content_type,cached_at FROM image_cache'):
            if data and key.startswith(('card:', 'set:', 'uploaded-art:', 'downloaded-variant-art:', 'source:', 'product:')):
                copy(key, data, kind, dt.datetime.fromisoformat(version) if version else None)
    for source in sources:
        source = source.resolve()
        if source == destination:
            continue
        for info in files.manifests(root=source):
            value = files.read(info['key'], root=source)
            if value:
                copy(info['key'], *value, version=info.get('version'))
            else:
                invalid += 1
    return {'copied': copied, 'already_saved': kept, 'invalid_source_files': invalid, 'destination': str(destination), 'database_changed': False}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--database', type=Path)
    parser.add_argument('--to-root', type=Path, required=True)
    parser.add_argument('--from-root', type=Path, action='append', default=[])
    args = parser.parse_args()
    if args.database is None:
        from database import engine
        args.database = Path(engine.url.database)
    database = args.database.resolve()
    if not database.is_file():
        parser.error('Choose an existing SQLite database')
    print(migrate(database, args.to_root.resolve(), args.from_root))


if __name__ == '__main__':
    main()
