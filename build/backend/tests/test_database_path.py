import sqlite3
import tempfile
import unittest
from contextlib import closing
from pathlib import Path

from sqlalchemy.engine import make_url

from services.database_path import existing_database_url


class DatabasePathTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        self.target = self.root / 'pokevault.sqlite3'
        self.legacy = self.root / 'pokecollector.sqlite3'
        self.url = 'sqlite:///' + self.target.as_posix()

    def test_new_install_uses_pokevault_filename_without_creating_any_files(self):
        self.assertEqual(existing_database_url(self.url), self.url)
        self.assertFalse(self.target.exists())

    def test_existing_database_and_uncheckpointed_wal_are_reopened_in_place(self):
        with closing(sqlite3.connect(self.legacy)) as connection:
            connection.execute('PRAGMA journal_mode=WAL')
            connection.execute('CREATE TABLE saved_data (value TEXT)')
            connection.execute("INSERT INTO saved_data VALUES ('existing collection and images')")
            connection.commit()
            resolved = make_url(existing_database_url(self.url))
            self.assertEqual(Path(resolved.database), self.legacy)
            with closing(sqlite3.connect(resolved.database)) as reopened:
                self.assertEqual(reopened.execute('SELECT value FROM saved_data').fetchone()[0], 'existing collection and images')
            self.assertTrue(self.legacy.exists())
            self.assertFalse(self.target.exists())

    def test_existing_pokevault_database_takes_precedence(self):
        self.target.touch()
        self.legacy.touch()
        self.assertEqual(existing_database_url(self.url), self.url)

    def test_custom_paths_and_in_memory_databases_are_unchanged(self):
        self.legacy.touch()
        custom = 'sqlite:///' + (self.root / 'custom.sqlite3').as_posix()
        for url in [custom, 'sqlite:///:memory:']:
            self.assertEqual(existing_database_url(url), url)

    def test_pending_restore_from_an_existing_install_is_not_lost(self):
        self.legacy.with_suffix('.pending-restore.sqlite3').touch()
        self.assertEqual(Path(make_url(existing_database_url(self.url)).database), self.legacy)
