import sqlite3
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

from scripts.repair_collector_set_membership import apply_plan, repair_plan


class CollectorSetRepairTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.path = Path(self.directory.name) / 'existing.sqlite3'
        with closing(sqlite3.connect(self.path)) as db:
            db.executescript('''
                CREATE TABLE cards (id TEXT PRIMARY KEY, name TEXT, number TEXT, set_id TEXT, lang TEXT, is_custom INTEGER, image TEXT);
                CREATE TABLE sets (id TEXT, tcg_set_id TEXT, lang TEXT);
                CREATE TABLE owned (card_id TEXT, quantity INTEGER);
                INSERT INTO sets VALUES ('tcgc11645_en','tcgc11645','en');
                INSERT INTO sets VALUES ('tcgc12138_en','tcgc12138','en');
                INSERT INTO cards VALUES ('tcgc47939_en','Darmanitan','027','tcgc12138','en',0,'uploaded-image');
                INSERT INTO cards VALUES ('tcgc53622_en','Darmanitan','033','tcgc11680','en',0,'original-image');
                INSERT INTO owned VALUES ('tcgc47939_en',3);
            ''')
            db.commit()

    def test_plan_verifies_source_expansion_and_does_not_write_personal_data(self):
        payload = {'cards': [{'id': 'tcgc47939', 'set': {'id': 'tcgc11645'}}]}
        with closing(sqlite3.connect(self.path.as_uri() + '?mode=ro', uri=True)) as db, patch('services.tcgcollector.set_cards', return_value=payload):
            plan = repair_plan(db, ['tcgc11645'], 'en')
            self.assertEqual(plan, [('tcgc47939_en', 'Darmanitan', '027', 'tcgc12138', 'tcgc11645')])
            self.assertEqual(db.execute('SELECT set_id,image FROM cards WHERE id=?', ('tcgc47939_en',)).fetchone(), ('tcgc12138', 'uploaded-image'))

    def test_apply_backs_up_and_changes_only_expansion_assignments(self):
        plan = [('tcgc47939_en', 'Darmanitan', '027', 'tcgc12138', 'tcgc11645')]
        backup = apply_plan(self.path, plan, Path(self.directory.name) / 'backups')
        with closing(sqlite3.connect(self.path)) as db, closing(sqlite3.connect(backup)) as saved:
            self.assertEqual(saved.execute('SELECT set_id FROM cards WHERE id=?', ('tcgc47939_en',)).fetchone(), ('tcgc12138',))
            self.assertEqual(db.execute('SELECT set_id,image FROM cards WHERE id=?', ('tcgc47939_en',)).fetchone(), ('tcgc11645', 'uploaded-image'))
            self.assertEqual(db.execute('SELECT * FROM owned').fetchall(), saved.execute('SELECT * FROM owned').fetchall())
            self.assertEqual(db.execute('SELECT id,name,number,lang,is_custom,image FROM cards ORDER BY id').fetchall(), saved.execute('SELECT id,name,number,lang,is_custom,image FROM cards ORDER BY id').fetchall())
            self.assertEqual(db.execute('PRAGMA integrity_check').fetchone(), ('ok',))

    def test_changed_row_rolls_back_the_entire_plan(self):
        plan = [
            ('tcgc47939_en', 'Darmanitan', '027', 'tcgc12138', 'tcgc11645'),
            ('tcgc53622_en', 'Darmanitan', '033', 'unexpected', 'tcgc11680'),
        ]
        with self.assertRaisesRegex(ValueError, 'changed after verification'):
            apply_plan(self.path, plan, Path(self.directory.name) / 'backups')
        with closing(sqlite3.connect(self.path)) as db:
            self.assertEqual(db.execute('SELECT set_id FROM cards WHERE id=?', ('tcgc47939_en',)).fetchone(), ('tcgc12138',))
