import contextlib
import unittest
from unittest.mock import patch

from fastapi import Response
from sqlalchemy import create_engine, event
from sqlalchemy.orm import sessionmaker

from api.checklists import get_catalogue, get_collection_detail, get_collection_value, get_collections, get_list_detail, get_lists, open_collection
from database import Base
from models import Binder, Card, CardVariant, ChecklistEntry, Set, Setting, User
from services.collection_hidden_cards import set_hidden
from services.catalogue_prices import PricingContext
from services.checklists import add_cards, freeze_official_variants


class ChecklistPerformanceTests(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine('sqlite:///:memory:')
        Base.metadata.create_all(self.engine)
        self.sessions = sessionmaker(bind=self.engine, autoflush=False)
        with self.sessions() as db:
            owner = User(username='admin', role='admin', hashed_password='unused', is_active=True)
            db.add_all([owner, Setting(key='currency', value='USD'), Setting(key='tcgdex_sync_languages', value='en,ja'),
                        Set(id='set_en', tcg_set_id='set', name='English Set', lang='en', release_date='2026-01-01'),
                        Set(id='set_ja', tcg_set_id='set', name='Japanese Set', lang='ja', release_date='2026-01-01')])
            db.flush()
            binder = Binder(name='Binder', binder_type='binder', user_id=owner.id)
            english = Binder(name='English Set', binder_type='collection', catalogue_set_id='set_en', user_id=owner.id)
            japanese = Binder(name='Japanese Set', binder_type='collection', catalogue_set_id='set_ja', user_id=owner.id)
            db.add_all([binder, english, japanese])
            db.flush()
            self.owner_id, self.binder_id = owner.id, binder.id
            for index in range(40):
                definitions = [{'variantId': 'tcgc:363', 'label': 'Normal Holo', 'type': 'holo',
                                'pricing': {'tcgplayer': {'unit': 'USD', 'marketPrice': 10}}},
                               {'variantId': 'tcgc:364', 'label': 'Reverse Holo', 'type': 'reverse',
                                'pricing': {'tcgplayer': {'unit': 'USD', 'marketPrice': 20}}}]
                card = Card(id=f'tcgc{index}_en', tcg_card_id=f'tcgc{index}', name=f'Card {index}', number=str(index), lang='en', set_id='set', variants_detailed=definitions)
                db.add(card)
                freeze_official_variants(card)
                db.flush()
                for variant in card.checklist_variants:
                    db.add(ChecklistEntry(binder_id=binder.id, variant_id=variant.id, required_quantity=2, owned_quantity=1))
                db.add(ChecklistEntry(binder_id=english.id, variant_id=card.checklist_variants[0].id))
            other = Card(id='tcgc99_ja', tcg_card_id='tcgc99', name='Japanese Card', number='99', lang='ja', set_id='set', variants_normal=True)
            db.add(other)
            freeze_official_variants(other)
            db.flush()
            db.add(ChecklistEntry(binder_id=japanese.id, variant_id=other.checklist_variants[0].id))
            db.commit()
        self.rates = patch('services.catalogue_prices.get_snapshot', return_value={})
        self.rates.start()
        self.conversion = patch('services.catalogue_prices.conversion_rates', return_value={
            'bank_buy_rate': 1, 'bank_sell_rate': 1, 'provider': 'SLSP', 'provider_date': '2026-01-01', 'stale': False, 'rate_label': 'Test'})
        self.conversion.start()

    def tearDown(self):
        self.conversion.stop()
        self.rates.stop()
        self.engine.dispose()

    @contextlib.contextmanager
    def measured(self):
        queries, loaded = [], []
        def count(conn, cursor, statement, parameters, context, many):
            queries.append(statement)
        event.listen(self.engine, 'before_cursor_execute', count)
        try:
            with self.sessions() as db:
                user = db.get(User, self.owner_id)
                event.listen(db, 'loaded_as_persistent', lambda session, instance: loaded.append(instance))
                yield db, user, queries, loaded
        finally:
            event.remove(self.engine, 'before_cursor_execute', count)

    def test_binder_detail_has_bounded_queries_and_preserves_prices_and_progress(self):
        with self.measured() as (db, user, queries, loaded):
            data = get_list_detail(self.binder_id, Response(), db=db, current_user=user)
            self.assertEqual(len(data['entries']), 80)
            self.assertEqual(data['list']['required_quantity'], 160)
            self.assertEqual(data['list']['owned_quantity'], 80)
            self.assertEqual(data['list']['owned_value'], 1200)
            self.assertEqual(data['list']['missing_value'], 1200)
            self.assertLessEqual(len(queries), 20)

    def test_binder_gallery_does_not_load_official_collection_entries(self):
        with self.measured() as (db, user, queries, loaded):
            data = get_lists(Response(), db=db, current_user=user)
            self.assertEqual([row['id'] for row in data], [self.binder_id])
            self.assertTrue(all(row.binder_id == self.binder_id for row in loaded if isinstance(row, ChecklistEntry)))
            self.assertLessEqual(len(queries), 16)

    def test_set_picker_can_skip_all_checklist_valuation_work(self):
        with self.measured() as (db, user, queries, loaded), patch('api.checklists.PricingContext', side_effect=AssertionError('No valuations needed')):
            data = get_collections(Response(), db=db, lang='en', include_checklist=False)
            self.assertEqual([row['id'] for row in data], ['set_en'])
            self.assertIsNone(data[0]['checklist'])
            self.assertFalse(any(isinstance(row, (Card, ChecklistEntry)) for row in loaded))
            self.assertLessEqual(len(queries), 5)

    def test_card_picker_loads_inclusion_only_for_the_current_page(self):
        with self.measured() as (db, user, queries, loaded), patch('services.card_visibility.get_pinned_set_language_pairs', side_effect=AssertionError('Enabled language does not need pin scans')):
            data = get_catalogue(db=db, current_user=user, list_id=self.binder_id, lang='en', page=1, page_size=4, sort='release_desc')
            self.assertEqual(data['total'], 40)
            self.assertEqual([row['number'] for row in data['cards']], ['39', '38', '37', '36'])
            self.assertTrue(all(row['inclusion'] == 'complete' for row in data['cards']))
            self.assertEqual(sum(isinstance(row, ChecklistEntry) for row in loaded), 8)
            self.assertLessEqual(len(queries), 20)

    def test_collection_summaries_load_only_the_requested_language(self):
        with self.measured() as (db, user, queries, loaded):
            rows = get_collections(Response(), db=db, lang='en')
            self.assertEqual(rows[0]['checklist']['entry_count'], 40)
            self.assertTrue(all(row.lang == 'en' for row in loaded if isinstance(row, Card)))

    def test_gallery_counts_missing_cards_without_loading_or_pricing_them(self):
        with self.measured() as (db, user, queries, loaded), patch.object(PricingContext, 'variant', side_effect=AssertionError('No owned cards to value')):
            rows = get_collections(Response(), db=db, lang='en', include_missing_values=False)
            summary = rows[0]['checklist']
            self.assertEqual((summary['entry_count'], summary['required_quantity'], summary['collected_quantity'], summary['owned_quantity']), (40, 40, 0, 0))
            self.assertEqual(summary['owned_value'], 0)
            self.assertEqual(summary['valuation_scope'], 'owned')
            self.assertIsNone(summary['missing_value'])
            self.assertFalse(any(isinstance(row, (Card, CardVariant, ChecklistEntry)) for row in loaded))
            self.assertLessEqual(len(queries), 18)

    def test_search_filters_before_loading_any_collection_inventory(self):
        with self.sessions() as db:
            db.add(Set(id='untracked_en', tcg_set_id='untracked', name='Untracked Match', lang='en'))
            db.commit()
        for full in (False, True):
            with self.measured() as (db, user, queries, loaded):
                rows = get_collections(Response(), db=db, lang='en', q='Untracked Match', include_missing_values=full)
                self.assertEqual([row['id'] for row in rows], ['untracked_en'])
                self.assertIsNone(rows[0]['checklist'])
                self.assertFalse(any(isinstance(row, (Binder, Card, CardVariant, ChecklistEntry)) for row in loaded))
            with self.measured() as (db, user, queries, loaded):
                rows = get_collections(Response(), db=db, lang='en', q='No such set', include_missing_values=full)
                self.assertEqual(rows, [])
                self.assertFalse(any(isinstance(row, (Binder, Card, CardVariant, ChecklistEntry)) for row in loaded))

    def test_gallery_preserves_hidden_duplicates_custom_prices_and_precise_owned_quotes(self):
        with self.sessions() as db:
            collection = db.query(Binder).filter_by(catalogue_set_id='set_en').one()
            entries = sorted(collection.checklist_entries, key=lambda entry: entry.id)
            entries[0].required_quantity = entries[0].owned_quantity = 5
            entries[1].owned_quantity = 1
            set_hidden(db, entries[0], True)
            custom = CardVariant(card=entries[1].variant.card, name='Custom copy', normalized_name='custom copy', is_custom=True, price_override=12.345)
            db.add(custom)
            db.flush()
            db.add(ChecklistEntry(binder_id=collection.id, variant_id=custom.id, required_quantity=3, owned_quantity=3))
            db.commit()
        with self.measured() as (db, user, queries, loaded):
            expected = get_collections(Response(), db=db, lang='en')[0]['checklist']
        with self.measured() as (db, user, queries, loaded):
            actual = get_collections(Response(), db=db, lang='en', include_missing_values=False)[0]['checklist']
            self.assertEqual((actual['entry_count'], actual['hidden_count'], actual['required_quantity'], actual['collected_quantity'], actual['owned_quantity']), (41, 1, 40, 2, 9))
            for key in ['entry_count', 'hidden_count', 'required_quantity', 'collected_quantity', 'owned_quantity', 'owned_value', 'owned_value_quote', 'currency']:
                self.assertEqual(actual[key], expected[key], key)
            self.assertFalse(any(isinstance(row, ChecklistEntry) for row in loaded))
            self.assertEqual({row.id for row in loaded if isinstance(row, Card)}, {'tcgc0_en', 'tcgc1_en'})

    def test_gallery_recalculates_live_ownership_without_a_persistent_cache(self):
        with self.sessions() as db:
            collection = db.query(Binder).filter_by(catalogue_set_id='set_en').one()
            entry_id = collection.checklist_entries[0].id
        for quantity in (0, 4, 1, 0):
            with self.sessions() as db:
                entry = db.get(ChecklistEntry, entry_id)
                entry.required_quantity = max(1, quantity)
                entry.owned_quantity = quantity
                db.commit()
            with self.measured() as (db, user, queries, loaded):
                summary = get_collections(Response(), db=db, lang='en', include_missing_values=False)[0]['checklist']
                self.assertEqual(summary['owned_quantity'], quantity)
                self.assertEqual(summary['collected_quantity'], int(quantity > 0))
                self.assertEqual(summary['required_quantity'], 40)

    def test_missing_price_timestamps_are_not_queried_repeatedly(self):
        with self.measured() as (db, user, queries, loaded):
            card = db.get(Card, 'tcgc0_en')
            pricing = PricingContext(db)
            pricing.prepare([card])
            first = pricing.collector_quote(card, 'Normal Holo')
            before = len(queries)
            for _ in range(50):
                self.assertEqual(pricing.collector_quote(card, 'Normal Holo'), first)
            self.assertEqual(len(queries), before)
            self.assertEqual(first['source_amount'], 10)
            self.assertIsNone(first['price_checked_at'])
            db.add(Setting(key='tcgc_price_attempt:' + card.id, value='{"success_at":"2026-11-21T12:00:00Z"}'))
            db.commit()
            later = PricingContext(db)
            later.prepare([card])
            self.assertEqual(later.collector_quote(card, 'Normal Holo')['price_checked_at'], '2026-11-21T12:00:00Z')

    def test_guest_collection_details_batch_prices_and_relationships(self):
        with self.measured() as (db, user, queries, loaded):
            data = get_collection_detail('set_en', Response(), db=db)
            self.assertEqual(len(data['entries']), 80)
            self.assertLessEqual(len(queries), 25)

    def test_reopening_complete_sets_does_not_repeat_enrollment_or_write_rows(self):
        with self.sessions() as db:
            open_collection('set_en', db=db, current_user=db.get(User, self.owner_id))
        with self.measured() as (db, user, queries, loaded), patch('services.checklists.add_cards', side_effect=AssertionError('Already enrolled')):
            result = open_collection('set_en', db=db, current_user=user)
            self.assertEqual(len(result['entries']), 80)
            self.assertFalse(any(sql.lstrip().upper().startswith(('INSERT', 'UPDATE', 'DELETE')) for sql in queries))
            self.assertLessEqual(len(queries), 24)

    def test_gallery_value_only_loads_its_set_without_serializing_or_enrolling_cards(self):
        with self.measured() as (db, user, queries, loaded), patch('api.checklists.card_payload', side_effect=AssertionError('No card payloads needed')):
            data = get_collection_value('set_en', Response(), db=db)
            self.assertEqual(data['complete_value'], 1200)
            self.assertNotIn('entries', data)
            self.assertTrue(all(card.lang == 'en' for card in loaded if isinstance(card, Card)))
            self.assertFalse(any(isinstance(row, ChecklistEntry) for row in loaded))
            self.assertFalse(any(sql.lstrip().upper().startswith(('INSERT', 'UPDATE', 'DELETE')) for sql in queries))
            self.assertLessEqual(len(queries), 25)

    def test_bulk_add_uses_one_insert_for_many_card_variants(self):
        with self.measured() as (db, user, queries, loaded):
            binder = Binder(name='Batch', binder_type='binder', user_id=user.id)
            db.add(binder)
            db.flush()
            queries.clear()
            result = add_cards(db, binder, user.id, [f'tcgc{index}_en' for index in range(40)])
            self.assertEqual(result['added'], 80)
            self.assertEqual(len(binder.checklist_entries), 80)
            self.assertEqual(sum(sql.lstrip().upper().startswith('INSERT INTO CHECKLIST_ENTRIES') for sql in queries), 1)
