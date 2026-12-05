import tempfile
import unittest
from decimal import Decimal
from pathlib import Path
from unittest.mock import patch

from fastapi import Depends, FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text
from sqlalchemy.orm import sessionmaker

from api.auth import require_admin_api_access
from api.checklists import router
from database import Base, get_db
from models import Binder, Card, ChecklistEntry, Set, Setting, User, UserSetting
from services.auth import create_access_token
from services.checklists import add_cards, ensure_official_collection, freeze_official_variants


class CollectionHiddenCardTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.path = Path(self.directory.name) / 'existing.sqlite3'
        self.engine = create_engine(f'sqlite:///{self.path.as_posix()}', connect_args={'check_same_thread': False})
        Base.metadata.create_all(self.engine)
        self.sessions = sessionmaker(bind=self.engine)
        with self.sessions() as db:
            admin = User(username='admin', hashed_password='unused', role='admin', is_active=True)
            other = User(username='other', hashed_password='unused', role='trainer', is_active=True)
            card = Card(id='card_en', name='Bulbasaur', number='001', set_id='set', lang='en', variants_normal=True, variants_reverse=True, price_trend=4, price_trend_holo=9, images_small='https://example.test/saved-card.jpg')
            freeze_official_variants(card)
            db.add_all([admin, other, card, Set(id='set_en', tcg_set_id='set', name='Official', lang='en'), Setting(key='pricing_provider', value='legacy')])
            db.flush()
            self.admin_id, self.other_id = admin.id, other.id
            official = ensure_official_collection(db, admin.id, 'set_en')
            another = ensure_official_collection(db, other.id, 'set_en')
            self.list_id, self.other_list_id = official.id, another.id
            self.ids = {entry.variant.normalized_name: entry.id for entry in official.checklist_entries}
            self.non_collections = []
            for kind in ('binder', 'deck'):
                binder = Binder(name=kind, binder_type=kind, user_id=admin.id)
                db.add(binder)
                db.flush()
                add_cards(db, binder, admin.id, [card.id])
                self.non_collections.append((binder.id, binder.checklist_entries[0].id))
            normal = db.get(ChecklistEntry, self.ids['normal'])
            normal.required_quantity, normal.owned_quantity = 2, 2
            db.add(UserSetting(user_id=admin.id, key='unrelated', value='preserve me'))
            db.commit()
            self.schema = db.execute(text("SELECT name,sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY name")).all()
        self.headers = {'Authorization': 'Bearer ' + create_access_token({'sub': str(self.admin_id), 'role': 'admin'})}
        app = FastAPI(dependencies=[Depends(require_admin_api_access)])
        app.include_router(router, prefix='/api/checklists')
        def test_db():
            with self.sessions() as db:
                yield db
        app.dependency_overrides[get_db] = test_db
        self.client = TestClient(app)

    def tearDown(self):
        self.client.close()
        self.engine.dispose()
        self.directory.cleanup()

    def update(self, key, **updates):
        return self.client.put(f'/api/checklists/lists/{self.list_id}/entries/{self.ids[key]}', headers=self.headers, json=updates)

    def detail(self):
        response = self.client.get('/api/checklists/collections/set_en')
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def test_hide_restore_excludes_only_the_variant_from_completion_and_missing_value(self):
        original = self.detail()
        self.assertEqual((original['list']['collected_quantity'], original['list']['required_quantity']), (1, 2))
        response = self.update('reverse holo', is_hidden=True)
        self.assertEqual(response.status_code, 200, response.text)
        self.assertTrue(response.json()['is_hidden'])
        self.assertFalse(response.json()['owned'])
        self.assertEqual(response.json()['missing_quantity'], 0)
        hidden = self.detail()
        self.assertEqual((hidden['list']['collected_quantity'], hidden['list']['required_quantity'], hidden['list']['hidden_count']), (1, 1, 1))
        self.assertEqual((hidden['list']['owned_quantity'], hidden['list']['owned_value'], hidden['list']['missing_value']), (2, 8, 0))
        self.assertEqual(len(hidden['entries']), 2)
        self.assertFalse(next(row for row in hidden['entries'] if row['variant_key'] == 'normal')['is_hidden'])
        self.assertEqual(self.update('reverse holo', is_hidden=False).status_code, 200)
        restored = self.detail()
        self.assertEqual((restored['list']['required_quantity'], restored['list']['hidden_count'], restored['list']['missing_value']), (2, 0, 9))
        with self.sessions() as db:
            self.assertEqual(db.query(UserSetting).filter(UserSetting.key.startswith('collection_hidden:')).count(), 0)
            self.assertEqual(db.query(UserSetting).filter_by(key='unrelated').one().value, 'preserve me')
            self.assertEqual(db.execute(text("SELECT name,sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY name")).all(), self.schema)

    def test_complete_value_is_one_each_and_updates_for_hide_restore_and_bulk_actions(self):
        value_url = '/api/checklists/collections/set_en/value'
        original = self.client.get(value_url)
        self.assertEqual(original.status_code, 200, original.text)
        self.assertEqual(original.headers['cache-control'], 'no-store')
        self.assertEqual(original.json()['complete_value'], 13)
        self.assertNotIn('entries', original.json())
        self.assertEqual(self.detail()['list']['complete_value'], 13)
        self.assertEqual(self.update('normal', owned_quantity=5).status_code, 200)
        self.assertEqual(self.detail()['list']['complete_value'], 13)  # Extra copies are inventory only.
        self.assertEqual(self.update('normal', is_hidden=True).status_code, 200)
        self.assertEqual(self.detail()['list']['complete_value'], 9)
        self.assertEqual(self.client.get(value_url).json()['complete_value'], 9)
        admin = self.client.post('/api/checklists/collections/set_en', headers=self.headers).json()
        self.assertEqual(admin['list']['complete_value'], 9)
        bulk = f'/api/checklists/lists/{self.list_id}/entries/bulk'
        response = self.client.post(bulk, headers=self.headers, json={'entry_ids': list(self.ids.values()), 'action': 'hide'})
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(self.detail()['list']['complete_value'], 0)
        self.assertEqual(self.client.get(value_url).json()['complete_value'], 0)
        response = self.client.post(bulk, headers=self.headers, json={'entry_ids': list(self.ids.values()), 'action': 'restore'})
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(self.detail()['list']['complete_value'], 13)
        self.assertEqual(self.client.get(value_url).json()['complete_value'], 13)
        self.assertEqual(self.update('normal', owned_quantity=0).status_code, 200)
        self.assertEqual(self.detail()['list']['complete_value'], 13)

    def test_untracked_collection_also_has_a_full_set_estimate_without_creating_inventory(self):
        with self.sessions() as db:
            db.add_all([Set(id='other_en', tcg_set_id='other', name='Other', lang='en'),
                        Card(id='other_card_en', set_id='other', name='Other card', lang='en', variants_normal=True, price_trend=7)])
            db.commit()
        response = self.client.get('/api/checklists/collections/other_en')
        self.assertEqual(response.status_code, 200, response.text)
        self.assertIsNone(response.json()['list']['id'])
        self.assertEqual(response.json()['list']['complete_value'], 7)
        value = self.client.get('/api/checklists/collections/other_en/value')
        self.assertEqual(value.status_code, 200, value.text)
        self.assertEqual(value.json()['complete_value'], 7)
        self.assertEqual(self.client.get('/api/checklists/collections/nonexistent/value').status_code, 404)
        with self.sessions() as db:
            self.assertIsNone(db.query(Binder).filter_by(catalogue_set_id='other_en').first())

    def test_full_set_quotes_keep_precision_euro_and_unknown_prices(self):
        from services.catalogue_prices import PricingContext
        from services.checklists import collection_complete_value
        def rates(source, target, **kwargs):
            return {'bank_buy_rate': 1 if source == target else 100, 'bank_sell_rate': 1 if source == target else 120,
                    'provider': 'Test bank', 'provider_date': '2026-12-02', 'stale': False, 'rate_label': 'Test bank'}
        with self.sessions() as db, patch('services.catalogue_prices.get_snapshot', return_value={}), patch('services.catalogue_prices.conversion_rates', side_effect=rates):
            pricing = PricingContext(db, currency='JPY')
            value = pricing.quote((Decimal('0.005'), 'EUR', 'Test price'))
            entries = [{'price_quote': value, 'owned_quantity': 99}, {'price_quote': value}, {'price_quote': None, 'is_hidden': True}]
            result = collection_complete_value(entries, pricing)
            self.assertEqual(result['complete_value'], 1.1)
            self.assertEqual(result['complete_value_quote']['eur_quote']['amount'], .01)
            self.assertEqual(result['unpriced_complete_variants'], 0)
            entries.append({'price_quote': None})
            partial = collection_complete_value(entries, pricing)
            self.assertEqual(partial['complete_value'], 1.1)
            self.assertEqual(partial['unpriced_complete_variants'], 1)
            self.assertTrue(partial['complete_value_quote']['incomplete'])
            unknown = collection_complete_value([{'price_quote': None}], pricing)
            self.assertIsNone(unknown['complete_value'])
            self.assertIsNone(unknown['complete_value_quote']['eur_quote']['amount'])
            self.assertEqual(collection_complete_value([], pricing)['complete_value'], 0)

    def test_hidden_owned_cards_survive_reopening_and_repeated_imports_without_affecting_other_lists(self):
        self.assertEqual(self.update('normal', is_hidden=True).status_code, 200)
        reopened = self.client.post('/api/checklists/collections/set_en', headers=self.headers)
        self.assertEqual(reopened.status_code, 200, reopened.text)
        hidden = next(row for row in reopened.json()['entries'] if row['variant_key'] == 'normal')
        self.assertTrue(hidden['is_hidden'])
        self.assertEqual(hidden['owned_quantity'], 2)
        self.assertEqual(hidden['card']['images_small'], 'https://example.test/saved-card.jpg')
        self.assertEqual(reopened.json()['list']['collected_quantity'], 0)
        options = self.client.get('/api/checklists/cards/card_en', params={'list_id': self.list_id}, headers=self.headers).json()['variants']
        self.assertTrue(next(row for row in options if row['key'] == 'normal')['is_hidden'])
        with self.sessions() as db:
            self.assertEqual((db.get(ChecklistEntry, self.ids['normal']).owned_quantity, db.get(ChecklistEntry, self.ids['normal']).required_quantity), (2, 2))
            other = db.get(Binder, self.other_list_id)
            from services.checklists import list_summary
            self.assertEqual(list_summary(other)['hidden_count'], 0)
            for list_id, _ in self.non_collections:
                self.assertEqual(list_summary(db.get(Binder, list_id))['hidden_count'], 0)
        self.assertEqual(self.update('normal', is_hidden=False).status_code, 200)
        self.assertEqual(self.detail()['list']['collected_quantity'], 1)

    def test_visibility_edits_require_admin_and_cannot_apply_to_binders_or_decks(self):
        url = f'/api/checklists/lists/{self.list_id}/entries/{self.ids["normal"]}'
        for headers in ({}, {'Authorization': 'Bearer ' + create_access_token({'sub': str(self.other_id), 'role': 'trainer'})}):
            response = self.client.put(url, headers=headers, json={'is_hidden': True})
            self.assertIn(response.status_code, (401, 403))
        for list_id, entry_id in self.non_collections:
            response = self.client.put(f'/api/checklists/lists/{list_id}/entries/{entry_id}', headers=self.headers, json={'is_hidden': True})
            self.assertEqual(response.status_code, 422, response.text)
        for value in ('true', 1):
            self.assertEqual(self.update('normal', is_hidden=value).status_code, 422)
        self.assertEqual(self.detail()['list']['hidden_count'], 0)

    def test_hiding_every_variant_leaves_an_empty_completion_target_and_preserves_owned_inventory(self):
        self.assertEqual(self.update('normal', is_hidden=True).status_code, 200)
        self.assertEqual(self.update('reverse holo', is_hidden=True).status_code, 200)
        summary = self.detail()['list']
        self.assertEqual((summary['required_quantity'], summary['collected_quantity'], summary['hidden_count']), (0, 0, 2))
        self.assertEqual((summary['owned_quantity'], summary['owned_value']), (2, 8))
        # An ownership edit must not silently restore a hidden variant.
        response = self.update('normal', owned_quantity=3)
        self.assertEqual(response.status_code, 200, response.text)
        self.assertTrue(response.json()['is_hidden'])
        self.assertEqual(self.detail()['list']['required_quantity'], 0)
