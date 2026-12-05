import datetime as dt
import json
import unittest
from time import perf_counter
from unittest.mock import patch

from api.saved_views import router
from models import Binder, Card, CardVariant, ChecklistEntry, Setting
from services import saved_views as views, shopping_cart as cart
from services.checklists import ensure_official_collection
from services.collection_hidden_cards import set_hidden
import test_manual_graded_prices as fixtures


class SavedViewTests(unittest.TestCase):
    setUpFixture = fixtures.ManualGradedPriceTests.setUp
    tearDown = fixtures.ManualGradedPriceTests.tearDown
    slab = fixtures.ManualGradedPriceTests.slab

    def setUp(self):
        self.setUpFixture()
        self.client.app.include_router(router, prefix='/api/saved-views')
        self.slab()  # Supplies deterministic cached prices; no website requests.

    def definition(self, **source):
        return {'operation': 'source', 'sort': 'price_desc', 'source': {'scope': 'catalogue', 'language': 'en', 'q': 'Ninetales', **source}}

    def test_guest_listing_includes_published_admin_views_and_hides_private_views_and_metadata(self):
        saved = self.client.post('/api/saved-views', headers=self.headers, json={'name': 'Published admin view', 'definition': self.definition(), 'is_public': True}).json()
        private = self.client.post('/api/saved-views', headers=self.headers, json={'name': 'Private admin view', 'definition': self.definition(), 'is_public': False}).json()
        response = self.client.get('/api/saved-views')
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.headers['Cache-Control'], 'no-store')
        self.assertEqual(response.headers['Vary'], 'Authorization')
        self.assertEqual([row['id'] for row in response.json()['views']], [saved['id']])
        public = response.json()['views'][0]
        self.assertEqual(public['creator_type'], 'admin')
        self.assertTrue(public['definition']['source']['public_only'])
        for key in ('created_at', 'updated_at', 'revision', 'owner_id'):
            self.assertNotIn(key, public)
        self.assertEqual(self.resolve(public['definition'], authenticated=False)['total'], 2)
        for method, payload in [('PUT', {'name': 'Changed', 'definition': self.definition(), 'revision': 1}), ('DELETE', None)]:
            self.assertEqual(self.client.request(method, '/api/saved-views/' + saved['id'], json=payload).status_code, 401)
        hidden = self.client.put('/api/saved-views/' + saved['id'], headers=self.headers,
                                 json={'name': saved['name'], 'definition': saved['definition'], 'revision': saved['revision'], 'is_public': False}).json()
        self.assertEqual(self.client.get('/api/saved-views').json()['views'], [])
        self.client.put('/api/saved-views/' + saved['id'], headers=self.headers,
                        json={'name': saved['name'], 'definition': saved['definition'], 'revision': hidden['revision'], 'is_public': True})
        self.assertEqual(self.client.get('/api/saved-views').json()['views'][0]['id'], saved['id'])
        self.assertEqual({row['id'] for row in self.client.get('/api/saved-views', headers=self.headers).json()['views']}, {saved['id'], private['id']})

    def test_published_listing_requires_source_publication_and_updates_without_recreating_views(self):
        binder = self.db.query(Binder).filter_by(binder_type='graded').first()
        definition = self.definition(scope='list', list_id=binder.id)
        saved = self.client.post('/api/saved-views', headers=self.headers, json={'name': 'My slabs view', 'definition': definition, 'is_public': True}).json()
        self.assertEqual(self.client.get('/api/saved-views').json()['views'][0]['id'], saved['id'])
        binder.is_public = False
        self.db.commit()
        self.assertEqual(self.client.get('/api/saved-views').json()['views'], [])
        binder.is_public = True
        self.db.commit()
        self.assertEqual(self.client.get('/api/saved-views').json()['views'][0]['id'], saved['id'])

    def test_visibility_revokes_existing_live_links_and_can_be_restored(self):
        saved = self.client.post('/api/saved-views', headers=self.headers, json={'name': 'Visible', 'definition': self.definition()}).json()
        token = self.client.post('/api/saved-views/shares', headers=self.headers, json={**{'name': saved['name'], 'definition': saved['definition']}, 'view_id': saved['id']}).json()['token']
        link = '/api/saved-views/shares/' + token
        self.assertEqual(self.client.get(link).status_code, 200)
        body = {'name': saved['name'], 'definition': saved['definition'], 'revision': saved['revision'], 'is_public': False}
        self.assertEqual(self.client.put('/api/saved-views/' + saved['id'], json=body).status_code, 401)
        hidden = self.client.put('/api/saved-views/' + saved['id'], headers=self.headers, json=body).json()
        self.assertFalse(hidden['is_public'])
        self.assertEqual(self.client.get(link).status_code, 404)
        self.assertEqual(self.client.get(link, headers=self.headers).status_code, 200)
        self.assertEqual(self.client.post('/api/saved-views/shares', headers=self.headers, json={'name': hidden['name'], 'definition': hidden['definition'], 'view_id': hidden['id']}).status_code, 422)
        body.update(is_public=True, revision=hidden['revision'])
        self.assertEqual(self.client.put('/api/saved-views/' + saved['id'], headers=self.headers, json=body).status_code, 200)
        self.assertEqual(self.client.get(link).status_code, 200)

    def test_adopting_a_public_view_controls_the_same_link_and_removes_expiry(self):
        token = self.client.post('/api/saved-views/shares', json={'name': 'Public view', 'definition': self.definition()}).json()['token']
        link = '/api/saved-views/shares/' + token
        self.assertEqual(self.client.get(link).json()['creator_type'], 'public')
        self.assertEqual(self.client.post(link + '/adopt').status_code, 401)
        response = self.client.post(link + '/adopt', headers=self.headers)
        self.assertEqual(response.status_code, 200, response.text)
        saved = response.json()
        shared = self.client.get(link).json()
        self.assertEqual(shared['creator_type'], 'admin')
        self.assertIsNone(shared['expires_at'])
        self.assertNotIn('created_at', shared)
        self.assertEqual(self.db.query(Setting).filter(Setting.key.startswith(views.EXPIRY), Setting.value == token).count(), 0)
        self.assertEqual(self.client.post(link + '/adopt', headers=self.headers).status_code, 409)
        body = {'name': saved['name'], 'definition': saved['definition'], 'revision': saved['revision'], 'is_public': False}
        self.assertEqual(self.client.put('/api/saved-views/' + saved['id'], headers=self.headers, json=body).status_code, 200)
        self.assertEqual(self.client.get(link).status_code, 404)

    def resolve(self, definition, *, authenticated=True, **body):
        response = self.client.post('/api/saved-views/resolve', headers=self.headers if authenticated else {}, json={'definition': definition, **body})
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def summary(self, definition, *, authenticated=True):
        response = self.client.post('/api/saved-views/summary', headers=self.headers if authenticated else {}, json={'definition': definition})
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.headers['Cache-Control'], 'no-store')
        return response.json()

    def test_summary_counts_all_unique_matches_and_unknown_prices_without_inventory_writes(self):
        definition = self.definition()
        rows = self.resolve(definition)['items']
        priced = [row for row in rows if row['price'] is not None]
        before = self.db.query(Setting).count()
        data = self.summary(definition, authenticated=False)
        self.assertEqual(data['card_count'], 2)
        self.assertEqual(data['priced_count'], len(priced))
        self.assertEqual(data['unpriced_count'], 2 - len(priced))
        self.assertEqual(data['total_quote']['amount'], sum(row['price'] for row in priced))
        self.assertEqual(data['total_quote']['eur_quote']['amount'], 4.5)
        self.assertEqual(self.db.query(Setting).count(), before)
        merged = self.summary({'operation': 'any', 'operands': [definition, definition]})
        self.assertEqual(merged, data)
        page = self.resolve(definition, page_size=1)
        self.assertEqual(len(page['items']), 1)
        self.assertEqual(data['card_count'], page['total'])
        empty = self.summary(self.definition(q='Not in the catalogue'))
        self.assertEqual(empty['card_count'], 0)
        self.assertEqual(empty['total_quote']['amount'], 0)
        normal = self.summary(self.definition(variant=self.card.checklist_variants[0].name))
        self.assertEqual(normal['priced_count'], 0)
        self.assertIsNone(normal['total_quote']['amount'])

    def test_summary_converts_original_currency_and_rounds_only_after_aggregating_raw_and_graded(self):
        from services import pricecharting_prices as pc
        from test_pricecharting_prices import URL
        binder = self.db.query(Binder).filter_by(binder_type='graded').first()
        graded = self.definition(scope='list', list_id=binder.id)
        entry = self.resolve(graded)['items'][0]['entry_id']
        response = self.client.patch(f'/api/graded/lists/{binder.id}/cards/{entry}/price', headers=self.headers, json={'amount': '0.005', 'currency': 'USD'})
        self.assertEqual(response.status_code, 200, response.text)
        pc.write(self.db, pc.PRODUCT_PREFIX + pc.digest(URL), {'url': URL, 'prices': {'Ungraded': '0.005'}, 'checked_at': pc.now()})
        self.db.commit()
        raw = self.definition(variant=self.reverse.name, price_currency='EUR')
        merged = self.summary({'operation': 'any', 'operands': [raw, graded]})
        self.assertEqual(merged['card_count'], 2)  # One of each match; not both owned slabs.
        self.assertEqual(merged['total_quote']['amount'], .01)
        self.assertEqual(merged['total_quote']['eur_quote']['amount'], .01)

        self.db.get(Setting, 'currency').value = 'JPY'; self.db.commit()
        def rates(source, target, **kwargs):
            buy, sell = (1, 1) if source == target else {'JPY': (149, 151), 'EUR': (.8, 1.0)}[target]
            return {'bank_buy_rate': buy, 'bank_sell_rate': sell, 'provider': 'SLSP', 'provider_date': None, 'stale': False, 'rate_label': 'Test'}
        pc.write(self.db, pc.PRODUCT_PREFIX + pc.digest(URL), {'url': URL, 'prices': {'Ungraded': '5'}, 'checked_at': pc.now()}); self.db.commit()
        with patch('services.catalogue_prices.conversion_rates', side_effect=rates):
            converted = self.summary(self.definition(variant=self.reverse.name, price_currency='JPY'))
        self.assertEqual(converted['total_quote']['amount'], 750)
        self.assertEqual(converted['total_quote']['bank_buy'], 745)
        self.assertEqual(converted['total_quote']['bank_sell'], 755)
        self.assertEqual(converted['total_quote']['eur_quote']['amount'], 4.5)

    def test_summary_respects_source_publication_and_live_pokedex_ownership(self):
        binder = self.db.query(Binder).filter_by(binder_type='graded').first()
        definition = self.definition(scope='list', list_id=binder.id)
        self.assertEqual(self.summary(definition, authenticated=False)['card_count'], 1)
        binder.is_public = False; self.db.commit()
        response = self.client.post('/api/saved-views/summary', json={'definition': definition})
        self.assertEqual(response.status_code, 404)
        self.assertEqual(self.summary(definition)['card_count'], 1)
        from services.pokedex_preferences import update_preference
        self.card.dex_ids = [38]; self.db.commit()
        update_preference(self.db, self.owner.id, '38', 'en', 'grouped', {'preferred_card_id': self.card.id})
        pokedex = self.definition(scope='pokedex', status='missing')
        self.assertEqual(self.summary(pokedex)['card_count'], 1)
        update_preference(self.db, self.owner.id, '38', 'en', 'grouped', {'owned': True})
        self.assertEqual(self.summary(pokedex)['card_count'], 0)

    def test_live_save_share_import_and_cart_snapshot_are_independent(self):
        response = self.client.post('/api/saved-views', headers=self.headers, json={'name': 'My filters', 'definition': self.definition()})
        self.assertEqual(response.status_code, 200, response.text)
        saved = response.json()
        self.assertEqual(len(self.client.get('/api/saved-views', headers=self.headers).json()['views']), 1)
        self.assertEqual(self.client.get('/api/saved-views').status_code, 200)
        snapshot = self.client.post('/api/saved-views/cart-snapshot', headers=self.headers, json={'definition': saved['definition']})
        self.assertEqual(snapshot.status_code, 200, snapshot.text)
        token = snapshot.json()['token']
        original = cart.shared_cart(self.db, token)
        link = self.client.post('/api/saved-views/shares', headers=self.headers, json={key: saved[key] for key in ('name', 'definition')} | {'view_id': saved['id']})
        self.assertEqual(link.status_code, 200, link.text)
        shared_url = '/api/saved-views/shares/' + link.json()['token']
        shared = self.client.get(shared_url)
        self.assertEqual(shared.status_code, 200, shared.text)
        self.assertTrue(shared.json()['definition']['source']['public_only'])
        imported = self.client.post('/api/saved-views', headers=self.headers, json={'name': 'Imported copy', 'definition': shared.json()['definition']}).json()
        changed = self.client.put('/api/saved-views/' + saved['id'], headers=self.headers, json={'name': saved['name'], 'revision': saved['revision'], 'definition': self.definition(q='No matching card')})
        self.assertEqual(changed.status_code, 200, changed.text)
        self.assertEqual(self.resolve(self.client.get(shared_url).json()['definition'])['total'], 0)
        self.assertEqual(self.resolve(imported['definition'])['total'], 2)
        self.assertEqual(len(cart.shared_cart(self.db, token)['items']), len(original['items']))
        self.assertEqual(cart.admin_cart(self.db, self.owner.id)['items'], [])
        stale = self.client.put('/api/saved-views/' + saved['id'], headers=self.headers, json={'name': 'stale', 'definition': self.definition(), 'revision': saved['revision']})
        self.assertEqual(stale.status_code, 409)
        self.client.delete('/api/saved-views/' + saved['id'], headers=self.headers, params={'revision': changed.json()['revision']})
        self.assertEqual(self.client.get(shared_url).status_code, 404)

    def test_view_cart_items_are_complete_read_only_snapshots_with_exact_grades(self):
        before = self.db.query(Setting).count()
        response = self.client.post('/api/saved-views/cart-items', json={'definition': self.definition()})
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.headers['Cache-Control'], 'no-store')
        items = response.json()['items']
        self.assertEqual(len(items), 2)
        self.assertTrue(all(item['quantity'] == 1 and item['kind'] == 'raw' and item['available_quantity'] == 0 and item['buy_price'] is None for item in items))
        self.assertEqual({item['variant_key'] for item in items}, {variant.normalized_name for variant in self.card.checklist_variants})
        self.assertEqual(self.db.query(Setting).count(), before)
        self.assertEqual(cart.admin_cart(self.db, self.owner.id)['items'], [])
        binder = self.db.query(Binder).filter_by(binder_type='graded').first()
        definition = self.definition(scope='list', list_id=binder.id)
        graded = self.client.post('/api/saved-views/cart-items', headers=self.headers, json={'definition': definition})
        self.assertEqual(graded.status_code, 200, graded.text)
        self.assertEqual(len(graded.json()['items']), 1)
        self.assertEqual(graded.json()['items'][0]['kind'], 'graded')
        self.assertEqual(graded.json()['items'][0]['company'], 'PSA')
        self.assertEqual(graded.json()['items'][0]['quantity'], 1)
        binder.is_public = False; self.db.commit()
        self.assertEqual(self.client.post('/api/saved-views/cart-items', json={'definition': definition}).status_code, 404)
        self.assertEqual(self.client.post('/api/saved-views/cart-items', json={'definition': self.definition(q='Not in the catalogue')}).status_code, 422)

    def test_nested_merges_deduplicate_exact_variants_and_keep_intersection_semantics(self):
        normal = self.definition(variant=self.card.checklist_variants[0].name)
        reverse = self.definition(variant=self.reverse.name)
        merged = {'operation': 'any', 'operands': [normal, reverse], 'sort': 'number_asc'}
        self.assertEqual(self.resolve(merged)['total'], 2)
        self.assertEqual(self.resolve({'operation': 'all', 'operands': [normal, reverse]})['total'], 0)
        nested = {'operation': 'all', 'operands': [merged, normal]}
        self.assertEqual(self.resolve(nested)['total'], 1)
        self.assertEqual(self.resolve({'operation': 'any', 'operands': [normal, normal]})['total'], 1)

    def test_pokedex_views_follow_preference_and_manual_ownership_but_cart_snapshots_stay_fixed(self):
        from services.pokedex_preferences import update_preference
        self.card.dex_ids = [38]
        self.db.commit()
        update_preference(self.db, self.owner.id, '38', 'en', 'grouped', {'preferred_card_id': self.card.id})
        definition = self.definition(scope='pokedex', status='missing', generation=1)
        with patch('services.pokedex.owned_card_quantities', side_effect=AssertionError('Do not scan all inventory for a preferred-card view')):
            result = self.resolve(definition)
        self.assertEqual(result['total'], 1)
        self.assertEqual(result['items'][0]['owned_quantity'], 0)
        self.assertEqual(self.resolve(self.definition(scope='pokedex', status='owned'))['total'], 0)
        self.assertEqual(self.resolve(self.definition(scope='pokedex', generation=2))['total'], 0)
        self.assertEqual(self.resolve(self.definition(scope='pokedex', q='Bulbasaur'))['total'], 0)
        saved = self.client.post('/api/saved-views', headers=self.headers, json={'name': 'Missing preferred', 'definition': definition}).json()
        snapshot = self.client.post('/api/saved-views/cart-snapshot', headers=self.headers, json={'definition': saved['definition']})
        self.assertEqual(snapshot.status_code, 200, snapshot.text)
        token = snapshot.json()['token']
        self.assertEqual(cart.shared_cart(self.db, token)['items'][0]['card_id'], self.card.id)
        update_preference(self.db, self.owner.id, '38', 'en', 'grouped', {'owned': True})
        self.assertEqual(self.resolve(saved['definition'])['total'], 0)
        self.assertEqual(self.resolve(self.definition(scope='pokedex', status='owned'))['total'], 1)
        alternative = Card(id='alternate_en', name='Ninetales', number='199', lang='en', set_id=self.card.set_id, dex_ids=[38], official_variants_locked=True, is_custom=False)
        self.db.add(alternative)
        self.db.add(CardVariant(card=alternative, name='Normal', normalized_name='normal', is_custom=False))
        self.db.commit()
        update_preference(self.db, self.owner.id, '38', 'en', 'grouped', {'preferred_card_id': alternative.id})
        current = self.resolve(saved['definition'])
        self.assertEqual(current['total'], 1)
        self.assertEqual(current['items'][0]['card_id'], alternative.id)
        self.assertEqual(cart.shared_cart(self.db, token)['items'][0]['card_id'], self.card.id)
        update_preference(self.db, self.owner.id, '38', 'en', 'grouped', {'preferred_card_id': None})
        self.assertEqual(self.resolve(saved['definition'])['total'], 0)

    def test_public_pokedex_views_require_publication_and_only_the_selected_language(self):
        from services.pokedex_preferences import update_preference, preference_key
        from services.pokedex_visibility import KEY
        from models import UserSetting
        self.card.dex_ids = [38]; self.db.commit()
        update_preference(self.db, self.owner.id, '38', 'en', 'grouped', {'preferred_card_id': self.card.id, 'owned': False})
        definition = self.definition(scope='pokedex', status='missing_preferred')
        response = self.client.post('/api/saved-views/resolve', json={'definition': definition})
        self.assertEqual(response.status_code, 404)
        response = self.client.post('/api/saved-views/shares', headers=self.headers, json={'name': 'Private Pokedex', 'definition': definition})
        self.assertEqual(response.status_code, 422)
        self.db.add(Setting(key=KEY, value='true'))
        # A stale preference pointing to a different-language card is omitted.
        self.db.add(UserSetting(user_id=self.owner.id, key=preference_key('ja', 'grouped', '38'), value=json.dumps({'preferred_card_id': self.card.id, 'owned': True})))
        self.db.commit()
        self.assertEqual(self.resolve(definition, authenticated=False)['total'], 1)
        self.assertEqual(self.resolve(self.definition(scope='pokedex', language='ja'))['total'], 0)
        link = self.client.post('/api/saved-views/shares', json={'name': 'Public Pokedex', 'definition': definition})
        self.assertEqual(link.status_code, 200, link.text)
        path = '/api/saved-views/shares/' + link.json()['token']
        self.assertEqual(self.client.get(path).status_code, 200)
        self.db.get(Setting, KEY).value = 'false'; self.db.commit()
        self.assertEqual(self.client.get(path).status_code, 404)
        self.assertEqual(self.client.post('/api/saved-views/cart-snapshot', json={'definition': definition}).status_code, 404)
        for filters in [dict(language='all'), dict(status='for_trade'), dict(set_id='set_en')]:
            response = self.client.post('/api/saved-views/resolve', headers=self.headers, json={'definition': self.definition(scope='pokedex', **filters)})
            self.assertEqual(response.status_code, 422, response.text)

    def test_pokedex_view_modes_and_forms_remain_separate_and_stale_species_are_omitted(self):
        from models import UserSetting
        from services.pokedex_preferences import update_preference, preference_key
        self.card.dex_ids = [38]
        alolan = Card(id='alolan_en', name='Alolan Ninetales', number='20', lang='en', set_id=self.card.set_id,
                      dex_ids=[38], pokedex_entry_ids=['38:alola'], official_variants_locked=True, is_custom=False)
        self.db.add(alolan)
        self.db.add(CardVariant(card=alolan, name='Normal', normalized_name='normal', is_custom=False))
        self.db.commit()
        update_preference(self.db, self.owner.id, '38:alola', 'en', 'forms', {'preferred_card_id': alolan.id, 'owned': True})
        update_preference(self.db, self.owner.id, '38', 'en', 'forms', {'preferred_card_id': self.card.id, 'owned': False})
        self.db.add(UserSetting(user_id=self.owner.id, key=preference_key('en', 'forms', '37'), value=json.dumps({'preferred_card_id': self.card.id, 'owned': True})))
        self.db.commit()
        self.assertEqual(self.resolve(self.definition(scope='pokedex', mode='grouped'))['total'], 0)
        self.assertEqual(self.resolve(self.definition(scope='pokedex', mode='forms'))['total'], 2)
        selected = self.resolve(self.definition(scope='pokedex', mode='forms', form_family='alola', status='owned'))
        self.assertEqual(selected['total'], 1)
        self.assertEqual(selected['items'][0]['card_id'], alolan.id)
        self.assertEqual(self.resolve(self.definition(scope='pokedex', mode='forms', form_family='alola', status='missing'))['total'], 0)

    def test_creator_metadata_is_server_assigned_and_creation_dates_are_admin_only(self):
        body = {'name': 'Admin view', 'definition': self.definition()}
        saved = self.client.post('/api/saved-views', headers=self.headers, json=body).json()
        self.assertEqual(saved['creator_type'], 'admin')
        self.assertIsNotNone(dt.datetime.fromisoformat(saved['created_at']).tzinfo)
        listed = self.client.get('/api/saved-views', headers=self.headers).json()['views'][0]
        self.assertEqual(listed['created_at'], saved['created_at'])
        link = self.client.post('/api/saved-views/shares', headers=self.headers, json={**body, 'view_id': saved['id']}).json()
        path = '/api/saved-views/shares/' + link['token']
        for headers in [{}, {'Authorization': 'Bearer invalid-token'}]:
            response = self.client.get(path, headers=headers)
            self.assertEqual(response.status_code, 200, response.text)
            self.assertEqual(response.json()['creator_type'], 'admin')
            self.assertNotIn('created_at', response.json())
            self.assertNotIn('updated_at', response.json())
            self.assertEqual(response.headers['Cache-Control'], 'no-store')
        changed = self.client.put('/api/saved-views/' + saved['id'], headers=self.headers,
                                  json={**body, 'name': 'Renamed', 'revision': saved['revision']})
        self.assertEqual(changed.status_code, 200, changed.text)
        self.assertEqual(changed.json()['created_at'], saved['created_at'])
        self.assertEqual(self.client.get(path, headers=self.headers).json()['created_at'], saved['created_at'])

        guest = self.client.post('/api/saved-views/shares', json={'name': 'Guest view', 'definition': self.definition()})
        self.assertEqual(guest.status_code, 200, guest.text)
        path = '/api/saved-views/shares/' + guest.json()['token']
        public = self.client.get(path).json()
        self.assertEqual(public['creator_type'], 'public')
        self.assertNotIn('created_at', public)
        private = self.client.get(path, headers=self.headers).json()
        self.assertEqual(private['creator_type'], 'public')
        self.assertIsNotNone(private['created_at'])
        for metadata in [{'creator_type': 'admin'}, {'created_at': '2000-01-01T00:00:00Z'}]:
            response = self.client.post('/api/saved-views/shares', json={**body, **metadata})
            self.assertEqual(response.status_code, 422, response.text)
        self.assertEqual(self.client.post('/api/saved-views', json=body).status_code, 401)

    def test_legacy_views_keep_their_data_without_inventing_creation_dates(self):
        view_id = 'L' * 16
        old = {'id': view_id, 'name': 'Old view', 'revision': 1, 'definition': self.definition(), 'updated_at': '2026-01-01T12:00:00+00:00'}
        raw = json.dumps(old)
        key = views._key(self.owner.id, view_id)
        self.db.add(Setting(key=key, value=raw))
        expires = (dt.datetime.now(dt.timezone.utc) + dt.timedelta(days=1)).isoformat()
        for token, expiry in [('P' * 32, expires), ('A' * 32, None)]:
            self.db.add(Setting(key=views.SHARES + token, value=json.dumps({'name': 'Legacy share', 'definition': self.definition(), 'owner_id': self.owner.id, 'expires_at': expiry})))
        self.db.commit()
        listed = self.client.get('/api/saved-views', headers=self.headers).json()['views'][0]
        self.assertEqual(listed['creator_type'], 'admin')
        self.assertIsNone(listed['created_at'])
        self.db.refresh(self.db.get(Setting, key))
        self.assertEqual(self.db.get(Setting, key).value, raw)
        for token, creator in [('P' * 32, 'public'), ('A' * 32, 'admin')]:
            path = '/api/saved-views/shares/' + token
            self.assertEqual(self.client.get(path).json()['creator_type'], creator)
            self.assertNotIn('created_at', self.client.get(path).json())
            self.assertIsNone(self.client.get(path, headers=self.headers).json()['created_at'])
        changed = self.client.put('/api/saved-views/' + view_id, headers=self.headers,
                                  json={key: listed[key] for key in ('name', 'definition', 'revision')})
        self.assertEqual(changed.status_code, 200, changed.text)
        self.assertIsNone(changed.json()['created_at'])

    def test_collection_filters_are_live_partial_owned_hidden_and_price_bounds_are_exact(self):
        binder = ensure_official_collection(self.db, self.owner.id, 'set_en')
        self.db.commit()
        entries = self.db.query(ChecklistEntry).filter_by(binder_id=binder.id).order_by(ChecklistEntry.id).all()
        entries[0].required_quantity = entries[0].owned_quantity = 3
        set_hidden(self.db, entries[1], True)
        self.db.commit()
        definition = self.definition(scope='collection', set_id='set_en', status='collection')
        self.assertEqual(self.resolve(definition)['total'], 1)
        self.assertEqual(self.resolve(self.definition(scope='collection', set_id='set_en', status='all'))['total'], 2)
        self.assertEqual(self.resolve(self.definition(scope='collection', set_id='set_en', status='hidden'))['total'], 1)
        trade = self.definition(scope='collection', set_id='set_en', status='for_trade')
        self.assertEqual(self.resolve(trade)['total'], 1)
        entries[0].owned_quantity = 1; self.db.commit()
        self.assertEqual(self.resolve(trade)['total'], 0)
        priced = self.definition(min_price='5', max_price='5', price_currency='USD')
        self.assertEqual(self.resolve(priced)['total'], 1)
        self.assertEqual(self.resolve(self.definition(max_price='4.99', price_currency='USD'))['total'], 0)

    def test_public_access_never_exposes_private_sources_or_purchase_costs_and_marks_are_transient(self):
        binder = self.db.query(Binder).filter_by(binder_type='graded').first()
        definition = self.definition(scope='list', list_id=binder.id, language='all')
        rows = self.resolve(definition)
        self.assertEqual(rows['total'], 1)
        key = rows['items'][0]['key']
        self.assertEqual(self.resolve(definition, availability='available', available_keys=[key])['total'], 1)
        self.assertEqual(self.resolve(definition, availability='available')['total'], 0)
        before = self.db.query(Setting).count()
        public = self.resolve(definition, authenticated=False)
        self.assertNotIn('purchase_cost', public['items'][0])
        self.assertNotIn('notes', public['items'][0])
        self.assertEqual(self.db.query(Setting).count(), before)
        binder.is_public = False; self.db.commit()
        response = self.client.post('/api/saved-views/resolve', json={'definition': definition})
        self.assertEqual(response.status_code, 404)
        self.assertEqual(self.resolve(definition)['total'], 1)

    def test_invalid_filters_and_oversized_snapshots_fail_without_partial_cart_changes(self):
        for definition in [self.definition(language='not-a-language'), self.definition(min_price=10, max_price=1), self.definition(min_price='NaN'), {'operation': 'any', 'operands': []}]:
            self.assertEqual(self.client.post('/api/saved-views/resolve', json={'definition': definition}).status_code, 422)
        for index in range(201):
            card = Card(id=f'bulk{index}_en', tcg_card_id=f'bulk{index}', name=f'Bulk {index}', lang='en', set_id=self.card.set_id, number=str(index), official_variants_locked=True)
            self.db.add(card)
            self.db.add(CardVariant(card=card, name='Normal', normalized_name='normal', is_custom=False))
        self.db.commit()
        with patch('services.saved_views.cart.share', side_effect=AssertionError('No partial snapshot')):
            response = self.client.post('/api/saved-views/cart-snapshot', headers=self.headers, json={'definition': self.definition(q='Bulk')})
        self.assertEqual(response.status_code, 422, response.text)
        self.assertIn('200', response.json()['detail'])
        direct = self.client.post('/api/saved-views/cart-items', headers=self.headers, json={'definition': self.definition(q='Bulk')})
        self.assertEqual(direct.status_code, 422, direct.text)
        self.assertEqual(cart.admin_cart(self.db, self.owner.id)['items'], [])

    def test_collection_number_ranges_are_inclusive_and_survive_save_and_share(self):
        self.card.number = '008/100'; self.db.commit()
        definition = self.definition(scope='collection', set_id='set_en', min_number='8', max_number='008')
        self.assertEqual(self.resolve(definition)['total'], 2)
        self.assertEqual(self.resolve(self.definition(scope='collection', set_id='set_en', min_number='9'))['total'], 0)
        self.card.number = 'TG02/TG30'; self.db.commit()
        self.assertEqual(self.resolve(self.definition(scope='collection', set_id='set_en', min_number='TG01', max_number='TG10'))['total'], 2)
        self.assertEqual(self.resolve(definition)['total'], 0)
        saved = self.client.post('/api/saved-views', headers=self.headers, json={'name': 'Number range', 'definition': definition})
        self.assertEqual(saved.status_code, 200, saved.text)
        link = self.client.post('/api/saved-views/shares', headers=self.headers, json={'name': 'Number range', 'definition': definition, 'view_id': saved.json()['id']})
        shared = self.client.get('/api/saved-views/shares/' + link.json()['token']).json()
        self.assertEqual(shared['definition']['source']['min_number'], '8')
        for source in [dict(scope='list', list_id=1, min_number='1'), dict(min_number='1'), dict(scope='collection', min_number='10', max_number='1')]:
            response = self.client.post('/api/saved-views/resolve', json={'definition': self.definition(**source)})
            self.assertEqual(response.status_code, 422, response.text)

    def test_empty_and_populated_views_load_only_one_page_of_full_cards(self):
        from sqlalchemy import event
        for index in range(1500):
            card = Card(id=f'performance{index}_en', tcg_card_id=f'performance{index}', name=f'Performance {index}', lang='en', set_id=self.card.set_id, number=str(index), official_variants_locked=True)
            self.db.add(card)
            self.db.add(CardVariant(card=card, name='Normal', normalized_name='normal', is_custom=False))
        self.db.commit()
        loaded = []
        def record_load(session, instance):
            if isinstance(instance, Card): loaded.append(instance.id)
        event.listen(self.sessions, 'loaded_as_persistent', record_load)
        try:
            for query, count in [('No matching data', 0), ('Performance', 1500)]:
                loaded.clear()
                started = perf_counter()
                result = self.resolve({**self.definition(q=query), 'sort': 'release_desc'})
                self.assertLess(perf_counter() - started, 1, '1500-card live view exceeded the one-second response budget')
                self.assertEqual(result['total'], count)
                self.assertLessEqual(len(loaded), 36)
            loaded.clear()
            summary = self.summary({**self.definition(q='Performance'), 'sort': 'release_desc'})
            self.assertEqual(summary['card_count'], 1500)
            self.assertEqual(loaded, [], 'A view estimate must use projections, not load every full Card')
        finally:
            event.remove(self.sessions, 'loaded_as_persistent', record_load)
