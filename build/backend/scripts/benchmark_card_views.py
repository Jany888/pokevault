"""Offline timing checks against a WAL-consistent copy of a real database.

python scripts/benchmark_card_views.py --database /app/db/pokecollector.sqlite3
Measures application/SQL reads, not browser/network latency. No source requests
or changes to the original database. Cached real exchange rates are preserved.
"""
import argparse
from contextlib import closing
import json
from pathlib import Path
import sqlite3
import statistics
import sys
import tempfile
from time import perf_counter
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))


def benchmark(path, repeats=3):
    from fastapi import Response
    from sqlalchemy import create_engine, event, func
    from sqlalchemy.orm import Session
    from api.checklists import get_collections, get_catalogue, get_list_detail, get_collection_detail
    from models import User, Setting, Binder, ChecklistEntry, Card
    from services.pokedex import aggregate_pokedex, species_detail
    from services.slsp_rates import CACHE_KEY
    with tempfile.TemporaryDirectory(prefix='pokevault-benchmark-') as directory:
        target = Path(directory) / 'snapshot.sqlite3'
        with closing(sqlite3.connect(Path(path).resolve().as_uri() + '?mode=ro', uri=True)) as source, closing(sqlite3.connect(target)) as copy:
            source.backup(copy)
        from services.sqlite_database import create_sqlite_engine
        engine = create_sqlite_engine('sqlite:///' + target.as_posix())
        try:
            with Session(engine) as db:
                user = db.query(User).filter(User.role == 'admin').order_by(User.id).first()
                if user is None:
                    raise ValueError('No admin exists in the supplied database')
                owner_id = user.id
                cached = db.get(Setting, CACHE_KEY)
                rates = {**json.loads(cached.value), 'stale': True} if cached else {}
                largest = db.query(Binder.catalogue_set_id).join(ChecklistEntry).filter(Binder.user_id == owner_id, Binder.binder_type == 'collection').group_by(Binder.id).order_by(func.count(ChecklistEntry.id).desc()).first()
                binder = db.query(Binder.id).filter(Binder.user_id == owner_id, Binder.binder_type == 'binder').first()
                card_count = db.query(Card).count()
            jobs = {
                'English collection gallery': lambda db, user: get_collections(Response(), db=db, lang='en', include_missing_values=False),
                'English set search': lambda db, user: get_collections(Response(), db=db, lang='en', q='Stellar', include_missing_values=False),
                'Japanese collection gallery': lambda db, user: get_collections(Response(), db=db, lang='ja', include_missing_values=False),
                'Card search first page': lambda db, user: get_catalogue(db=db, current_user=user, lang='en', page=1, page_size=48),
                'Pokedex English': lambda db, user: aggregate_pokedex(db, user.id, language='en'),
                'Pokedex species': lambda db, user: species_detail(db, user.id, '146', language='en'),
            }
            if largest:
                jobs['Largest collection detail'] = lambda db, user: get_collection_detail(largest[0], Response(), db=db)
            if binder:
                jobs['Binder detail'] = lambda db, user: get_list_detail(binder[0], Response(), db=db, current_user=user)
            results = []
            # Fail closed if a valuation ever tries to fetch data during this test.
            with patch('services.catalogue_prices.get_snapshot', return_value=rates), patch('httpx.Client.send', side_effect=AssertionError('Benchmark must not access the network')):
                for name, run in jobs.items():
                    timings, counts = [], []
                    for _ in range(repeats):
                        statements = []
                        def count(*args): statements.append(1)
                        event.listen(engine, 'before_cursor_execute', count)
                        try:
                            with Session(engine) as db:
                                user = db.get(User, owner_id)
                                start = perf_counter(); run(db, user); timings.append(perf_counter() - start)
                        finally:
                            event.remove(engine, 'before_cursor_execute', count)
                        counts.append(len(statements))
                    results.append({'view': name, 'seconds': [round(t, 4) for t in timings], 'median': round(statistics.median(timings), 4), 'max': round(max(timings), 4), 'queries': max(counts)})
            return {'cards': card_count, 'repeats': repeats, 'network': 'disabled; saved FX only', 'results': results}
        finally:
            engine.dispose()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--database', required=True)
    parser.add_argument('--repeats', type=int, default=3, choices=range(1, 11))
    parser.add_argument('--max-seconds', type=float, default=1)
    args = parser.parse_args()
    report = benchmark(args.database, args.repeats)
    print(json.dumps(report, indent=2))
    return int(any(row['max'] > args.max_seconds for row in report['results']))


if __name__ == '__main__':
    raise SystemExit(main())
