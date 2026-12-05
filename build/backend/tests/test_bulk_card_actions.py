import json
import unittest
from time import perf_counter
from unittest.mock import patch

from fastapi import Depends, FastAPI, Response
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, event
from sqlalchemy.orm import Session
from sqlalchemy.pool import StaticPool

from api.auth import require_admin_api_access
from api.checklists import router as checklist_router, EntryBulkUpdate, update_entries_bulk, get_collections, get_catalogue
from api.graded_collections import router as graded_router
from api.shopping_cart import router as cart_router
from api.pokedex import router as pokedex_router
from api.wishlist import router as wishlist_router
from database import Base, get_db
from models import Binder, BinderCard, Card, CardVariant, ChecklistEntry, Set, Setting, User, UserSetting, WishlistItem
from services.auth import create_access_token
from services.checklist_quantities import save_binder_targets, required_quantity
from services.collection_hidden_cards import is_hidden
from services.pokedex_preferences import preference_key


class BulkCardActionsTests(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine('sqlite://', connect_args={'check_same_thread': False}, poolclass=StaticPool)
        Base.metadata.create_all(self.engine)
        self.db = Session(self.engine, expire_on_commit=False)
        self.admin = User(username='owner', role='admin', hashed_password='test-only', is_active=True)
        self.other = User(username='other', role='trainer', hashed_password='test-only', is_active=True)
        self.card = Card(id='tcgc51449_en', tcg_card_id='tcgc51449', name='Moltres', lang='en', set_id='set', dex_ids=[146], is_custom=False, official_variants_locked=True)
        self.db.add_all([self.admin, self.other, self.card, Set(id='set_en', tcg_set_id='set', lang='en', name='Set'), Setting(key='tcgdex_sync_languages', value='en')])
        self.db.flush()
        self.variants = [CardVariant(card=self.card, name=name, normalized_name=name.casefold(), is_custom=False) for name in ['Normal', 'Reverse Holo']]
        self.lists = [Binder(name=kind, binder_type=kind, user_id=self.admin.id, catalogue_set_id='set_en' if kind == 'collection' else None) for kind in ['collection', 'binder', 'deck', 'graded']]
        self.foreign = Binder(name='Other', binder_type='binder', user_id=self.other.id)
        self.db.add_all(self.variants + self.lists + [self.foreign]); self.db.flush()
        self.entries = {}
        for binder in self.lists[:3] + [self.foreign]:
            rows = [ChecklistEntry(binder_id=binder.id, variant_id=v.id, required_quantity=3 if binder.binder_type != 'collection' else 1, owned_quantity=0) for v in self.variants]
            self.entries[binder.id] = rows; self.db.add_all(rows)
        self.db.commit()
        self.headers = {'Authorization': 'Bearer ' + create_access_token({'sub': str(self.admin.id), 'role': 'admin'})}
        app = FastAPI(dependencies=[Depends(require_admin_api_access)])
        for router, prefix in [(checklist_router, 'checklists'), (graded_router, 'graded'), (cart_router, 'cart'), (pokedex_router, 'pokedex'), (wishlist_router, 'wishlist')]:
            app.include_router(router, prefix='/api/' + prefix)
        app.dependency_overrides[get_db] = lambda: self.db
        self.client = TestClient(app)

    def tearDown(self):
        self.client.close(); self.db.close(); self.engine.dispose()

    def post(self, binder, action, ids=None, headers=None):
        return self.client.post(f'/api/checklists/lists/{binder.id}/entries/bulk', headers=self.headers if headers is None else headers,
            json={'entry_ids': ids or [row.id for row in self.entries[binder.id]], 'action': action})

    def test_bulk_hidden_is_per_variant_reversible_and_preserves_owned_copies(self):
        collection = self.lists[0]; normal, reverse = self.entries[collection.id]
        normal.required_quantity = normal.owned_quantity = 5; self.db.commit()
        result = self.post(collection, 'hide', [normal.id, normal.id])
        self.assertEqual(result.status_code, 200, result.text)
        self.assertEqual(result.json()['updated'], 1)
        self.assertTrue(is_hidden(normal)); self.assertFalse(is_hidden(reverse))
        self.assertEqual(normal.owned_quantity, 5)
        self.assertEqual(self.post(collection, 'restore', [normal.id]).status_code, 200)
        self.assertFalse(is_hidden(normal)); self.assertEqual(normal.owned_quantity, 5)

    def test_cross_scope_ids_fail_before_any_mutation_and_guest_cannot_write(self):
        collection = self.lists[0]; first = self.entries[collection.id][0]
        bad = self.post(collection, 'owned', [first.id, self.entries[self.foreign.id][0].id])
        self.assertEqual(bad.status_code, 404, bad.text); self.assertEqual(first.owned_quantity, 0)
        self.assertEqual(self.post(self.foreign, 'owned').status_code, 404)
        self.assertEqual(self.post(collection, 'hide', headers={}).status_code, 401)
        self.assertEqual(self.post(collection, 'remove').status_code, 409)
        self.assertEqual(self.post(self.lists[1], 'hide').status_code, 422)
        self.assertEqual(self.db.query(ChecklistEntry).count(), 8)

    def test_owned_keeps_binder_surplus_targets_and_deck_capacity(self):
        binder = self.lists[1]; row = self.entries[binder.id][0]
        row.required_quantity = row.owned_quantity = 5
        save_binder_targets(self.db, binder, {row.variant_id: (2, 5)}); self.db.commit()
        self.assertEqual(self.post(binder, 'owned').status_code, 200)
        self.assertEqual((row.owned_quantity, required_quantity(row)), (5, 2))
        self.assertEqual(self.post(binder, 'missing').status_code, 200)
        self.assertEqual((row.owned_quantity, required_quantity(row)), (0, 2))
        deck = self.lists[2]
        self.assertEqual(self.post(deck, 'owned').status_code, 200)
        self.assertTrue(all(row.owned_quantity == 3 and row.required_quantity == 3 for row in self.entries[deck.id]))
        self.assertEqual(self.post(binder, 'remove').status_code, 200)
        self.assertFalse(self.db.query(UserSetting).filter(UserSetting.key.startswith(f'binder_required_target:{binder.id}:')).all())

    def test_cart_selection_resolves_exact_variant_and_grade_without_prices_or_inventory_writes(self):
        with patch('services.catalogue_prices.PricingContext', side_effect=AssertionError('Resolver should not value cards')):
            result = self.client.post('/api/cart/resolve-selection', json={'items': [{'card_id': self.card.id, 'variant_key': 'reverse holo', 'kind': 'graded', 'company': 'CGC', 'grade': '10', 'special': 'pristine'}]})
        self.assertEqual(result.status_code, 200, result.text)
        item = result.json()['items'][0]
        self.assertEqual((item['variant_key'], item['company'], item['special']), ('reverse holo', 'CGC', 'pristine'))
        self.assertEqual(self.db.query(ChecklistEntry).filter(ChecklistEntry.owned_quantity > 0).count(), 0)
        for body, status in [({'card_id': self.card.id, 'variant_key': 'custom'}, 422), ({'card_id': self.card.id, 'kind': 'graded', 'grade': '11'}, 422), ({'card_id': self.card.id, 'kind': 'graded', 'company': 'PSA', 'special': 'black'}, 422), ({'card_id': 'private'}, 404)]:
            response = self.client.post('/api/cart/resolve-selection', json={'items': [body]})
            self.assertEqual(response.status_code, status, response.text)
        self.card.is_custom = True; self.db.commit()
        self.assertEqual(self.client.post('/api/cart/resolve-selection', json={'items': [{'card_id': self.card.id}]}).status_code, 404)

    def test_graded_and_wishlist_bulk_delete_only_selected_owned_entries(self):
        graded = self.lists[3]
        slabs = [BinderCard(binder_id=b.id, card_id=self.card.id, required_quantity=1) for b in [graded, self.foreign]]
        self.db.add_all(slabs); self.db.flush()
        for slab in slabs: self.db.add(Setting(key=f'graded_card:{slab.id}', value='{}'))
        wishes = [WishlistItem(user_id=u.id, card_id=self.card.id, quantity=1) for u in [self.admin, self.other]]
        self.db.add_all(wishes); self.db.commit()
        url = f'/api/graded/lists/{graded.id}/cards/bulk-remove'
        result = self.client.post(url, headers=self.headers, json={'entry_ids': [s.id for s in slabs]})
        self.assertEqual(result.status_code, 404, result.text)
        result = self.client.post(url, headers=self.headers, json={'entry_ids': [slabs[0].id]})
        self.assertEqual(result.status_code, 200, result.text)
        self.assertIsNotNone(self.db.get(Setting, f'graded_card:{slabs[1].id}'))
        result = self.client.post('/api/wishlist/bulk-remove', headers=self.headers, json={'item_ids': [w.id for w in wishes]})
        self.assertEqual(result.status_code, 404)
        result = self.client.post('/api/wishlist/bulk-remove', headers=self.headers, json={'item_ids': [wishes[0].id]})
        self.assertEqual(result.status_code, 200)
        self.assertEqual(self.db.query(WishlistItem).count(), 1)

    def test_pokedex_bulk_requires_explicit_preferred_card_and_is_language_scoped(self):
        key = preference_key('en', 'grouped', '146')
        pref = UserSetting(user_id=self.admin.id, key=key, value=json.dumps({'preferred_card_id': self.card.id, 'owned': False}))
        self.db.add(pref); self.db.commit()
        url = '/api/pokedex/ownership/bulk?lang=en'
        result = self.client.post(url, headers=self.headers, json={'entry_ids': ['146', '1'], 'owned': True})
        self.assertEqual(result.status_code, 422, result.text)
        self.assertFalse(json.loads(pref.value)['owned'])
        result = self.client.post(url, headers=self.headers, json={'entry_ids': ['146'], 'owned': True})
        self.assertEqual(result.status_code, 200, result.text); self.assertTrue(json.loads(pref.value)['owned'])
        self.assertEqual(self.client.post('/api/pokedex/ownership/bulk?lang=ja', headers=self.headers, json={'entry_ids': ['146'], 'owned': True}).status_code, 422)
        self.assertEqual(self.client.post(url, json={'entry_ids': ['146'], 'owned': False}).status_code, 401)

    def test_large_synthetic_catalogue_and_bulk_operations_stay_under_one_second(self):
        cards = [dict(id=f'load{i}_en', name=f'Card {i}', lang='en', set_id='set', is_custom=False) for i in range(20000)]
        self.db.execute(Card.__table__.insert(), cards); self.db.commit()
        with patch('services.catalogue_prices.get_snapshot', return_value={}), patch('httpx.Client.send', side_effect=AssertionError('No network in view tests')):
            start = perf_counter()
            gallery = get_collections(Response(), db=self.db, lang='en', include_checklist=False)
            self.assertEqual(len(gallery), 1); self.assertLess(perf_counter() - start, 1)
            start = perf_counter()
            page = get_catalogue(db=self.db, current_user=self.admin, lang='en', q='Card 999', page=1, page_size=24)
            self.assertEqual(page['total'], 11); self.assertLess(perf_counter() - start, 1)
        variants = [CardVariant(card_id=f'load{i}_en', name='Normal', normalized_name='normal', is_custom=False) for i in range(1000)]
        self.db.add_all(variants); self.db.flush()
        entries = [ChecklistEntry(binder_id=self.lists[0].id, variant_id=v.id, required_quantity=1, owned_quantity=0) for v in variants]
        self.db.add_all(entries); self.db.commit()
        queries = []
        def count(*args): queries.append(1)
        event.listen(self.engine, 'before_cursor_execute', count)
        try:
            start = perf_counter()
            result = update_entries_bulk(self.lists[0].id, EntryBulkUpdate(entry_ids=[e.id for e in entries], action='hide'), db=self.db, current_user=self.admin)
            elapsed = perf_counter() - start
        finally:
            event.remove(self.engine, 'before_cursor_execute', count)
        self.assertEqual(result['updated'], 1000); self.assertLess(elapsed, 1)
        self.assertLessEqual(len(queries), 8, 'Bulk hide must not query once per card')

    def test_empty_catalogue_queries_stay_under_one_second(self):
        self.db.query(ChecklistEntry).delete(); self.db.query(CardVariant).delete(); self.db.query(Card).delete(); self.db.commit()
        start = perf_counter()
        result = get_catalogue(db=self.db, current_user=self.admin, lang='en', page=1, page_size=24)
        self.assertEqual(result['cards'], []); self.assertLess(perf_counter() - start, 1)
