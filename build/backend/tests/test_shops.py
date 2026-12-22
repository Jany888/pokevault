"""Fast (<1000ms) unit & database tests for external Cardmarket shops, fetching, matching, availability, and Saved Views."""

import datetime as dt
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

import httpx
from sqlalchemy import inspect, text
from sqlalchemy.orm import sessionmaker

from models import Base, Binder, Card, CardVariant, ChecklistEntry, Set, Setting, Shop, ShopOffer, User, WishlistItem
from services import cardmarket_http, fetch_schedules, saved_views
from services.card_availability import annotate_availability
from services.shop_queries import (
    is_offer_new,
    query_all_shop_offers,
    query_shop_offers,
    shop_new_cutoff,
    shop_offer_facets,
    user_card_ownership_map,
)
from services.shop_sync import (
    DEFAULT_SHOPS,
    CardMatcher,
    ensure_default_shops,
    normalize_shop_icon,
    parse_cardmarket_offers_html,
    refresh_slice,
    rematch_shop_offers,
    sync_shop,
)
from services.sqlite_database import SCHEMA_VERSION, V2_ADDED_TABLES, create_sqlite_engine, initialize_schema


SAMPLE_ROOT_HTML = """
<html><body>
  <div class="category-links">
    <a href="/en/Pokemon/Users/SpaceCardsKE/Offers/Singles">Singles</a>
    <a href="/en/Pokemon/Users/SpaceCardsKE/Offers/Boosters">Boosters</a>
  </div>
</body></html>
"""

SAMPLE_SINGLES_PAGE_1 = """
<html><body>
  <div class="table-body">
    <div id="articleRow1001" class="row article-row" data-product-id="555001">
      <div class="col-seller">
        <a href="/en/Pokemon/Products/Singles/Obsidian-Flames/Pikachu-OBF-025">Pikachu (OBF 025)</a>
      </div>
      <div class="col-icon">
        <span class="expansion-symbol" data-original-title="Obsidian Flames"></span>
        <span class="icon" data-original-title="English"></span>
        <span class="icon" data-original-title="Reverse Holo"></span>
      </div>
      <div class="article-condition"><span class="badge" data-original-title="Near Mint">NM</span></div>
      <div class="col-offer"><span class="price-container">12,50 €</span></div>
      <div class="col-amount"><span class="item-count">3</span></div>
      <div class="product-comments"><span>Pack fresh</span></div>
    </div>
    <div id="articleRow1002" class="row article-row">
      <div class="col-seller">
        <a href="/en/Pokemon/Products/Singles/Base-Set/Charizard-4">Charizard (BS 4)</a>
      </div>
      <div class="col-icon">
        <span class="expansion-symbol" data-original-title="Base Set"></span>
        <span class="icon" data-original-title="English"></span>
        <span class="icon" data-original-title="First Edition"></span>
      </div>
      <div class="article-condition"><span class="badge">EX</span></div>
      <div class="col-offer"><span class="price-container">1.250,00 €</span></div>
      <div class="col-amount"><span class="item-count">1</span></div>
    </div>
  </div>
  <nav class="pagination">
    <span>Page 1 of 59</span>
    <a aria-label="Next" href="/en/Pokemon/Users/SpaceCardsKE/Offers/Singles?site=2">Next</a>
  </nav>
</body></html>
"""

SAMPLE_SINGLES_PAGE_2 = """
<html><body>
  <div class="table-body">
    <div id="articleRow1003" class="row article-row">
      <div class="col-seller">
        <a href="/en/Pokemon/Products/Singles/Unknown-Expansion/Bulbasaur-001">Bulbasaur (UNK 001)</a>
      </div>
      <div class="col-icon">
        <span class="icon" data-original-title="German"></span>
      </div>
      <div class="article-condition"><span class="badge">NM</span></div>
      <div class="col-offer"><span class="price-container">2,00 €</span></div>
      <div class="col-amount"><span class="item-count">4</span></div>
    </div>
  </div>
</body></html>
"""

SAMPLE_BOOSTERS_HTML = """
<html><body>
  <div class="table-body">
    <div id="articleRow2001" class="row article-row">
      <div class="col-seller">
        <a href="/en/Pokemon/Products/Boosters/Obsidian-Flames-Booster">Obsidian Flames Booster</a>
      </div>
      <div class="col-icon"><span class="icon" data-original-title="English"></span></div>
      <div class="col-offer"><span class="price-container">4,90 €</span></div>
      <div class="col-amount"><span class="item-count">10</span></div>
    </div>
  </div>
</body></html>
"""

SAMPLE_NEW_OFFER_HTML = """
<html><body>
  <div class="table-body">
    <div id="articleRow1099" class="row article-row" data-product-id="555001">
      <div class="col-seller">
        <a href="/en/Pokemon/Products/Singles/Obsidian-Flames/Pikachu-OBF-025">Pikachu (OBF 025)</a>
      </div>
      <div class="col-icon"><span class="icon" data-original-title="English"></span></div>
      <div class="article-condition"><span class="badge">MT</span></div>
      <div class="col-offer"><span class="price-container">14,00 €</span></div>
      <div class="col-amount"><span class="item-count">2</span></div>
    </div>
  </div>
</body></html>
"""


class _MockHttpClient:
    def __init__(self, responses: dict[str, tuple[int, str]]):
        self.responses = responses
        self.requested: list[str] = []

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False

    def get(self, url: str):
        self.requested.append(url)
        status, body = self.responses.get(url, (404, ''))
        return httpx.Response(status, text=body, request=httpx.Request('GET', url))


