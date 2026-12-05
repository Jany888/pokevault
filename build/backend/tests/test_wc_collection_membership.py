"""WC shared printings are scoped by variant and existing databases repair offline."""

import copy
import asyncio
from contextlib import closing
import json
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import patch

from fastapi import HTTPException, Response
from sqlalchemy import func, inspect
from sqlalchemy.orm import Session

from api.checklists import get_card_options, get_catalogue, get_collection_detail, open_collection
from api.shopping_cart import catalogue as public_catalogue
from database import Base
from models import Binder, Card, CardVariant, ChecklistEntry, Set, Setting, User, UserSetting
from services.checklists import add_cards
from services.sqlite_database import create_sqlite_engine, initialize_schema
from services.wc_collection_repair import REPAIR_KEY, repair_wc_collections, verified_catalogue


class WcCollectionMembershipTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        self.path = self.root / 'existing.sqlite3'
        self.engine = create_sqlite_engine(f'sqlite:///{self.path.as_posix()}')
        self.addCleanup(self.engine.dispose)
        initialize_schema(self.engine, Base.metadata)
        self.db = Session(self.engine, expire_on_commit=False)
        self.addCleanup(self.db.close)
        self.user = User(username='admin', hashed_password='saved-password-hash', role='admin', is_active=True)
        self.db.add_all([self.user, Setting(key='pricing_provider', value='legacy')])
        self.db.flush()
        self.sets = {
            'original': Set(id='tcgc1138_en', tcg_set_id='tcgc1138', name='Stormfront', lang='en', total=1),
            'crown': Set(id='tcgc1242_en', tcg_set_id='tcgc1242', name='WC Deck 2009 (Crowned Tiger)', lang='en', total=1),
            'happy': Set(id='tcgc1247_en', tcg_set_id='tcgc1247', name='WC Deck 2010 (Happy Luck)', lang='en', total=1),
            'native': Set(id='tcgc11937_en', tcg_set_id='tcgc11937', name='WC Deck 2025 (Flutter Devo Gardevoir)', lang='en', total=1),
        }
        self.db.add_all(self.sets.values())
        self.shared = Card(id='tcgc4407_en', tcg_card_id='tcgc4407', name='Sableye', number='48', set_id='tcgc1247', lang='en',
                           is_custom=False, official_variants_locked=True, variants_normal=True, variants_reverse=True,
                           price_trend=4, custom_image_url='/user-corrected-image.jpg')
        self.native = Card(id='tcgc73284_en', tcg_card_id='tcgc73284', name='Gardevoir ex', number='No. 001', set_id='tcgc11937',
                           lang='en', is_custom=False, official_variants_locked=True)
        self.db.add_all([self.shared, self.native])
        self.variants = {}
        for key, name in [('normal', 'Normal'), ('reverse', 'Reverse Holo'), ('crown', 'WC Deck 2009 (Crowned Tiger: Tsubasa Nakamura)'),
                          ('happy', 'WC Deck 2010 (Happy Luck: Mychael Bryan)'), ('custom', 'Ink Error')]:
            row = CardVariant(card=self.shared, name=name, normalized_name=name.casefold(), is_custom=key == 'custom')
            self.db.add(row)
            self.variants[key] = row
        for name in ['Normal', 'Normal (Gold Signature)']:
            self.db.add(CardVariant(card=self.native, name=name, normalized_name=name.casefold(), is_custom=False))
        self.db.flush()
        self.db.add_all([Setting(key=f'sync_manifest:{row.id}', value=json.dumps([self.shared.id])) for key, row in self.sets.items() if key != 'native'])
        self.db.commit()
        self.data = {'language': 'en', 'cards': {'tcgc4407': 'tcgc1138', 'tcgc73284': 'tcgc11937'},
                     'collections': {self.sets[key].tcg_set_id: {'name': self.sets[key].name, 'cards': ['tcgc73284' if key == 'native' else 'tcgc4407']}
                                     for key in ('crown', 'happy', 'native')},
                     'sets': {row.tcg_set_id: {'name': row.name, 'total': 1} for row in self.sets.values()}}
        self.rates = patch('services.catalogue_prices.get_snapshot', return_value={})
        self.rates.start()
        self.addCleanup(self.rates.stop)

    def repair(self, apply=True):
        self.db.close()
        result = repair_wc_collections(self.engine, apply=apply, backup_dir=self.root / 'backups', catalogue=self.data)
        self.db = Session(self.engine, expire_on_commit=False)
        self.addCleanup(self.db.close)
        self.user = self.db.get(User, self.user.id)
        return result

    def tracked(self, key, rows):
        binder = Binder(name=self.sets[key].name, user_id=self.user.id, binder_type='collection', catalogue_set_id=self.sets[key].id)
        for variant, owned in rows:
            binder.checklist_entries.append(ChecklistEntry(variant=self.variants[variant], required_quantity=max(1, owned), owned_quantity=owned))
        self.db.add(binder)
        self.db.commit()
        return binder

    def test_repaired_collections_and_pickers_separate_regular_and_wc_variants(self):
        self.repair()
        for key, expected in [('original', {'Normal', 'Reverse Holo', 'Ink Error'}),
                              ('crown', {self.variants['crown'].name, 'Ink Error'}), ('happy', {self.variants['happy'].name, 'Ink Error'})]:
            with self.subTest(collection=key):
                result = open_collection(self.sets[key].id, db=self.db, current_user=self.user)
                # Custom definitions are opt-in; original official enrollment never adds them.
                official = expected - {'Ink Error'}
                self.assertEqual({entry['variant'] for entry in result['entries']}, official)
                again = open_collection(self.sets[key].id, db=self.db, current_user=self.user)
                self.assertEqual({entry['id'] for entry in result['entries']}, {entry['id'] for entry in again['entries']})
                guest = get_collection_detail(self.sets[key].id, Response(), db=self.db)
                self.assertEqual({entry['variant'] for entry in guest['entries']}, official)
                options = get_card_options(self.shared.id, list_id=result['list']['id'], db=self.db, current_user=self.user)
                self.assertEqual({row['name'] for row in options['variants']}, expected)
                picker = get_catalogue(db=self.db, current_user=self.user, set_id=self.sets[key].id, page=1, page_size=24)
                self.assertEqual({row['name'] for row in picker['cards'][0]['variants']}, expected)
                public = public_catalogue(Response(), db=self.db, lang='en', set_id=self.sets[key].id, page=1, page_size=24, q='')
                self.assertEqual({row['name'] for row in public['cards'][0]['variants']}, official)
        self.assertEqual(self.db.get(Card, self.shared.id).set_id, 'tcgc1138')
        native = open_collection(self.sets['native'].id, db=self.db, current_user=self.user)
        self.assertEqual({row['variant'] for row in native['entries']}, {'Normal', 'Normal (Gold Signature)'})
        # Custom binders and decks may still deliberately include any finish.
        for kind in ('binder', 'deck'):
            binder = Binder(name=kind, binder_type=kind, user_id=self.user.id)
            self.db.add(binder)
            self.db.flush()
            self.assertEqual(add_cards(self.db, binder, self.user.id, [self.shared.id])['added'], 5)
        self.db.commit()

    def test_wrong_variant_cannot_be_added_to_wc_or_original_collection(self):
        self.repair()
        for key, wrong in [('happy', 'normal'), ('original', self.variants['happy'].normalized_name)]:
            result = open_collection(self.sets[key].id, db=self.db, current_user=self.user)
            binder = self.db.get(Binder, result['list']['id'])
            with self.assertRaises(HTTPException) as error:
                add_cards(self.db, binder, self.user.id, [self.shared.id], [{'key': wrong}])
            self.assertEqual(error.exception.status_code, 422)

    def test_upgrade_moves_and_merges_owned_rows_without_losing_inventory_or_images(self):
        original = self.tracked('original', [('normal', 3), ('crown', 2)])
        wc = self.tracked('happy', [('normal', 2), ('reverse', 0), ('happy', 1), ('crown', 1), ('custom', 1)])
        source_id = wc.id
        owned_before = self.db.query(func.sum(ChecklistEntry.owned_quantity)).scalar()
        variant_ids = [row.id for row in self.db.query(CardVariant).order_by(CardVariant.id)]
        tables_before = set(inspect(self.engine).get_table_names())
        self.db.add(UserSetting(user_id=self.user.id, key='pokedex:en:grouped:302', value='{"preferred_card_id":"tcgc4407_en","owned":true}'))
        self.db.commit()
        result = self.repair()
        self.assertEqual(result['cards_reassigned'], 1)
        self.assertEqual(result['entries_merged'], 2)
        self.assertEqual(result['entries_moved'], 1)
        self.assertEqual(result['empty_entries_removed'], 1)
        self.assertEqual(self.db.query(func.sum(ChecklistEntry.owned_quantity)).scalar(), owned_before)
        self.assertEqual([row.id for row in self.db.query(CardVariant).order_by(CardVariant.id)], variant_ids)
        self.assertEqual(set(inspect(self.engine).get_table_names()), tables_before)
        self.assertEqual(self.db.get(Card, self.shared.id).custom_image_url, '/user-corrected-image.jpg')
        source = self.db.get(Binder, source_id)
        self.assertEqual({row.variant.name for row in source.checklist_entries}, {self.variants['happy'].name, 'Ink Error'})
        destination = get_collection_detail(self.sets['original'].id, Response(), db=self.db)
        self.assertEqual(next(row for row in destination['entries'] if row['variant'] == 'Normal')['owned_quantity'], 5)
        crown = get_collection_detail(self.sets['crown'].id, Response(), db=self.db)
        self.assertEqual(crown['entries'][0]['owned_quantity'], 3)
        self.assertEqual(self.db.query(UserSetting).filter(UserSetting.key.startswith('pokedex:')).one().value, '{"preferred_card_id":"tcgc4407_en","owned":true}')
        with closing(sqlite3.connect(result['backup'])) as backup:
            self.assertEqual(backup.execute('SELECT set_id FROM cards WHERE id=?', (self.shared.id,)).fetchone()[0], 'tcgc1247')
            self.assertEqual(backup.execute('SELECT sum(owned_quantity) FROM checklist_entries').fetchone()[0], owned_before)
            self.assertEqual(backup.execute('PRAGMA quick_check').fetchone()[0], 'ok')
        self.assertEqual(self.repair()['status'], 'already_applied')
        self.assertEqual(len(list((self.root / 'backups').glob('*.sqlite3'))), 1)

    def test_dry_run_and_failed_backup_leave_existing_database_untouched(self):
        result = self.repair(apply=False)
        self.assertEqual(result['cards_reassigned'], 1)
        self.assertEqual(self.db.get(Card, self.shared.id).set_id, 'tcgc1247')
        self.assertIsNone(self.db.get(Setting, REPAIR_KEY))
        self.assertFalse((self.root / 'backups').exists())
        self.db.close()
        with patch('services.wc_collection_repair.create_snapshot', side_effect=OSError('no backup space')):
            with self.assertRaisesRegex(OSError, 'no backup space'):
                repair_wc_collections(self.engine, catalogue=self.data)
        with Session(self.engine) as db:
            self.assertEqual(db.get(Card, self.shared.id).set_id, 'tcgc1247')
            self.assertIsNone(db.get(Setting, REPAIR_KEY))

    def test_overflow_rolls_back_instead_of_discarding_owned_copies(self):
        self.tracked('original', [('normal', 99)])
        self.tracked('happy', [('normal', 1)])
        self.db.close()
        with self.assertRaisesRegex(ValueError, 'exceed 99'):
            repair_wc_collections(self.engine, catalogue=self.data, backup_dir=self.root / 'backups')
        with Session(self.engine) as db:
            self.assertEqual(db.get(Card, self.shared.id).set_id, 'tcgc1247')
            self.assertEqual(db.query(func.sum(ChecklistEntry.owned_quantity)).scalar(), 100)
            self.assertIsNone(db.get(Setting, REPAIR_KEY))

    def test_packaged_audit_is_complete_and_leaves_distinct_wc_native_records(self):
        data = verified_catalogue()
        self.assertEqual(len(data['collections']), 80)
        self.assertEqual(data['cards']['tcgc4407'], 'tcgc1138')
        self.assertIn('tcgc4407', data['collections']['tcgc1247']['cards'])
        self.assertEqual(data['cards']['tcgc73284'], 'tcgc11937')
        self.assertTrue(all(primary in data['sets'] for primary in data['cards'].values()))
        self.assertTrue(all(card_id in data['cards'] for row in data['collections'].values() for card_id in row['cards']))

    def test_existing_container_startup_repairs_before_scheduler_and_only_once(self):
        import main
        self.db.close()
        observed = []
        def start():
            with Session(self.engine) as db:
                observed.append(db.get(Card, 'tcgc4407_en').set_id)
                self.assertIsNotNone(db.get(Setting, REPAIR_KEY))
        async def boot():
            for _ in range(2):
                async with main.lifespan(main.app):
                    pass
        with patch('database.engine', self.engine), patch('database.init_db'), \
             patch('database.SessionLocal', side_effect=lambda: Session(self.engine)), \
             patch('services.storage_permissions.repair_storage_permissions'), \
             patch('services.sqlite_database.apply_pending_restore', return_value=False), \
             patch('services.pre_upgrade_backup.maybe_create_pre_upgrade_backup'), \
             patch('services.pre_upgrade_backup.record_successful_app_version'), \
             patch('services.auth.bootstrap_admin'), patch('services.scheduler.start_scheduler', side_effect=start), \
             patch('services.scheduler.stop_scheduler'), patch.dict('os.environ', {'BACKUP_DIR': str(self.root / 'backups')}), \
             patch('services.tcgcollector._client', side_effect=AssertionError('Startup must remain offline')):
            asyncio.run(boot())
        self.assertEqual(observed, ['tcgc1138', 'tcgc1138'])
        self.assertEqual(len(list((self.root / 'backups').glob('*.sqlite3'))), 1)


if __name__ == '__main__':
    unittest.main()
