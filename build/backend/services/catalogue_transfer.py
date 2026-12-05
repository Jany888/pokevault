"""Portable, allowlisted catalogue seeds. Never export or restore personal tables."""
import datetime as dt
import hashlib
import json
import logging
import math
import sqlite3
from contextlib import closing
from pathlib import Path
from sqlalchemy import Boolean, Date, DateTime, Float, Integer, JSON, String

from models import Card, CardVariant, ImageCache, PriceHistory, Set, Setting
from services.card_visibility import get_configured_sync_languages

logger = logging.getLogger(__name__)
TABLES = (Set.__table__, Card.__table__, CardVariant.__table__, PriceHistory.__table__, ImageCache.__table__)
FORMAT = 'pokevault-catalogue-v1'
PRIVATE_CARD_FIELDS = {'custom_owner_id', 'custom_source_card_id', 'custom_image_url'}


def _columns(table):
    return [column.name for column in table.columns]


def _validate_row(table, row):
    for column in table.columns:
        value = row.get(column.name)
        if value is None:
            if not column.nullable and column.name != 'id':
                raise ValueError(f'Missing required {table.name}.{column.name}')
            continue
        kind = column.type
        if isinstance(kind, JSON):
            json.loads(value)
        elif isinstance(kind, DateTime):
            dt.datetime.fromisoformat(value)
        elif isinstance(kind, Date):
            dt.date.fromisoformat(value)
        elif isinstance(kind, String):
            if not isinstance(value, str) or kind.length and len(value) > kind.length:
                raise ValueError(f'Invalid text in {table.name}.{column.name}')
        elif isinstance(kind, Boolean):
            if value not in (0, 1):
                raise ValueError(f'Invalid boolean in {table.name}.{column.name}')
        elif isinstance(kind, Integer):
            if not isinstance(value, int):
                raise ValueError(f'Invalid number in {table.name}.{column.name}')
        elif isinstance(kind, Float) and (not isinstance(value, (float, int)) or not math.isfinite(value)):
            raise ValueError(f'Invalid price in {table.name}.{column.name}')


def _image_key(key, card_ids, set_ids, variants, include_uploads, card_hashes):
    parts = key.split(':')
    if len(parts) >= 3 and parts[0] in {'card', 'set'}:
        return key if parts[1] in (card_ids if parts[0] == 'card' else set_ids) else None
    if len(parts) == 3 and parts[0] == 'downloaded-variant-art':
        return key if (parts[1], parts[2]) in variants else None
    if include_uploads and parts[0] == 'uploaded-art' and len(parts) in {3, 4}:
        if parts[1] in card_hashes and (parts[-1] == 'default' or (parts[1], parts[-1]) in variants):
            return key
    return None