class ShopsParserTransportAndMigrationTests(unittest.TestCase):
    def test_v1_to_v2_sqlite_migration_preserves_existing_data(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / 'legacy_v1.sqlite3'
            engine = create_sqlite_engine(f'sqlite:///{path.as_posix()}')
            try:
                v1_tables = [table for name, table in Base.metadata.tables.items() if name not in V2_ADDED_TABLES]
                with engine.begin() as conn:
                    Base.metadata.create_all(conn, tables=v1_tables)
                    conn.exec_driver_sql('PRAGMA user_version=1')
                with sessionmaker(bind=engine)() as v1_db:
                    v1_db.add(User(username='trainer', hashed_password='hash', role='admin', is_active=True))
                    v1_db.commit()
                self.assertNotIn('shops', inspect(engine).get_table_names())

                initialize_schema(engine, Base.metadata)

                tables = set(inspect(engine).get_table_names())
                self.assertTrue(V2_ADDED_TABLES.issubset(tables))
                with engine.connect() as conn:
                    self.assertEqual(conn.exec_driver_sql('PRAGMA user_version').scalar_one(), SCHEMA_VERSION)
                    self.assertEqual(conn.execute(text('SELECT username FROM users')).scalar_one(), 'trainer')
                    self.assertIn('is_favorite', {col['name'] for col in inspect(engine).get_columns('shops')})
            finally:
                engine.dispose()

    def test_v2_to_v3_migration_adds_is_favorite_and_preserves_shops(self):
        engine = create_sqlite_engine('sqlite:///:memory:')
        try:
            initialize_schema(engine, Base.metadata)
            with engine.begin() as conn:
                conn.exec_driver_sql(
                    "INSERT INTO shops (name, slug, provider, url, seller_username, is_hidden, is_public, is_favorite, last_sync_status, created_at, updated_at) "
                    "VALUES ('SpaceCardsKE', 'spacecardske', 'cardmarket', 'https://www.cardmarket.com/en/Pokemon/Users/SpaceCardsKE/Offers', 'SpaceCardsKE', 0, 1, 0, 'idle', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)"
                )
                conn.exec_driver_sql("ALTER TABLE shops DROP COLUMN is_favorite")
                conn.exec_driver_sql("PRAGMA user_version=2")
            self.assertNotIn('is_favorite', {col['name'] for col in inspect(engine).get_columns('shops')})

            initialize_schema(engine, Base.metadata)

            with engine.connect() as conn:
                self.assertEqual(conn.exec_driver_sql('PRAGMA user_version').scalar_one(), SCHEMA_VERSION)
                row = conn.execute(text("SELECT name, is_favorite FROM shops WHERE slug='spacecardske'")).one()
                self.assertEqual((row[0], bool(row[1])), ('SpaceCardsKE', False))
        finally:
            engine.dispose()

    def test_corrupt_v1_database_is_not_migrated(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / 'corrupt_v1.sqlite3'
            engine = create_sqlite_engine(f'sqlite:///{path.as_posix()}')
            try:
                with engine.begin() as conn:
                    conn.exec_driver_sql('CREATE TABLE users (id INTEGER PRIMARY KEY)')
                    conn.exec_driver_sql('PRAGMA user_version=1')
                with self.assertRaisesRegex(RuntimeError, 'missing tables or columns'):
                    initialize_schema(engine, Base.metadata)
                self.assertNotIn('shops', inspect(engine).get_table_names())
            finally:
                engine.dispose()

    def test_cardmarket_url_validation_and_icon_validation(self):
        parsed = cardmarket_http.parse_cardmarket_offers_url('https://www.cardmarket.com/en/Pokemon/Users/SpaceCardsKE/Offers/')
        self.assertEqual(parsed['seller_username'], 'SpaceCardsKE')
        self.assertEqual(parsed['canonical_url'], 'https://www.cardmarket.com/en/Pokemon/Users/SpaceCardsKE/Offers')

        parsed_de = cardmarket_http.parse_cardmarket_offers_url('https://cardmarket.com/de/Pokemon/Users/Kartovo-net/Offers/Singles')
        self.assertEqual(parsed_de['seller_username'], 'Kartovo-net')
        self.assertEqual(parsed_de['canonical_url'], 'https://www.cardmarket.com/de/Pokemon/Users/Kartovo-net/Offers')

        for bad in (
            'http://www.cardmarket.com/en/Pokemon/Users/SpaceCardsKE/Offers',
            'https://evil.example/en/Pokemon/Users/SpaceCardsKE/Offers',
            'https://www.cardmarket.com/en/Magic/Users/SpaceCardsKE/Offers',
            'https://user:pass@www.cardmarket.com/en/Pokemon/Users/SpaceCardsKE/Offers',
        ):
            with self.assertRaises(ValueError):
                cardmarket_http.parse_cardmarket_offers_url(bad)

        self.assertEqual(normalize_shop_icon('store'), 'store')
        self.assertEqual(normalize_shop_icon('🏪'), '🏪')
        with self.assertRaises(ValueError):
            normalize_shop_icon('<script>')

    def test_cardmarket_transport_allowlist_and_flaresolverr_fallback(self):
        transport = cardmarket_http.CardmarketTransport()
        try:
            with self.assertRaises(httpx.RequestError):
                transport.handle_request(httpx.Request('GET', 'https://example.com/en/Pokemon/Users/SpaceCardsKE/Offers'))
            with self.assertRaises(httpx.RequestError):
                transport.handle_request(httpx.Request('POST', 'https://www.cardmarket.com/en/Pokemon/Users/SpaceCardsKE/Offers'))

            url = 'https://www.cardmarket.com/en/Pokemon/Users/SpaceCardsKE/Offers'
            redirected_url = 'https://www.cardmarket.com/en/Pokemon/Users/SpaceCardsKE/Offers/Singles'
            challenge_resp = MagicMock(status_code=403, content=b'<title>Just a moment...</title>', headers=httpx.Headers({'cf-mitigated': 'challenge'}))
            challenge_resp.headers.multi_items = lambda: [('cf-mitigated', 'challenge')]

            solver_json = {
                'status': 'ok',
                'solution': {
                    'url': redirected_url,
                    'status': 200,
                    'response': (
                        '<html><head><script src="/cdn-cgi/challenge-platform/scripts/jsd/main.js"></script>'
                        '<script src="https://challenges.cloudflare.com/turnstile/v0/api.js"></script></head>'
                        + SAMPLE_SINGLES_PAGE_1
                    ),
                    'headers': {'content-type': 'text/html'},
                    'cookies': [{'name': 'cf_clearance', 'value': 'tok', 'domain': '.cardmarket.com', 'path': '/'}],
                    'userAgent': 'Mozilla/5.0 TestAgent',
                },
            }
            solver_resp = MagicMock()
            solver_resp.raise_for_status = MagicMock()
            solver_resp.json.return_value = solver_json

            with patch.dict(os.environ, {'CARDMARKET_FLARESOLVERR_URL': 'http://flaresolverr:8191/v1'}), \
                 patch.object(transport.session, 'get', return_value=challenge_resp), \
                 patch('services.cardmarket_http.httpx.post', return_value=solver_resp) as post_mock:
                result = transport.handle_request(httpx.Request('GET', url))
                self.assertEqual(result.status_code, 200)
                self.assertEqual(str(result.url), redirected_url)
                self.assertIn('Pikachu', result.text)
                self.assertEqual(post_mock.call_count, 1)

            # A redirect to another seller must still be rejected
            wrong_seller_resp = MagicMock()
            wrong_seller_resp.raise_for_status = MagicMock()
            wrong_seller_resp.json.return_value = {
                'status': 'ok',
                'solution': {
                    'url': 'https://www.cardmarket.com/en/Pokemon/Users/OtherSeller/Offers/Singles',
                    'status': 200,
                    'response': SAMPLE_SINGLES_PAGE_1,
                },
            }
            with patch.dict(os.environ, {'CARDMARKET_FLARESOLVERR_URL': 'http://flaresolverr:8191/v1'}), \
                 patch.object(transport.session, 'get', return_value=challenge_resp), \
                 patch('services.cardmarket_http.httpx.post', return_value=wrong_seller_resp), \
                 patch('services.cardmarket_http.record_fetch_failure'):
                rejected = transport.handle_request(httpx.Request('GET', url))
                self.assertEqual(rejected.status_code, 403)
                self.assertEqual(rejected.headers.get('x-cardmarket-helper-reason'), 'redirect_mismatch')

            # A genuine HTTP 200 interstitial challenge page is still rejected
            interstitial_resp = MagicMock()
            interstitial_resp.raise_for_status = MagicMock()
            interstitial_resp.json.return_value = {
                'status': 'ok',
                'solution': {
                    'url': redirected_url,
                    'status': 200,
                    'response': '<html><head><title>Just a moment...</title></head><body>Checking...</body></html>',
                },
            }
            with patch.dict(os.environ, {'CARDMARKET_FLARESOLVERR_URL': 'http://flaresolverr:8191/v1'}), \
                 patch.object(transport.session, 'get', return_value=challenge_resp), \
                 patch('services.cardmarket_http.httpx.post', return_value=interstitial_resp), \
                 patch('services.cardmarket_http.record_fetch_failure'):
                unsolved = transport.handle_request(httpx.Request('GET', url))
                self.assertEqual(unsolved.status_code, 403)
                self.assertEqual(unsolved.headers.get('x-cardmarket-helper-reason'), 'unsolved_challenge')

            # Direct HTTP 302 redirect within the same seller's Offers is followed safely
            redir_resp = MagicMock(status_code=302, content=b'', headers=httpx.Headers({'location': '/en/Pokemon/Users/SpaceCardsKE/Offers/Singles'}))
            redir_resp.headers.multi_items = lambda: [('location', '/en/Pokemon/Users/SpaceCardsKE/Offers/Singles')]
            ok_resp = MagicMock(status_code=200, content=SAMPLE_SINGLES_PAGE_1.encode('utf-8'), headers=httpx.Headers({'content-type': 'text/html'}))
            ok_resp.headers.multi_items = lambda: [('content-type', 'text/html')]
            with patch.object(transport.session, 'get', side_effect=[redir_resp, ok_resp]) as get_mock:
                followed = transport.handle_request(httpx.Request('GET', url))
                self.assertEqual(followed.status_code, 200)
                self.assertEqual(str(followed.url), redirected_url)
                self.assertEqual(get_mock.call_count, 2)
        finally:
            transport.close()

    def test_html_parser_extracts_singles_other_flags_and_pagination(self):
        parsed = parse_cardmarket_offers_html(
            SAMPLE_SINGLES_PAGE_1,
            page_url='https://www.cardmarket.com/en/Pokemon/Users/SpaceCardsKE/Offers/Singles',
            default_category='Singles',
        )
        self.assertEqual(len(parsed['offers']), 2)
        pika, zard = parsed['offers']
        self.assertEqual(pika['external_offer_key'], 'cm:1001')
        self.assertEqual(pika['category'], 'singles')
        self.assertEqual(pika['cardmarket_product_id'], 555001)
        self.assertEqual(pika['price'], 12.50)
        self.assertEqual(pika['quantity'], 3)
        self.assertEqual(pika['condition'], 'NM')
        self.assertEqual(pika['language'], 'en')
        self.assertTrue(pika['is_reverse_holo'])
        self.assertEqual(pika['comment'], 'Pack fresh')

        self.assertEqual(zard['price'], 1250.00)
        self.assertTrue(zard['is_first_edition'])
        self.assertEqual(zard['card_number'], '4')
        self.assertTrue(parsed['next_url'].endswith('?site=2'))
        self.assertEqual(parsed['total_pages'], 59)


class ShopsDatabaseAndSyncTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.engine = create_sqlite_engine('sqlite:///:memory:')
        initialize_schema(cls.engine, Base.metadata)
        cls.sessions = sessionmaker(bind=cls.engine)

    @classmethod
    def tearDownClass(cls):
        cls.engine.dispose()

    def setUp(self):
        self.db = self.sessions()
        for model in (WishlistItem, ChecklistEntry, Binder, ShopOffer, Shop, CardVariant, Card, Set, Setting, User):
            self.db.query(model).delete()
        self.db.commit()

        self.admin = User(username='admin', hashed_password='x', role='admin', is_active=True)
        self.db.add(self.admin)
        self.db.flush()

        self.set_obf = Set(id='obf_en', tcg_set_id='sv03', name='Obsidian Flames', lang='en', total=197)
        self.set_base = Set(id='base1_en', tcg_set_id='base1', name='Base Set', lang='en', total=102)
        self.db.add_all([self.set_obf, self.set_base])
        self.db.flush()

        self.card_pika = Card(
            id='sv03-025_en',
            name='Pikachu',
            number='25',
            rarity='Common',
            set_id='sv03',
            lang='en',
            cardmarket_products=[{'product_id': 555001, 'variant': 'reverse', 'foil': 'reverse'}],
        )
        self.card_zard = Card(
            id='base1-4_en',
            name='Charizard',
            number='4',
            rarity='Rare Holo',
            set_id='base1',
            lang='en',
        )
        self.db.add_all([self.card_pika, self.card_zard])
        self.db.flush()

        self.var_pika_norm = CardVariant(card_id=self.card_pika.id, name='Normal', normalized_name='normal')
        self.var_pika_rev = CardVariant(card_id=self.card_pika.id, name='Reverse Holo', normalized_name='reverse')
        self.var_zard_1st = CardVariant(card_id=self.card_zard.id, name='First Edition', normalized_name='first_edition')
        self.db.add_all([self.var_pika_norm, self.var_pika_rev, self.var_zard_1st])
        self.db.commit()

    def tearDown(self):
        self.db.close()

    def test_default_shops_seed_once_and_do_not_resurrect_after_delete(self):
        created = ensure_default_shops(self.db)
        self.assertEqual(len(created), len(DEFAULT_SHOPS))
        urls = {shop.url for shop in self.db.query(Shop).all()}
        self.assertEqual(urls, {
            'https://www.cardmarket.com/en/Pokemon/Users/SpaceCardsKE/Offers',
            'https://www.cardmarket.com/en/Pokemon/Users/Kartovo-net/Offers',
        })
        # Calling again is a no-op
        self.assertEqual(ensure_default_shops(self.db), [])
        # Deleting one shop stays deleted on subsequent startup calls
        self.db.delete(created[0])
        self.db.commit()
        self.assertEqual(ensure_default_shops(self.db), [])
        self.assertEqual(self.db.query(Shop).count(), 1)

    def test_sync_shop_full_check_new_matching_and_hidden_skip(self):
        ensure_default_shops(self.db)
        space = self.db.query(Shop).filter_by(seller_username='SpaceCardsKE').one()
        kartovo = self.db.query(Shop).filter_by(seller_username='Kartovo-net').one()
        kartovo.is_hidden = True
        self.db.commit()

        base = space.url
        mock_pages = {
            base: (200, SAMPLE_ROOT_HTML),
            f'{base}/Singles': (200, SAMPLE_SINGLES_PAGE_1),
            f'{base}/Singles?site=2': (200, SAMPLE_SINGLES_PAGE_2),
            f'{base}/Boosters': (200, SAMPLE_BOOSTERS_HTML),
            f'{base}/Singles?sortBy=date_desc': (200, SAMPLE_NEW_OFFER_HTML),
        }
        client_holder = []

        def factory():
            client = _MockHttpClient(mock_pages)
            client_holder.append(client)
            return client

        res = sync_shop(self.db, space.id, mode='full', client_factory=factory)
        self.assertEqual(res['status'], 'ok')
        self.assertEqual(res['singles'], 3)
        self.assertEqual(res['other'], 1)
        self.assertEqual(res['matched'], 2)
        # Initial baseline sync should not spam every card as New
        self.db.refresh(space)
        self.assertIsNone(shop_new_cutoff(space))

        # Verify card matching confidence & variant resolution
        pika_offer = self.db.query(ShopOffer).filter_by(shop_id=space.id, external_offer_key='cm:1001').one()
        self.assertEqual(pika_offer.card_id, self.card_pika.id)
        self.assertEqual(pika_offer.variant_key, 'reverse')
        self.assertEqual(pika_offer.match_confidence, 'exact_product')

        zard_offer = self.db.query(ShopOffer).filter_by(shop_id=space.id, external_offer_key='cm:1002').one()
        self.assertEqual(zard_offer.card_id, self.card_zard.id)
        self.assertEqual(zard_offer.variant_key, 'first_edition')
        self.assertEqual(zard_offer.match_confidence, 'set_number')

        booster_offer = self.db.query(ShopOffer).filter_by(shop_id=space.id, external_offer_key='cm:2001').one()
        self.assertEqual(booster_offer.category, 'other')
        self.assertIsNone(booster_offer.card_id)

        # Check-new adds newly listed offer without deactivating earlier pages, and marks it New
        new_res = sync_shop(self.db, space.id, mode='check_new', client_factory=factory)
        self.assertEqual(new_res['new'], 1)
        self.assertEqual(new_res['deactivated'], 0)
        self.assertEqual(self.db.query(ShopOffer).filter_by(shop_id=space.id, is_active=True).count(), 5)
        self.db.refresh(space)
        cutoff = shop_new_cutoff(space)
        self.assertIsNotNone(cutoff)
        new_rows, new_total = query_shop_offers(self.db, space.id, new_only=True, new_cutoff=cutoff)
        self.assertEqual(new_total, 1)
        self.assertEqual(new_rows[0].external_offer_key, 'cm:1099')
        self.assertTrue(is_offer_new(new_rows[0], cutoff))
        newest_rows, _ = query_shop_offers(self.db, space.id, sort='newest')
        self.assertEqual(newest_rows[0].external_offer_key, 'cm:1099')

        # Repeating check_new with 0 newly added offers preserves the New badge on recent arrivals
        repeat_res = sync_shop(self.db, space.id, mode='check_new', client_factory=factory)
        self.assertEqual(repeat_res['new'], 0)
        self.db.refresh(space)
        _, preserved_total = query_shop_offers(self.db, space.id, new_only=True, new_cutoff=shop_new_cutoff(space))
        self.assertEqual(preserved_total, 1)

        # Scheduled refresh_slice skips hidden shop (Kartovo-net)
        slice_res = refresh_slice(self.db, {'mode': 'full'}, client_factory=factory)
        self.assertEqual(slice_res['shops'], 1)
        self.assertEqual(slice_res['results'][0]['shop_id'], space.id)
        self.assertEqual(rematch_shop_offers(self.db, space.id), 3)

        # Next daily full sync detects both removed offers (deactivated) and newly added offers
        updated_pages = {
            base: (200, SAMPLE_ROOT_HTML),
            f'{base}/Singles': (200, SAMPLE_NEW_OFFER_HTML),
            f'{base}/Boosters': (200, SAMPLE_BOOSTERS_HTML),
        }
        daily_res = sync_shop(self.db, space.id, mode='full', client_factory=lambda: _MockHttpClient(updated_pages))
        self.assertEqual(daily_res['status'], 'ok')
        self.assertEqual(daily_res['singles'], 1)
        self.assertEqual(daily_res['other'], 1)
        self.assertGreaterEqual(daily_res['deactivated'], 3)
        self.assertEqual(self.db.query(ShopOffer).filter_by(shop_id=space.id, is_active=True).count(), 2)

    def test_annotate_availability_and_saved_views_shop_filtering(self):
        ensure_default_shops(self.db)
        space = self.db.query(Shop).filter_by(seller_username='SpaceCardsKE').one()
        kartovo = self.db.query(Shop).filter_by(seller_username='Kartovo-net').one()
        space.is_public = True
        kartovo.is_public = False
        self.db.commit()

        # Personal spare copy in a collection (owned > 1 reserved) + shop offers in both shops
        binder = Binder(user_id=self.admin.id, name='Obsidian Flames', binder_type='collection', catalogue_set_id=self.set_obf.id, is_public=True)
        self.db.add(binder)
        self.db.flush()
        self.db.add(ChecklistEntry(binder_id=binder.id, variant_id=self.var_pika_rev.id, required_quantity=3, owned_quantity=3))

        self.db.add_all([
            ShopOffer(
                shop_id=space.id, external_offer_key='cm:1', category='singles', product_name='Pikachu',
                card_id=self.card_pika.id, variant_key='reverse', match_confidence='exact_product',
                price=11.50, currency='EUR', quantity=2, condition='NM', language='en', is_reverse_holo=True, is_active=True,
            ),
            ShopOffer(
                shop_id=kartovo.id, external_offer_key='cm:2', category='singles', product_name='Charizard',
                card_id=self.card_zard.id, variant_key='first_edition', match_confidence='set_number',
                price=990.0, currency='EUR', quantity=1, condition='EX', language='en', is_first_edition=True, is_active=True,
            ),
        ])
        self.db.commit()

        # Admin sees both personal availability and both shops
        items = [
            {'card': {'id': self.card_pika.id}, 'variant_key': 'reverse'},
            {'card': {'id': self.card_zard.id}, 'variant_key': 'first_edition'},
        ]
        annotate_availability(self.db, items, self.admin.id, public=False)
        self.assertEqual(len(items[0]['availability']), 1)
        self.assertEqual(len(items[0]['shop_availability']), 1)
        self.assertEqual(items[0]['shop_availability'][0]['shop_name'], 'SpaceCardsKE')
        self.assertEqual(len(items[1]['shop_availability']), 1)
        self.assertEqual(items[1]['shop_availability'][0]['shop_name'], 'Kartovo-net')

        # Public view hides non-public shop (Kartovo-net)
        public_items = [
            {'card': {'id': self.card_pika.id}, 'variant_key': 'reverse'},
            {'card': {'id': self.card_zard.id}, 'variant_key': 'first_edition'},
        ]
        annotate_availability(self.db, public_items, self.admin.id, public=True)
        self.assertEqual(len(public_items[0]['shop_availability']), 1)
        self.assertEqual(public_items[1]['shop_availability'], [])

        # Hidden shop disappears from availability while keeping its rows in shop_offers
        space.is_hidden = True
        self.db.commit()
        hidden_check = [{'card': {'id': self.card_pika.id}, 'variant_key': 'reverse'}]
        annotate_availability(self.db, hidden_check, self.admin.id, public=False)
        self.assertEqual(hidden_check[0]['shop_availability'], [])
        self.assertEqual(self.db.query(ShopOffer).filter_by(shop_id=space.id).count(), 1)

        # Restore space and verify Saved Views shop filtering
        space.is_hidden = False
        self.db.commit()

        # Validate schema rejects selected without shop_ids
        with self.assertRaises(ValueError):
            saved_views.Source(scope='catalogue', language='en', shop_availability='selected', shop_ids=[])

        rows = [
            {'card_id': self.card_pika.id, 'variant_key': 'reverse', 'variant': 'Reverse Holo', 'owned_quantity': 0, 'required_quantity': 1, 'is_hidden': False, 'price': 10.0},
            {'card_id': self.card_pika.id, 'variant_key': 'normal', 'variant': 'Normal', 'owned_quantity': 0, 'required_quantity': 1, 'is_hidden': False, 'price': 2.0},
            {'card_id': self.card_zard.id, 'variant_key': 'first_edition', 'variant': 'First Edition', 'owned_quantity': 0, 'required_quantity': 1, 'is_hidden': False, 'price': 1000.0},
        ]
        src_any = saved_views.Source(scope='catalogue', language='en', shop_availability='any')
        any_result = saved_views._filter(self.db, src_any, [dict(r) for r in rows], public=False)
        self.assertEqual({r['card_id'] for r in any_result.values()}, {self.card_pika.id, self.card_zard.id})
        self.assertEqual(len(any_result), 2)  # excludes normal Pikachu

        src_space = saved_views.Source(scope='catalogue', language='en', shop_availability='selected', shop_ids=[space.id])
        space_result = saved_views._filter(self.db, src_space, [dict(r) for r in rows], public=False)
        self.assertEqual(len(space_result), 1)
        self.assertEqual(next(iter(space_result.values()))['card_id'], self.card_pika.id)

        # Public Saved View excludes private shop Kartovo-net
        pub_any = saved_views._filter(self.db, src_any, [dict(r) for r in rows], public=True)
        self.assertEqual(len(pub_any), 1)
        self.assertEqual(next(iter(pub_any.values()))['card_id'], self.card_pika.id)

    def test_shop_offers_schedule_registered(self):
        self.assertIn('shop_offers', fetch_schedules.DEFINITIONS)
        config = fetch_schedules.configuration(self.db)['shop_offers']
        self.assertEqual(config['interval_minutes'], 1440)
        self.assertTrue(config['enabled'])
        kind, options = fetch_schedules.job_options(self.db, 'shop_offers', automatic=True)
        self.assertEqual(kind, 'shop_offers')
        self.assertEqual(options['mode'], 'full')

    def test_shop_offers_filters_facets_and_sorting(self):
        ensure_default_shops(self.db)
        space = self.db.query(Shop).filter_by(seller_username='SpaceCardsKE').one()
        self.db.add_all([
            ShopOffer(
                shop_id=space.id, external_offer_key='f:1', category='singles', product_name='Pikachu (OBF 025)',
                set_name='Obsidian Flames', card_number='25', card_id=self.card_pika.id,
                language='en', condition='NM', price=12.50, quantity=5, is_active=True,
            ),
            ShopOffer(
                shop_id=space.id, external_offer_key='f:2', category='singles', product_name='Charizard (BS 4)',
                set_name='Base Set', card_number='4', card_id=self.card_zard.id,
                language='de', condition='EX', price=250.00, quantity=1, is_active=True,
            ),
            ShopOffer(
                shop_id=space.id, external_offer_key='f:3', category='singles', product_name='Abra (BS 43)',
                set_name='Base Set', card_number='43', card_id=None,
                language='en', condition='PO', price=0.50, quantity=10, is_active=True,
            ),
            ShopOffer(
                shop_id=space.id, external_offer_key='f:4', category='other', product_name='Zacian Tin',
                set_name='Promo', language='fr', condition='MT', price=25.00, quantity=2, is_active=True,
            ),
        ])
        self.db.commit()

        facets = shop_offer_facets(self.db, space.id)
        self.assertEqual(facets['sets'], ['Base Set', 'Obsidian Flames', 'Promo'])
        self.assertEqual(facets['rarities'], ['Common', 'Rare Holo'])
        self.assertEqual(facets['conditions'], ['MT', 'NM', 'EX', 'PO'])
        self.assertEqual(facets['languages'], ['de', 'en', 'fr'])
        self.assertEqual(facets['price_bounds'], {'min': 0.5, 'max': 250.0})

        # Name, set, rarity, condition, language, and min/max price filters
        rows, total = query_shop_offers(self.db, space.id, q='pika')
        self.assertEqual((total, [r.external_offer_key for r in rows]), (1, ['f:1']))

        rows, total = query_shop_offers(self.db, space.id, set_name='Base Set')
        self.assertEqual((total, {r.external_offer_key for r in rows}), (2, {'f:2', 'f:3'}))

        rows, total = query_shop_offers(self.db, space.id, rarity='Rare Holo')
        self.assertEqual((total, [r.external_offer_key for r in rows]), (1, ['f:2']))

        rows, total = query_shop_offers(self.db, space.id, condition='MT,EX')
        self.assertEqual((total, {r.external_offer_key for r in rows}), (2, {'f:2', 'f:4'}))

        rows, total = query_shop_offers(self.db, space.id, language='de')
        self.assertEqual((total, [r.external_offer_key for r in rows]), (1, ['f:2']))

        rows, total = query_shop_offers(self.db, space.id, min_price=10.0, max_price=50.0)
        self.assertEqual((total, {r.external_offer_key for r in rows}), (2, {'f:1', 'f:4'}))

        with self.assertRaises(ValueError):
            query_shop_offers(self.db, space.id, min_price=50.0, max_price=10.0)

        # Sorting: name A-Z, Z-A, price asc/desc, condition best/worst, quantity desc
        self.assertEqual([r.external_offer_key for r in query_shop_offers(self.db, space.id, sort='name_asc')[0]], ['f:3', 'f:2', 'f:1', 'f:4'])
        self.assertEqual([r.external_offer_key for r in query_shop_offers(self.db, space.id, sort='name_desc')[0]], ['f:4', 'f:1', 'f:2', 'f:3'])
        self.assertEqual([r.external_offer_key for r in query_shop_offers(self.db, space.id, sort='price_asc')[0]], ['f:3', 'f:1', 'f:4', 'f:2'])
        self.assertEqual([r.external_offer_key for r in query_shop_offers(self.db, space.id, sort='price_desc')[0]], ['f:2', 'f:4', 'f:1', 'f:3'])
        self.assertEqual([r.external_offer_key for r in query_shop_offers(self.db, space.id, sort='condition_best')[0]], ['f:4', 'f:1', 'f:2', 'f:3'])
        self.assertEqual([r.external_offer_key for r in query_shop_offers(self.db, space.id, sort='condition_worst')[0]], ['f:3', 'f:2', 'f:1', 'f:4'])
        self.assertEqual([r.external_offer_key for r in query_shop_offers(self.db, space.id, sort='quantity_desc')[0]], ['f:3', 'f:1', 'f:4', 'f:2'])

    def test_ownership_filtering_cross_shop_search_and_new_expiry(self):
        ensure_default_shops(self.db)
        space = self.db.query(Shop).filter_by(seller_username='SpaceCardsKE').one()
        kartovo = self.db.query(Shop).filter_by(seller_username='Kartovo-net').one()
        space.is_public = True
        kartovo.is_public = False
        now = dt.datetime.now(dt.timezone.utc).replace(tzinfo=None)
        space.last_sync_counts = {'latest_new_at': (now - dt.timedelta(hours=1)).isoformat()}
        kartovo.last_sync_counts = {'latest_new_at': (now - dt.timedelta(days=10)).isoformat()}

        # Admin owns Pikachu completely, and wishlists Charizard (unowned + needed)
        binder = Binder(user_id=self.admin.id, name='Main', binder_type='collection', catalogue_set_id=self.set_obf.id, is_public=True)
        self.db.add(binder)
        self.db.flush()
        self.db.add(ChecklistEntry(binder_id=binder.id, variant_id=self.var_pika_norm.id, required_quantity=1, owned_quantity=1))
        self.db.add(WishlistItem(user_id=self.admin.id, card_id=self.card_zard.id, quantity=1))

        self.db.add_all([
            ShopOffer(
                shop_id=space.id, external_offer_key='x:1', category='singles', product_name='Pikachu',
                card_id=self.card_pika.id, language='en', condition='NM', price=12.00, quantity=2,
                is_active=True, first_seen_at=now,
            ),
            ShopOffer(
                shop_id=kartovo.id, external_offer_key='x:2', category='singles', product_name='Pikachu',
                card_id=self.card_pika.id, language='en', condition='EX', price=9.50, quantity=1,
                is_active=True, first_seen_at=now - dt.timedelta(days=9),
            ),
            ShopOffer(
                shop_id=space.id, external_offer_key='x:3', category='singles', product_name='Charizard',
                card_id=self.card_zard.id, language='en', condition='NM', price=200.00, quantity=1,
                is_active=True, first_seen_at=now,
            ),
        ])
        self.db.commit()

        # Auto-expiry of New cutoff after 7 days even without running a sync
        self.assertIsNotNone(shop_new_cutoff(space, now=now))
        self.assertIsNone(shop_new_cutoff(kartovo, now=now))

        # Ownership summary & filtering
        ownership = user_card_ownership_map(self.db, self.admin.id, [self.card_pika.id, self.card_zard.id])
        self.assertEqual(ownership[self.card_pika.id]['status'], 'owned')
        self.assertEqual(ownership[self.card_zard.id]['status'], 'needed')
        self.assertTrue(ownership[self.card_zard.id]['wishlisted'])

        owned_rows, owned_total = query_shop_offers(self.db, space.id, ownership='owned', user_id=self.admin.id)
        self.assertEqual((owned_total, [r.external_offer_key for r in owned_rows]), (1, ['x:1']))
        needed_rows, needed_total = query_shop_offers(self.db, space.id, ownership='needed', user_id=self.admin.id)
        self.assertEqual((needed_total, [r.external_offer_key for r in needed_rows]), (1, ['x:3']))
        unowned_rows, unowned_total = query_shop_offers(self.db, space.id, ownership='unowned', user_id=self.admin.id)
        self.assertEqual((unowned_total, [r.external_offer_key for r in unowned_rows]), (1, ['x:3']))

        # Cross-shop search sorts by lowest price across active shops, respecting public/hidden flags
        all_pika, total_pika, _ = query_all_shop_offers(self.db, q='Pikachu', sort='price_asc', public=False)
        self.assertEqual((total_pika, [r.external_offer_key for r in all_pika]), (2, ['x:2', 'x:1']))

        pub_pika, pub_total, _ = query_all_shop_offers(self.db, q='Pikachu', sort='price_asc', public=True)
        self.assertEqual((pub_total, [r.external_offer_key for r in pub_pika]), (1, ['x:1']))

        new_all, new_total, _ = query_all_shop_offers(self.db, new_only=True, public=False)
        self.assertEqual((new_total, {r.external_offer_key for r in new_all}), (2, {'x:1', 'x:3'}))

        kartovo.is_hidden = True
        self.db.commit()
        visible_pika, visible_total, _ = query_all_shop_offers(self.db, q='Pikachu', public=False)
        self.assertEqual((visible_total, [r.external_offer_key for r in visible_pika]), (1, ['x:1']))

        # Favourite shops always sort first in shop listing and card availability popovers
        kartovo.is_hidden = False
        space.is_favorite = True
        kartovo.is_favorite = False
        self.db.commit()
        ordered_shops = (
            self.db.query(Shop)
            .order_by(Shop.is_favorite.desc(), Shop.is_hidden.asc(), Shop.name.asc(), Shop.id.asc())
            .all()
        )
        self.assertEqual([s.seller_username for s in ordered_shops], ['SpaceCardsKE', 'Kartovo-net'])

        avail_items = [{'card': {'id': self.card_pika.id}, 'variant_key': None}]
        annotate_availability(self.db, avail_items, self.admin.id, public=False)
        self.assertEqual([o['shop_name'] for o in avail_items[0]['shop_availability']], ['SpaceCardsKE', 'Kartovo-net'])
        self.assertTrue(avail_items[0]['shop_availability'][0]['shop_is_favorite'])
        self.assertFalse(avail_items[0]['shop_availability'][1]['shop_is_favorite'])

    def test_matcher_never_cross_matches_promo_holiday_calendar_with_main_set_ir(self):
        set_scr = Set(id='sv07_en', tcg_set_id='sv07', name='Stellar Crown', lang='en', total=142)
        set_hol = Set(id='hol25_en', tcg_set_id='hol25', name='Holiday Calendar 2025', lang='en', total=25)
        self.db.add_all([set_scr, set_hol])
        self.db.flush()

        crab_ir = Card(id='sv07-149_en', name='Crabominable', number='149', rarity='Illustration Rare', set_id='sv07', lang='en')
        crab_promo = Card(id='hol25-149_en', name='Crabominable', number='149', rarity='Promo', set_id='hol25', lang='en')
        self.db.add_all([crab_ir, crab_promo])
        self.db.commit()

        matcher = CardMatcher(self.db)

        # Stellar Crown IR offer matches ONLY Stellar Crown
        ir_id, _, _ = matcher.match({
            'category': 'singles',
            'product_name': 'Crabominable (SCR 149)',
            'product_url': 'https://www.cardmarket.com/en/Pokemon/Products/Singles/Stellar-Crown/Crabominable-SCR149',
            'set_name': 'Stellar Crown',
            'card_number': '149',
            'language': 'en',
        })
        self.assertEqual(ir_id, crab_ir.id)

        # Holiday Calendar 2025 promo offer matches ONLY Holiday Calendar 2025
        hol_id, _, _ = matcher.match({
            'category': 'singles',
            'product_name': 'Crabominable (SCR 149)',
            'product_url': 'https://www.cardmarket.com/en/Pokemon/Products/Singles/Holiday-Calendar-2025/Crabominable-SCR149',
            'set_name': 'Holiday Calendar 2025',
            'card_number': '149',
            'language': 'en',
        })
        self.assertEqual(hol_id, crab_promo.id)

        # Cardmarket (V.2) alternate/promo listing under Stellar Crown does NOT falsely match the IR
        v2_id, _, _ = matcher.match({
            'category': 'singles',
            'product_name': 'Crabominable (V.2) (SCR 149)',
            'product_url': 'https://www.cardmarket.com/en/Pokemon/Products/Singles/Stellar-Crown/Crabominable-V2-SCR149',
            'set_name': 'Stellar Crown',
            'card_number': '149',
            'language': 'en',
        })
        self.assertEqual(v2_id, crab_promo.id)

        # Even if Stellar Crown is absent from DB, a Stellar Crown IR offer must NOT cross-match onto Holiday Calendar 2025
        self.db.delete(crab_ir)
        self.db.commit()
        matcher_promo_only = CardMatcher(self.db)
        no_match_id, _, conf = matcher_promo_only.match({
            'category': 'singles',
            'product_name': 'Crabominable (SCR 149)',
            'product_url': 'https://www.cardmarket.com/en/Pokemon/Products/Singles/Stellar-Crown/Crabominable-SCR149',
            'set_name': 'Stellar Crown',
            'card_number': '149',
            'language': 'en',
        })
        self.assertIsNone(no_match_id)
        self.assertEqual(conf, 'unmatched')

    def test_sync_shop_overcomes_cardmarket_page_cap_via_price_cursor_and_plateau_partitioning(self):
        from urllib.parse import parse_qs, urlencode, urlparse

        ensure_default_shops(self.db)
        space = self.db.query(Shop).filter_by(seller_username='SpaceCardsKE').one()
        base = space.url
        singles_path = f'{base}/Singles'

        # Simulate a Cardmarket seller whose server strictly caps ANY query at page_cap=2 pages (2 rows/page = max 4 offers per query):
        # - 6 bulk cards ALL priced at €0.02 across 2 expansions (a flat-price plateau exceeding the 4-offer window!)
        # - 5 cards across rising prices (€0.50, €1.25, €1.25, €4.50, €19.99) -> 11 total offers!
        catalog = [
            {'id': 1, 'name': 'Bulk A (OBF 001)', 'price': 0.02, 'exp': '101'},
            {'id': 2, 'name': 'Bulk B (OBF 002)', 'price': 0.02, 'exp': '101'},
            {'id': 3, 'name': 'Bulk C (OBF 003)', 'price': 0.02, 'exp': '101'},
            {'id': 4, 'name': 'Bulk D (SVI 004)', 'price': 0.02, 'exp': '102'},
            {'id': 5, 'name': 'Bulk E (SVI 005)', 'price': 0.02, 'exp': '102'},
            {'id': 6, 'name': 'Bulk F (SVI 006)', 'price': 0.02, 'exp': '102'},
            {'id': 7, 'name': 'Mid G (OBF 007)', 'price': 0.50, 'exp': '101'},
            {'id': 8, 'name': 'Mid H (OBF 008)', 'price': 1.25, 'exp': '101'},
            {'id': 9, 'name': 'Mid I (SVI 009)', 'price': 1.25, 'exp': '102'},
            {'id': 10, 'name': 'Rare J (OBF 010)', 'price': 4.50, 'exp': '101'},
            {'id': 11, 'name': 'Chase K (SVI 011)', 'price': 19.99, 'exp': '102'},
        ]
        per_page = 2
        server_page_cap = 2

        class _CappedCardmarketClient:
            def __init__(self):
                self.requested = []

            def __enter__(self):
                return self

            def __exit__(self, *args):
                return False

            def get(self, url: str):
                self.requested.append(url)
                parsed = urlparse(url)
                if parsed.path.rstrip('/').endswith('/Offers'):
                    html = f'<html><body><a href="/en/Pokemon/Users/SpaceCardsKE/Offers/Singles">Singles</a></body></html>'
                    return httpx.Response(200, text=html, request=httpx.Request('GET', url))
                qs = parse_qs(parsed.query)
                items = list(catalog)
                if 'minPrice' in qs:
                    lo = float(qs['minPrice'][0])
                    items = [i for i in items if i['price'] >= lo]
                if 'maxPrice' in qs:
                    hi = float(qs['maxPrice'][0])
                    items = [i for i in items if i['price'] <= hi]
                if 'idExpansion' in qs:
                    exp = qs['idExpansion'][0]
                    items = [i for i in items if i['exp'] == exp]
                sort_by = (qs.get('sortBy') or [''])[0]
                if sort_by == 'price_asc':
                    items.sort(key=lambda i: (i['price'], i['id']))
                elif sort_by == 'name_desc':
                    items.sort(key=lambda i: i['name'], reverse=True)
                elif sort_by == 'price_desc':
                    items.sort(key=lambda i: (-i['price'], -i['id']))

                total_hits = len(items)
                raw_pages = max(1, (total_hits + per_page - 1) // per_page)
                capped_pages = min(raw_pages, server_page_cap)
                site = int((qs.get('site') or ['1'])[0])
                if site > capped_pages:
                    page_items = []
                else:
                    page_items = items[(site - 1) * per_page: site * per_page]

                rows_html = ''.join(
                    f'<div id="articleRow{i["id"]}" class="row article-row">'
                    f'<div class="col-seller"><a href="/en/Pokemon/Products/Singles/Set/Card-{i["id"]}">{i["name"]}</a></div>'
                    f'<div class="col-offer"><span class="price-container">{i["price"]:.2f} €</span></div>'
                    f'<div class="col-amount"><span class="item-count">1</span></div>'
                    f'</div>'
                    for i in page_items
                )
                next_html = ''
                if site < capped_pages:
                    next_params = {k: v[0] for k, v in qs.items()}
                    next_params['site'] = str(site + 1)
                    next_html = f'<a aria-label="Next" href="/en/Pokemon/Users/SpaceCardsKE/Offers/Singles?{urlencode(next_params)}">Next</a>'
                html = (
                    f'<html><body>'
                    f'<form>'
                    f'<select name="sortBy"><option value="price_asc">Price ascending</option><option value="name_desc">Name Z-A</option></select>'
                    f'<select name="idExpansion"><option value="0">All</option><option value="101">OBF</option><option value="102">SVI</option></select>'
                    f'<input name="minPrice"><input name="maxPrice">'
                    f'</form>'
                    f'<div class="total-count">{total_hits} Hits</div>'
                    f'<div class="table-body">{rows_html}</div>'
                    f'<nav class="pagination"><span>Page {site} of {capped_pages}</span>{next_html}</nav>'
                    f'</body></html>'
                )
                return httpx.Response(200, text=html, request=httpx.Request('GET', url))

        holder = []

        def factory():
            c = _CappedCardmarketClient()
            holder.append(c)
            return c

        res = sync_shop(self.db, space.id, mode='full', page_cap=server_page_cap, client_factory=factory)
        self.assertEqual(res['status'], 'ok')
        # Even though the server strictly capped EVERY query at 4 offers (2 pages × 2 rows),
        # unlimited price-cursor + plateau partitioning captured ALL 11 unique offers!
        self.assertEqual(res['singles'], 11)
        stored_keys = {
            row.external_offer_key
            for row in self.db.query(ShopOffer).filter_by(shop_id=space.id, is_active=True).all()
        }
        self.assertEqual(stored_keys, {f'cm:{i["id"]}' for i in catalog})
        self.assertTrue(any('minPrice=' in u for u in holder[0].requested))
        self.assertTrue(any('idExpansion=' in u for u in holder[0].requested))


if __name__ == '__main__':
    unittest.main()
