"""Trade Binder designation and exact, batch-loaded availability without migrations."""

import copy
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi import Depends, FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import event, inspect
from sqlalchemy.orm import sessionmaker

from api.auth import require_admin_api_access
from api.checklists import router
from api.shopping_cart import router as cart_router
from database import Base, get_db
from models import Binder, Card, CardVariant, ChecklistEntry, Set, Setting, User, UserSetting
from services.auth import create_access_token
from services.card_availability import annotate_availability
from services.collection_hidden_cards import set_hidden
from services.checklist_quantities import PREFIX as TARGET_PREFIX
from services.sqlite_database import create_sqlite_engine
from services.trade_binders import PREFIX, set_trade_binder


class TradeBinderTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        path = Path(self.directory.name) / 'existing.sqlite3'
        self.engine = create_sqlite_engine(f'sqlite:///{path.as_posix()}')
        Base.metadata.create_all(self.engine)
        self.schema = self.schema_snapshot()
        self.sessions = sessionmaker(bind=self.engine)
        self.db = self.sessions()
        self.admin = User(username='admin', hashed_password='existing-hash', role='admin', is_active=True)
        self.other = User(username='other', hashed_password='other-hash', role='admin', is_active=True)
        self.db.add_all([self.admin, self.other, Setting(key='pricing_provider', value='legacy'),
                         Setting(key='tcgdex_sync_languages', value='["en","ja"]'),
                         Set(id='set_en', tcg_set_id='set', name='Set', lang='en')])
        self.db.flush()
        self.cards = {}
        self.variants = {}
        for card_id, language, number in [('card_en', 'en', '1'), ('reprint_en', 'en', '2'), ('card_ja', 'ja', '1')]:
            card = Card(id=card_id, name='Same Pokemon', lang=language, number=number, set_id='set',
                        variants_normal=True, variants_reverse=True, official_variants_locked=True, price_trend=4)
            self.db.add(card)
            self.cards[card_id] = card
            for name in ['Normal', 'Reverse Holo']:
                variant = CardVariant(card=card, name=name, normalized_name=name.lower(), is_custom=False)
                self.db.add(variant)
                self.variants[card_id, name.lower()] = variant
        self.lists = {}
        for name, kind, owner, public in [('Trade', 'binder', self.admin, True), ('Private Trade', 'binder', self.admin, False),
                                         ('Ordinary', 'binder', self.admin, True), ('Deck', 'deck', self.admin, False),
                                         ('Set', 'collection', self.admin, True), ('Other Owner', 'binder', self.other, True)]:
            binder = Binder(name=name, binder_type=kind, user_id=owner.id, is_public=public,
                            catalogue_set_id='set_en' if kind == 'collection' else None)
            self.db.add(binder)
            self.db.flush()
            self.lists[name] = binder
            if name in {'Trade', 'Private Trade', 'Other Owner'}:
                set_trade_binder(self.db, binder, True)
        self.entries = {}
        for name, finish, required, owned in [('Trade', 'reverse holo', 3, 2), ('Trade', 'normal', 1, 0),
                                              ('Private Trade', 'reverse holo', 1, 1), ('Ordinary', 'normal', 2, 2),
                                              ('Deck', 'reverse holo', 3, 0), ('Set', 'reverse holo', 1, 0),
                                              ('Other Owner', 'reverse holo', 4, 4)]:
            entry = ChecklistEntry(binder=self.lists[name], variant=self.variants['card_en', finish],
                                   required_quantity=required, owned_quantity=owned)
            self.db.add(entry)
            self.entries[name, finish] = entry
        self.db.commit()
        self.headers = {'Authorization': 'Bearer ' + create_access_token({'sub': str(self.admin.id), 'role': 'admin'})}
        self.other_headers = {'Authorization': 'Bearer ' + create_access_token({'sub': str(self.other.id), 'role': 'admin'})}
        app = FastAPI(dependencies=[Depends(require_admin_api_access)])
        app.include_router(router, prefix='/api/checklists')
        app.include_router(cart_router, prefix='/api/cart')

        def test_db():
            with self.sessions() as db:
                yield db

        app.dependency_overrides[get_db] = test_db
        self.client = TestClient(app)
        self.rates = patch('services.catalogue_prices.get_snapshot', return_value={})
        self.rates.start()

    def tearDown(self):
        self.rates.stop()
        self.client.close()
        self.db.close()
        self.engine.dispose()
        self.directory.cleanup()

    def url(self, name):
        return f'/api/checklists/lists/{self.lists[name].id}'

    def schema_snapshot(self):
        return {name: [{**column, 'type': str(column['type'])} for column in inspect(self.engine).get_columns(name)]
                for name in inspect(self.engine).get_table_names()}

    def payload(self):
        return [{'id': card_id, 'variants': [{'key': 'normal'}, {'key': 'reverse holo'}]} for card_id in self.cards]

    def test_designation_defaults_off_and_create_edit_delete_preserve_existing_schema(self):
        response = self.client.post('/api/checklists/lists', json={'name': 'New'}, headers=self.headers)
        self.assertFalse(response.json()['is_trade_binder'])
        response = self.client.post('/api/checklists/lists', json={'name': 'New Trade', 'is_trade_binder': True}, headers=self.headers)
        self.assertEqual(response.status_code, 200, response.text)
        self.assertTrue(response.json()['is_trade_binder'])
        url = f"/api/checklists/lists/{response.json()['id']}"
        self.assertTrue(self.client.get(url, headers=self.headers).json()['list']['is_trade_binder'])
        for enabled in [False, True]:
            result = self.client.put(url, json={'is_trade_binder': enabled}, headers=self.headers)
            self.assertEqual(result.json()['is_trade_binder'], enabled)
            self.assertEqual(self.client.get(url, headers=self.headers).json()['list']['is_trade_binder'], enabled)
        self.assertEqual(self.client.delete(url, headers=self.headers).status_code, 200)
        with self.sessions() as db:
            self.assertIsNone(db.query(UserSetting).filter_by(user_id=self.admin.id, key=PREFIX + url.rsplit('/', 1)[-1]).first())
            self.assertEqual(db.get(ChecklistEntry, self.entries['Trade', 'reverse holo'].id).owned_quantity, 2)
        self.assertEqual(self.schema, self.schema_snapshot())

    def test_only_admins_can_change_their_own_binders_and_only_binders_qualify(self):
        self.assertEqual(self.client.put(self.url('Ordinary'), json={'is_trade_binder': True}).status_code, 401)
        self.assertEqual(self.client.put(self.url('Ordinary'), json={'is_trade_binder': True}, headers=self.other_headers).status_code, 401)
        for kind in ['deck', 'graded']:
            response = self.client.post('/api/checklists/lists', json={'name': 'Invalid', 'type': kind, 'is_trade_binder': True}, headers=self.headers)
            self.assertEqual(response.status_code, 422)
        self.assertEqual(self.client.put(self.url('Deck'), json={'is_trade_binder': True}, headers=self.headers).status_code, 422)
        self.assertEqual(self.client.put(self.url('Ordinary'), json={'is_trade_binder': 'false'}, headers=self.headers).status_code, 422)

    def test_source_requires_exact_printing_language_variant_and_positive_ownership(self):
        payload = annotate_availability(self.db, self.payload(), self.admin.id)
        sources = payload[0]['availability']
        self.assertEqual([(row['list_name'], row['quantity'], row['variant_key']) for row in sources],
                         [('Private Trade', 1, 'reverse holo'), ('Trade', 2, 'reverse holo')])
        self.assertEqual(payload[0]['variants'][0]['availability'], [])
        self.assertEqual(payload[0]['variants'][1]['availability'], sources)
        self.assertEqual(payload[1]['availability'], [])
        self.assertEqual(payload[2]['availability'], [])

    def test_collection_keeps_one_copy_and_offers_only_surplus_without_trade_binders(self):
        self.entries['Set', 'reverse holo'].owned_quantity = 1
        set_trade_binder(self.db, self.lists['Trade'], False)
        set_trade_binder(self.db, self.lists['Private Trade'], False)
        self.db.commit()
        self.assertEqual(annotate_availability(self.db, self.payload(), self.admin.id)[0]['availability'], [])
        self.entries['Set', 'reverse holo'].required_quantity = 5
        self.entries['Set', 'reverse holo'].owned_quantity = 5
        self.db.commit()
        source = annotate_availability(self.db, self.payload(), self.admin.id)[0]['availability'][0]
        self.assertEqual((source['list_name'], source['list_type'], source['quantity'], source['reserved_quantity']), ('Set', 'collection', 4, 1))

    def test_binder_surplus_persists_separate_target_progress_and_exact_source_count(self):
        url = self.url('Ordinary') + '/entries/' + str(self.entries['Ordinary', 'normal'].id)
        response = self.client.put(url, json={'owned_quantity': 5}, headers=self.headers)
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual((response.json()['required_quantity'], response.json()['owned_quantity'], response.json()['missing_quantity']), (2, 5, 0))
        response = self.client.get(self.url('Ordinary'), headers=self.headers)
        summary = response.json()['list']
        self.assertEqual((summary['required_quantity'], summary['collected_quantity'], summary['owned_quantity']), (2, 2, 5))
        self.assertEqual((summary['owned_value'], summary['missing_value']), (20, 0))
        options = self.client.get('/api/checklists/cards/card_en', params={'list_id': self.lists['Ordinary'].id}, headers=self.headers).json()
        self.assertEqual(options['list_type'], 'binder')
        normal = next(row for row in options['variants'] if row['key'] == 'normal')
        self.assertEqual((normal['required_quantity'], normal['owned_quantity']), (2, 5))
        with self.sessions() as db:
            row = db.get(ChecklistEntry, self.entries['Ordinary', 'normal'].id)
            self.assertEqual((row.required_quantity, row.owned_quantity), (5, 5))  # Existing constraint remains valid.
            normal_sources = annotate_availability(db, self.payload(), self.admin.id)[0]['variants'][0]['availability']
            self.assertEqual([(row['list_name'], row['quantity'], row['reserved_quantity']) for row in normal_sources], [('Ordinary', 3, 2)])
        self.assertEqual(self.schema_snapshot(), self.schema)
        # The Trade Binder flag releases all copies without losing the saved target.
        self.client.put(self.url('Ordinary'), json={'is_trade_binder': True}, headers=self.headers)
        self.assertEqual(self.client.get('/api/cart/cards/card_en').json()['variants'][0]['availability'][0]['quantity'], 5)
        self.client.put(self.url('Ordinary'), json={'is_trade_binder': False}, headers=self.headers)
        self.assertEqual(self.client.get('/api/cart/cards/card_en').json()['variants'][0]['availability'][0]['quantity'], 3)
        # Lowering the target must not discard owned copies.
        response = self.client.put(url, json={'required_quantity': 1}, headers=self.headers)
        self.assertEqual((response.json()['required_quantity'], response.json()['owned_quantity']), (1, 5))
        self.assertEqual(self.client.get('/api/cart/cards/card_en').json()['variants'][0]['availability'][0]['quantity'], 4)
        response = self.client.put(url, json={'owned_quantity': 0}, headers=self.headers)
        self.assertEqual((response.json()['required_quantity'], response.json()['owned_quantity']), (1, 0))
        self.assertEqual(self.client.get('/api/cart/cards/card_en').json()['variants'][0]['availability'], [])

    def test_add_binder_surplus_validates_ranges_and_delete_cleans_targets(self):
        added = self.client.post(self.url('Ordinary') + '/cards', json={'card_ids': ['card_en'], 'variants': [
            {'key': 'reverse holo', 'required_quantity': 1, 'owned_quantity': 4},
        ]}, headers=self.headers)
        self.assertEqual(added.status_code, 200, added.text)
        detail = self.client.get(self.url('Ordinary'), headers=self.headers).json()
        entry = next(row for row in detail['entries'] if row['variant_key'] == 'reverse holo')
        self.assertEqual((entry['required_quantity'], entry['owned_quantity']), (1, 4))
        url = self.url('Ordinary') + '/entries/' + str(entry['id'])
        for quantity in (-1, 100):
            self.assertEqual(self.client.put(url, json={'owned_quantity': quantity}, headers=self.headers).status_code, 422)
        self.assertEqual(self.client.delete(url, headers=self.headers).status_code, 200)
        self.client.post(self.url('Ordinary') + '/cards', json={'card_ids': ['card_en'], 'variants': [
            {'key': 'reverse holo', 'required_quantity': 2, 'owned_quantity': 1},
        ]}, headers=self.headers)
        detail = self.client.get(self.url('Ordinary'), headers=self.headers).json()
        entry = next(row for row in detail['entries'] if row['variant_key'] == 'reverse holo')
        self.assertEqual((entry['required_quantity'], entry['owned_quantity']), (2, 1))
        self.client.put(self.url('Ordinary') + '/entries/' + str(entry['id']), json={'owned_quantity': 4}, headers=self.headers)
        self.client.delete(self.url('Ordinary'), headers=self.headers)
        with self.sessions() as db:
            self.assertFalse(db.query(UserSetting).filter(UserSetting.key.startswith(TARGET_PREFIX + str(self.lists['Ordinary'].id) + ':')).all())

    def test_surplus_guest_sources_respect_binder_and_official_set_visibility(self):
        self.entries['Set', 'reverse holo'].required_quantity = 3
        self.entries['Set', 'reverse holo'].owned_quantity = 3
        self.db.commit()
        data = self.client.get('/api/cart/cards/card_en').json()['variants'][1]['availability']
        self.assertEqual([(row['list_name'], row['quantity']) for row in data], [('Set', 2), ('Trade', 2)])
        self.db.get(Set, 'set_en').is_digital = True
        self.db.add(Setting(key='tcgdex_digital_sets_enabled', value='false'))
        self.db.commit()
        data = annotate_availability(self.db, self.payload(), self.admin.id, public=True)[0]['variants'][1]['availability']
        self.assertEqual([row['list_name'] for row in data], ['Trade'])

    def test_deck_ownership_is_not_a_source_and_a_partial_target_stays_suppressed(self):
        entry = self.entries['Deck', 'reverse holo']
        entry.owned_quantity = 3
        self.db.commit()
        source_names = {row['list_name'] for row in annotate_availability(self.db, self.payload(), self.admin.id)[0]['availability']}
        self.assertEqual(source_names, {'Trade', 'Private Trade'})

    def test_trade_binders_cannot_receive_hints_and_one_owned_copy_suppresses_partial_targets(self):
        for name in ['Trade', 'Private Trade']:
            self.assertEqual(annotate_availability(self.db, self.payload(), self.admin.id, target=self.lists[name])[0]['availability'], [])
        target = self.lists['Deck']
        self.assertEqual(len(annotate_availability(self.db, self.payload(), self.admin.id, target=target)[0]['availability']), 2)
        self.entries['Deck', 'reverse holo'].owned_quantity = 1  # Target still needs two more.
        self.db.commit()
        self.assertEqual(annotate_availability(self.db, self.payload(), self.admin.id, target=target)[0]['availability'], [])

    def test_hidden_collection_variant_has_no_hint_and_exact_entry_finish_is_respected(self):
        target = self.lists['Set']
        payload = [{'card': {'id': 'card_en'}, 'variant_key': 'normal'}, {'card': {'id': 'card_en'}, 'variant_key': 'reverse holo'}]
        result = annotate_availability(self.db, copy.deepcopy(payload), self.admin.id, target=target)
        self.assertEqual(result[0]['availability'], [])
        self.assertEqual(len(result[1]['availability']), 2)
        set_hidden(self.db, self.entries['Set', 'reverse holo'], True)
        self.db.commit()
        self.assertEqual(annotate_availability(self.db, payload, self.admin.id, target=target)[1]['availability'], [])

    def test_guest_hints_disclose_only_published_trade_binders_and_revoke_immediately(self):
        response = self.client.get(self.url('Ordinary'))
        self.assertEqual(response.status_code, 200, response.text)
        self.assertTrue(all(not row['availability'] for row in response.json()['entries']))
        response = self.client.get('/api/checklists/collections/set_en')
        reverse = next(row for row in response.json()['entries'] if row['variant_key'] == 'reverse holo' and row['card']['id'] == 'card_en')
        self.assertEqual([row['list_name'] for row in reverse['availability']], ['Trade'])
        detail = self.client.get('/api/cart/cards/card_en')
        self.assertEqual(detail.status_code, 200, detail.text)
        self.assertEqual([row['list_name'] for row in detail.json()['availability']], ['Trade'])
        self.client.put(self.url('Trade'), json={'is_public': False}, headers=self.headers)
        self.assertEqual(self.client.get('/api/cart/cards/card_en').json()['availability'], [])

    def test_catalogue_and_entry_update_return_consistent_availability(self):
        response = self.client.get('/api/checklists/catalogue', params={'list_id': self.lists['Deck'].id}, headers=self.headers)
        self.assertEqual(response.status_code, 200, response.text)
        card = next(row for row in response.json()['cards'] if row['id'] == 'card_en')
        self.assertEqual(len(card['availability']), 2)
        url = self.url('Deck') + '/entries/' + str(self.entries['Deck', 'reverse holo'].id)
        result = self.client.put(url, json={'owned_quantity': 1}, headers=self.headers)
        self.assertEqual(result.status_code, 200, result.text)
        self.assertEqual(result.json()['availability'], [])
        result = self.client.put(url, json={'owned_quantity': 0}, headers=self.headers)
        self.assertEqual(len(result.json()['availability']), 2)
        response = self.client.get('/api/checklists/cards/card_en', params={'list_id': self.lists['Trade'].id}, headers=self.headers)
        self.assertEqual(response.json()['availability'], [])

    def test_large_batches_bound_queries_without_loading_entries_per_card(self):
        payload = [{'id': f'unmatched_{index}'} for index in range(1200)] + [{'id': 'card_en'}]
        statements = []
        def count(*args):
            statements.append(args[2])
        with self.sessions() as db:
            event.listen(self.engine, 'before_cursor_execute', count)
            try:
                result = annotate_availability(db, payload, self.admin.id)
            finally:
                event.remove(self.engine, 'before_cursor_execute', count)
        self.assertEqual(len(result[-1]['availability']), 2)
        self.assertEqual(len(statements), 4)  # One marker lookup plus three batches.


if __name__ == '__main__':
    unittest.main()