def export_catalogue(engine, destination, include_uploads=False, include_images=True, progress=None):
    counts = {}
    with closing(engine.raw_connection()) as pooled, closing(sqlite3.connect(destination)) as target:
        source = pooled.driver_connection
        source.execute('BEGIN')
        try:
            target.execute('CREATE TABLE catalogue_manifest (format TEXT NOT NULL, created_at TEXT NOT NULL)')
            target.execute('INSERT INTO catalogue_manifest VALUES (?, ?)', (FORMAT, dt.datetime.now(dt.timezone.utc).isoformat()))
            target.execute('CREATE TABLE catalogue_history (card_id TEXT, variant_key TEXT, points TEXT)')
            card_ids = {row[0] for row in source.execute('SELECT id FROM cards WHERE is_custom=0')}
            card_hashes = {hashlib.sha256(card.encode()).hexdigest() for card in card_ids}
            set_ids = {row[0] for row in source.execute('SELECT id FROM sets')}
            variants = {(hashlib.sha256(card.encode()).hexdigest(), str(variant)) for variant, card in source.execute('SELECT id, card_id FROM card_variants WHERE is_custom=0') if card in card_ids}
            for table in TABLES:
                columns = _columns(table)
                # No source SQL/schema is copied into the transferable file.
                definitions = ','.join(f'"{column.name}" {"BLOB" if column.name == "data" else ""}' for column in table.columns)
                target.execute(f'CREATE TABLE "{table.name}" ({definitions})')
                where = ''
                if table.name == 'image_cache':
                    where = " WHERE image_key LIKE 'card:%' OR image_key LIKE 'set:%' OR image_key LIKE 'downloaded-variant-art:%'" if include_images else ' WHERE 0'
                    if include_uploads:
                        where += " OR image_key LIKE 'uploaded-art:%'"
                total = source.execute(f'SELECT COUNT(*) FROM "{table.name}"{where}').fetchone()[0]
                scanned = 0
                if progress: progress(table.name, 0, total)
                cursor = source.execute(f'SELECT {",".join(columns)} FROM "{table.name}"{where}')
                count = 0
                while batch := cursor.fetchmany(250):
                    scanned += len(batch)
                    rows = []
                    for raw in batch:
                        row = dict(zip(columns, raw))
                        if table.name == 'cards':
                            if row['id'] not in card_ids:
                                continue
                            row.update({key: None for key in PRIVATE_CARD_FIELDS})
                            row['is_shared_template'] = 0
                        elif table.name in {'card_variants', 'price_history'}:
                            if row['card_id'] not in card_ids or table.name == 'card_variants' and row['is_custom']:
                                continue
                            if table.name == 'card_variants':
                                row['price_override'] = None
                        elif table.name == 'image_cache':
                            if not _image_key(row['image_key'], card_ids, set_ids, variants, include_uploads, card_hashes):
                                continue
                            if not include_images and not row['image_key'].startswith('uploaded-art:'):
                                continue
                        rows.append(tuple(row[column] for column in columns))
                    target.executemany(f'INSERT INTO "{table.name}" VALUES ({",".join("?" for _ in columns)})', rows)
                    count += len(rows)
                    if progress: progress(table.name, scanned, total)
                counts[table.name] = count
            if include_images:
                from services.card_image_files import for_database
                store = for_database(engine)
                existing = {row[0] for row in target.execute('SELECT image_key FROM image_cache')}
                columns = _columns(ImageCache.__table__)
                if progress: progress('listing_images', 0, 0)
                manifests = list(store.manifests())
                for position, info in enumerate(manifests):
                    if progress: progress('disk_images', position + 1, len(manifests))
                    key = info['key']
                    if key in existing or not _image_key(key, card_ids, set_ids, variants, include_uploads, card_hashes):
                        continue
                    cached = store.read(key)
                    if cached is None:
                        continue
                    data, kind = cached
                    row = {'id': None, 'image_key': key, 'data': data, 'content_type': kind, 'cached_at': info['updated_at']}
                    target.execute(f'INSERT INTO image_cache VALUES ({",".join("?" for _ in columns)})', tuple(row[column] for column in columns))
                    counts['image_cache'] += 1
                    existing.add(key)
            histories = 0
            for (value,) in source.execute("SELECT value FROM settings WHERE key LIKE 'tcgc_price_history:%'"):
                try:
                    entry = json.loads(value)
                    if entry.get('card_id') not in card_ids:
                        continue
                    points = [{'date': point['date'], 'usd': point['usd'], 'origin': 'TCGCollector sync'} for point in entry.get('points', [])]
                    target.execute('INSERT INTO catalogue_history VALUES (?,?,?)', (entry['card_id'], entry['variant_key'], json.dumps(points)))
                    histories += 1
                except (ValueError, KeyError, TypeError):
                    continue
            counts['catalogue_history'] = histories
            target.commit()
        finally:
            source.rollback()
    logger.debug('Catalogue export complete counts=%s corrected_artwork=%s', counts, include_uploads)
    return counts


