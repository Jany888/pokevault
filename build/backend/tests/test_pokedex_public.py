import unittest

from api.pokedex import router
from sqlalchemy import inspect
from models import Card, CardVariant
from services.pokedex_preferences import update_preference
from services import pokedex_visibility
import test_pricecharting_prices as fixtures


class PublicPokedexTests(unittest.TestCase):
    cache = fixtures.PriceChartingTests.cache

    def setUp(self):
        fixtures.PriceChartingTests.setUp(self)
        self.client.app.include_router(router, prefix='/api/pokedex')
        self.card.dex_ids, self.card.supertype = [38], 'Pokemon'
        self.db.commit()
        update_preference(self.db, self.owner.id, '38', 'en', 'grouped', {'preferred_card_id': self.card.id, 'owned': True})
        self.db.add(CardVariant(card_id=self.card.id, name='Private custom foil', normalized_name='private custom foil', is_custom=True))
        self.db.add(Card(id='private_custom_en', name='Ninetales custom', is_custom=True, custom_owner_id=self.owner.id, lang='en', dex_ids=[38], supertype='Pokemon'))
        self.db.commit()

    def tearDown(self):
        fixtures.PriceChartingTests.tearDown(self)

    def test_default_is_private_and_only_admin_can_publish(self):
        self.assertEqual(self.client.get('/api/pokedex/visibility').json(), {'is_public': False})
        for path in ['/api/pokedex?lang=en', '/api/pokedex/38?lang=en', '/api/pokedex/38/cards?lang=en']:
            self.assertEqual(self.client.get(path).status_code, 404, path)
        self.assertEqual(self.client.put('/api/pokedex/visibility', json={'is_public': True}).status_code, 401)
        self.assertEqual(self.client.put('/api/pokedex/visibility', headers=self.headers, json={'is_public': 'true'}).status_code, 422)
        self.assertEqual(self.client.get('/api/pokedex/38?lang=en', headers=self.headers).status_code, 200)

    def test_published_overview_species_and_cards_are_readonly_and_language_scoped(self):
        self.assertEqual(self.client.put('/api/pokedex/visibility', headers=self.headers, json={'is_public': True}).status_code, 200)
        overview = self.client.get('/api/pokedex', params={'lang': 'en', 'generation': 1})
        self.assertEqual(overview.status_code, 200, overview.text)
        entry = next(item for item in overview.json()['entries'] if item['dex_id'] == 38)
        self.assertTrue(entry['owned'])
        self.assertEqual(entry['preferred_card']['id'], self.card.id)
        self.assertEqual(overview.headers['cache-control'], 'no-store')
        detail = self.client.get('/api/pokedex/38', params={'lang': 'en'})
        self.assertEqual(detail.status_code, 200, detail.text)
        cards = self.client.get('/api/pokedex/38/cards', params={'lang': 'en', 'page_size': 1})
        self.assertEqual(cards.status_code, 200, cards.text)
        self.assertEqual(cards.json()['total_count'], 1)
        self.assertEqual(cards.json()['data'][0]['id'], self.card.id)
        self.assertNotIn('Private custom foil', cards.text)
        self.assertNotIn('private_custom_en', cards.text)
        self.assertEqual(self.client.get('/api/pokedex/38/cards?lang=ja').json()['data'], [])
        self.assertEqual(self.client.get('/api/pokedex/38/cards?lang=de').status_code, 404)
        self.assertEqual(self.client.get('/api/pokedex?lang=all').status_code, 404)
        self.assertEqual(self.client.put('/api/pokedex/38?lang=en', json={'owned': False}).status_code, 401)
        self.assertTrue(self.client.get('/api/pokedex/38?lang=en').json()['owned'])

    def test_hiding_revokes_every_public_data_endpoint_without_erasing_preferences(self):
        self.client.put('/api/pokedex/visibility', headers=self.headers, json={'is_public': True})
        self.client.put('/api/pokedex/visibility', headers=self.headers, json={'is_public': False})
        for path in ['/api/pokedex?lang=en', '/api/pokedex/38?lang=en', '/api/pokedex/38/cards?lang=en']:
            self.assertEqual(self.client.get(path).status_code, 404, path)
        self.assertTrue(self.client.get('/api/pokedex/38?lang=en', headers=self.headers).json()['owned'])

    def test_publication_survives_reopening_without_a_schema_change(self):
        schema = lambda: {table: [column['name'] for column in inspect(self.engine).get_columns(table)] for table in inspect(self.engine).get_table_names()}
        before = schema()
        self.client.put('/api/pokedex/visibility', headers=self.headers, json={'is_public': True})
        with self.sessions() as reopened:
            self.assertTrue(pokedex_visibility.is_public(reopened))
            self.assertEqual(reopened.get(Card, self.card.id).number, self.card.number)
        self.assertEqual(schema(), before)
