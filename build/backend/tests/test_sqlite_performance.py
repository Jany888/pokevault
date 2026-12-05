from contextlib import closing
from pathlib import Path
import sqlite3
import tempfile
import unittest

from sqlalchemy.orm import sessionmaker

from database import Base
from models import Binder, Card, Setting, User
from scripts.optimize_database import optimize
from services.sqlite_database import create_sqlite_engine, initialize_schema
from services.sqlite_performance import INDEX_NAMES, missing_indexes


class SQLitePerformanceTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.path = Path(self.temp.name) / 'existing.sqlite3'
        self.engine = create_sqlite_engine('sqlite:///' + self.path.as_posix())
        initialize_schema(self.engine, Base.metadata)
        with sessionmaker(bind=self.engine)() as db:
            owner = User(username='admin', role='admin', hashed_password='preserve-this-hash', is_active=True)
            db.add(owner)
            db.flush()
            db.add_all([Binder(name='Preserve Binder', user_id=owner.id, binder_type='binder'),
                        Card(id='card_en', name='Preserve Card', lang='en'), Setting(key='preserve', value='unchanged')])
            db.commit()
        with self.engine.begin() as connection:
            for name in INDEX_NAMES:
                connection.exec_driver_sql('DROP INDEX "' + name + '"')

    def tearDown(self):
        self.engine.dispose()
        self.temp.cleanup()

    def records(self, path):
        with closing(sqlite3.connect(path)) as db:
            return {table: db.execute('SELECT * FROM "' + table + '" ORDER BY 1').fetchall()
                    for table in ('users', 'cards', 'binders', 'settings')}

    def test_inspection_is_non_mutating_and_apply_makes_a_consistent_backup(self):
        before = self.records(self.path)
        backup_dir = Path(self.temp.name) / 'backups'
        plan = optimize(self.engine, Base.metadata)
        self.assertEqual(set(plan['missing_indexes']), INDEX_NAMES)
        self.assertFalse(plan['applied'])
        self.assertFalse(backup_dir.exists())
        self.assertEqual(self.records(self.path), before)
        result = optimize(self.engine, Base.metadata, apply=True, backup_dir=backup_dir)
        self.assertEqual(set(result['created_indexes']), INDEX_NAMES)
        self.assertEqual(self.records(Path(result['backup'])), before)
        self.assertEqual(self.records(self.path), before)
        with self.engine.connect() as connection:
            self.assertEqual(missing_indexes(connection, Base.metadata), [])
            self.assertEqual(connection.exec_driver_sql('PRAGMA foreign_key_check').fetchall(), [])
            self.assertEqual(connection.exec_driver_sql('PRAGMA user_version').scalar_one(), 1)
        again = optimize(self.engine, Base.metadata, apply=True, backup_dir=backup_dir)
        self.assertEqual(again['created_indexes'], [])
        self.assertEqual(self.records(self.path), before)

    def test_startup_adds_missing_indexes_and_remains_idempotent(self):
        before = self.records(self.path)
        initialize_schema(self.engine, Base.metadata)
        initialize_schema(self.engine, Base.metadata)
        with self.engine.connect() as connection:
            self.assertEqual(missing_indexes(connection, Base.metadata), [])
        self.assertEqual(self.records(self.path), before)

    def test_incompatible_database_is_rejected_without_changes(self):
        with self.engine.begin() as connection:
            connection.exec_driver_sql('PRAGMA user_version=999')
        before = self.records(self.path)
        with self.assertRaisesRegex(RuntimeError, 'Unsupported SQLite schema'):
            optimize(self.engine, Base.metadata, apply=True, backup_dir=Path(self.temp.name) / 'backups')
        self.assertFalse((Path(self.temp.name) / 'backups').exists())
        self.assertEqual(self.records(self.path), before)
