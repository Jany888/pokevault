import sqlite3
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

from models import ChecklistEntry, Setting, UserSetting
from services.trade_binders import STOCK_REVISION, upgrade_trade_binder_stock
import test_trade_binders as fixtures


class TradeBinderStockTests(unittest.TestCase):
    setUp = fixtures.TradeBinderTests.setUp
    tearDown = fixtures.TradeBinderTests.tearDown
    url = fixtures.TradeBinderTests.url
    schema_snapshot = fixtures.TradeBinderTests.schema_snapshot

    def upgrade(self):
        report = upgrade_trade_binder_stock(self.engine, backup_dir=Path(self.directory.name) / 'backups')
        self.db.expire_all()
        return report

    def detail(self, name='Trade', *, guest=False):
        response = self.client.get(self.url(name), headers={} if guest else self.headers)
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def test_existing_trade_stock_upgrades_once_with_a_backup_and_unchanged_schema(self):
        zero_id = self.entries['Trade', 'normal'].id
        ordinary_id = self.entries['Ordinary', 'normal'].id
        original = (self.db.get(ChecklistEntry, ordinary_id).required_quantity, self.db.get(ChecklistEntry, ordinary_id).owned_quantity)
        preview = upgrade_trade_binder_stock(self.engine, apply=False)
        self.assertEqual(preview['entries_updated'], 2)
        self.assertEqual(self.db.get(ChecklistEntry, zero_id).owned_quantity, 0)
        report = self.upgrade()
        self.assertEqual(report['status'], 'applied')
        self.assertTrue(Path(report['backup']).is_file())
        with closing(sqlite3.connect(report['backup'])) as backup:
            self.assertEqual(backup.execute('SELECT owned_quantity FROM checklist_entries WHERE id=?', (zero_id,)).fetchone()[0], 0)
        data = self.detail()
        self.assertEqual([(row['required_quantity'], row['owned_quantity']) for row in sorted(data['entries'], key=lambda row: row['variant_key'])], [(1, 1), (2, 2)])
        self.assertEqual(data['list']['owned_quantity'], 3)
        self.assertEqual(data['list']['missing_value'], 0)
        self.assertEqual(self.detail(guest=True)['list']['owned_quantity'], 3)
        with patch('services.sqlite_database.create_snapshot', side_effect=AssertionError('The upgrade must run once')):
            self.assertEqual(self.upgrade()['status'], 'already_applied')
        row = self.db.get(ChecklistEntry, ordinary_id)
        self.assertEqual((row.required_quantity, row.owned_quantity), original)
        self.assertEqual(self.schema, self.schema_snapshot())

    def test_backup_failure_leaves_stock_and_upgrade_marker_unchanged(self):
        with patch('services.sqlite_database.create_snapshot', side_effect=OSError('backup unavailable')):
            with self.assertRaises(OSError):
                self.upgrade()
        self.db.expire_all()
        self.assertEqual(self.entries['Trade', 'normal'].owned_quantity, 0)
        self.assertIsNone(self.db.get(Setting, STOCK_REVISION))

    def test_added_variants_and_default_bulk_additions_are_owned_and_counted(self):
        self.upgrade()
        response = self.client.post(self.url('Trade') + '/cards', headers=self.headers,
            json={'card_ids': ['reprint_en'], 'variants': [{'key': 'normal', 'required_quantity': 3, 'owned_quantity': 0}]})
        self.assertEqual(response.status_code, 200, response.text)
        entry = next(row for row in self.detail()['entries'] if row['card']['id'] == 'reprint_en')
        self.assertEqual((entry['required_quantity'], entry['owned_quantity']), (3, 3))
        self.assertTrue(entry['owned'])
        self.assertEqual(entry['missing_quantity'], 0)
        response = self.client.post(self.url('Trade') + '/cards', headers=self.headers, json={'card_ids': ['reprint_en']})
        self.assertEqual(response.status_code, 200, response.text)
        data = self.detail()
        self.assertEqual(response.json()['skipped'], 1)
        self.assertEqual(data['list']['owned_quantity'], 7)
        self.assertEqual(data['list']['entry_count'], 4)
        self.assertEqual(data['list']['owned_value'], 28)
        self.assertTrue(all(row['owned_quantity'] == row['required_quantity'] > 0 for row in data['entries']))
        self.assertIsNone(self.db.query(UserSetting).filter_by(user_id=self.admin.id,
            key=f'binder_required_target:{self.lists["Trade"].id}:{entry["variant_id"]}').first())

    def test_one_quantity_edits_stock_and_zero_missing_actions_are_rejected(self):
        self.upgrade()
        entry_id = self.entries['Trade', 'reverse holo'].id
        url = self.url('Trade') + f'/entries/{entry_id}'
        for body, quantity in [({'owned_quantity': 5}, 5), ({'required_quantity': 2}, 2)]:
            response = self.client.put(url, headers=self.headers, json=body)
            self.assertEqual(response.status_code, 200, response.text)
            self.assertEqual((response.json()['required_quantity'], response.json()['owned_quantity']), (quantity, quantity))
        for value in (0, 100):
            self.assertEqual(self.client.put(url, headers=self.headers, json={'owned_quantity': value}).status_code, 422)
        for action in ('owned', 'missing'):
            response = self.client.post(self.url('Trade') + '/entries/bulk', headers=self.headers, json={'entry_ids': [entry_id], 'action': action})
            self.assertEqual(response.status_code, 422, response.text)
        ordinary_id = self.entries['Ordinary', 'normal'].id
        self.assertEqual(self.client.put(self.url('Ordinary') + f'/entries/{ordinary_id}', headers=self.headers, json={'owned_quantity': 0}).status_code, 200)
        self.assertEqual(self.client.delete(url, headers=self.headers).status_code, 200)
        self.assertEqual(self.detail()['list']['owned_quantity'], 1)

    def test_enabling_trade_mode_preserves_known_owned_stock_and_fills_planned_rows(self):
        normal = self.entries['Ordinary', 'normal']
        normal.required_quantity = 5
        self.db.commit()
        response = self.client.post(self.url('Ordinary') + '/cards', headers=self.headers,
            json={'card_ids': ['card_en'], 'variants': [{'key': 'reverse holo', 'required_quantity': 4, 'owned_quantity': 0}]})
        self.assertEqual(response.status_code, 200, response.text)
        response = self.client.put(self.url('Ordinary'), headers=self.headers, json={'is_trade_binder': True})
        self.assertEqual(response.status_code, 200, response.text)
        data = self.detail('Ordinary')
        self.assertEqual(data['list']['owned_quantity'], 6)
        self.assertEqual(data['list']['missing_value'], 0)
        self.assertEqual(sorted(row['owned_quantity'] for row in data['entries']), [2, 4])
        response = self.client.put(self.url('Ordinary'), headers=self.headers, json={'is_trade_binder': False})
        self.assertFalse(response.json()['is_trade_binder'])
        self.assertEqual(response.json()['owned_quantity'], 6)
        self.assertEqual(response.json()['required_quantity'], 9)  # Original planning targets survive.