def import_catalogue(db, path, enable_languages=True):
    """Merge missing records atomically; existing metadata, images and ownership win."""
    with closing(sqlite3.connect(Path(path).resolve().as_uri() + '?mode=ro', uri=True)) as source:
        source.execute('PRAGMA trusted_schema=OFF')
        schema = source.execute("SELECT name, type FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'").fetchall()
        allowed = {table.name for table in TABLES} | {'catalogue_manifest', 'catalogue_history'}
        if any(kind != 'table' or name not in allowed for name, kind in schema):
            raise ValueError('Select a catalogue export, not a personal database backup')
        if source.execute('SELECT format FROM catalogue_manifest').fetchall() != [(FORMAT,)]:
            raise ValueError('Unsupported catalogue format')
        if source.execute('PRAGMA quick_check').fetchall() != [('ok',)]:
            raise ValueError('Catalogue failed its integrity check')
        for table in TABLES:
            if [row[1] for row in source.execute(f'PRAGMA table_info("{table.name}")')] != _columns(table):
                raise ValueError('Catalogue columns do not match this app version')
        source.row_factory = sqlite3.Row
        connection = db.connection()
        connection.exec_driver_sql('BEGIN IMMEDIATE') if not connection.connection.driver_connection.in_transaction else None
        existing_custom = {row[0] for row in db.query(Card.id).filter(Card.is_custom.is_(True))}
        cards = {row['id'] for row in source.execute('SELECT id FROM cards WHERE is_custom=0')} - existing_custom
        set_ids = {row[0] for row in source.execute('SELECT id FROM sets')}
        card_hashes = {hashlib.sha256(card.encode()).hexdigest() for card in cards}
        variants, counts = {}, {}
        try:
            for table in TABLES:
                count = 0
                exported_variants = {(hashlib.sha256(value[0].encode()).hexdigest(), str(key)) for key, value in variants.items()}
                for raw in source.execute(f'SELECT * FROM "{table.name}"'):
                    row = dict(raw)
                    _validate_row(table, row)
                    if table.name == 'cards':
                        if row['id'] not in cards:
                            continue
                        row.update({key: None for key in PRIVATE_CARD_FIELDS})
                        row.update(is_custom=0, is_shared_template=0)
                    elif table.name in {'card_variants', 'price_history'}:
                        if row['card_id'] not in cards or table.name == 'card_variants' and row['is_custom']:
                            continue
                        old_id = row.pop('id')
                        if table.name == 'card_variants':
                            row['price_override'] = None
                    elif table.name == 'image_cache':
                        row.pop('id')
                        if not _image_key(row['image_key'], cards, set_ids, exported_variants, True, card_hashes):
                            continue
                        if row['content_type'] not in {'image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif'} or len(row['data']) > 12 * 1024 * 1024:
                            continue
                        parts = row['image_key'].split(':')
                        if parts[0] in {'downloaded-variant-art', 'uploaded-art'} and parts[-1] != 'default':
                            mapping = variants.get(int(parts[-1])) if parts[-1].isdigit() else None
                            if not mapping:
                                continue
                            parts[-1] = str(mapping[1])
                            row['image_key'] = ':'.join(parts)
                    columns = list(row)
                    if table.name == 'image_cache' and row['image_key'].startswith(('card:', 'set:')):
                        from services.card_image_files import for_database
                        store = for_database(db)
                        if not store.has(row['image_key']):
                            store.write(row['image_key'], row['data'], row['content_type'])
                            count += 1
                        continue
                    statement = f'INSERT INTO "{table.name}" ({",".join(columns)}) VALUES ({",".join("?" for _ in columns)}) ON CONFLICT DO NOTHING'
                    result = connection.exec_driver_sql(statement, tuple(row.values()))
                    count += max(result.rowcount, 0)
                    if table.name == 'card_variants':
                        match = connection.exec_driver_sql('SELECT id,is_custom FROM card_variants WHERE card_id=? AND normalized_name=?', (row['card_id'], row['normalized_name'])).first()
                        if match and not match[1]:
                            variants[old_id] = (row['card_id'], match[0])
                counts[table.name] = count
            from services.collector_prices import history_key
            from services.pricecharting_prices import read, write
            from services.checklists import confirmed_variant_definitions
            histories = 0
            for row in source.execute('SELECT card_id,variant_key,points FROM catalogue_history'):
                if row['card_id'] not in cards:
                    continue
                card = db.get(Card, row['card_id'])
                keys = {value['key'] for value in confirmed_variant_definitions(card)} | {variant.normalized_name for variant in card.checklist_variants if not variant.is_custom}
                if row['variant_key'] not in keys:
                    continue
                points = {}
                for point in json.loads(row['points']):
                    date = dt.date.fromisoformat(point['date'])
                    amount = float(point['usd'])
                    if not math.isfinite(amount) or amount <= 0 or not dt.date(1990, 1, 1) <= date <= dt.date.today():
                        raise ValueError('Invalid price history observation')
                    points[point['date']] = {'date': point['date'], 'usd': amount, 'origin': 'TCGCollector sync'}
                key = history_key(card.id, row['variant_key'])
                existing = read(db, key, {})
                points.update({point['date']: point for point in existing.get('points', [])})
                combined = {'card_id': card.id, 'variant_key': row['variant_key'], 'points': sorted(points.values(), key=lambda point: point['date'])[-1095:]}
                if combined != existing:
                    write(db, key, combined)
                    histories += 1
            counts['catalogue_history'] = histories
            if enable_languages:
                languages = sorted(set(get_configured_sync_languages(db)) | {row[0] for row in source.execute('SELECT DISTINCT lang FROM cards WHERE is_custom=0')})
                from services.tcgdex_languages import validate_tcgdex_sync_languages
                value = validate_tcgdex_sync_languages(','.join(languages))
                setting = db.get(Setting, 'tcgdex_sync_languages')
                if not setting:
                    setting = Setting(key='tcgdex_sync_languages')
                    db.add(setting)
                setting.value = value
            db.commit()
        except Exception:
            db.rollback()
            raise
    logger.debug('Catalogue import complete counts=%s enable_languages=%s', counts, enable_languages)
    return counts
