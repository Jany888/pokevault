"""Fast (<1000ms) tests for multi-filter Saved Views, duplicates, excludes, rarities, multi-set/list, and shop prices."""

import unittest
from decimal import Decimal
from sqlalchemy.orm import sessionmaker

from models import Base, Binder, Card, CardVariant, ChecklistEntry, Set, Setting, Shop, ShopOffer, User
from services import saved_views
from services.sqlite_database import create_sqlite_engine, initialize_schema


class SavedViewsMultiFilterTests(unittest.TestCase):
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
        for model in (ChecklistEntry, Binder, ShopOffer, Shop, CardVariant, Card, Set, Setting, User):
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
            id='sv03-025_en', name='Pikachu', number='25', rarity='Common', set_id='sv03', lang='en',
            price_trend=5.0, price_market=5.0, official_variants_locked=True,
        )
        self.card_zard = Card(
            id='base1-4_en', name='Charizard', number='4', rarity='Rare Holo', set_id='base1', lang='en',
            price_trend=100.0, price_trend_holo=100.0, price_market_holo=100.0, official_variants_locked=True,
        )
        self.db.add_all([self.card_pika, self.card_zard])
        self.db.flush()

        self.var_pika = CardVariant(card_id=self.card_pika.id, name='Normal', normalized_name='normal')
        self.var_zard = CardVariant(card_id=self.card_zard.id, name='Holo', normalized_name='holo')
        self.db.add_all([self.var_pika, self.var_zard])
        self.db.flush()

        self.binder_a = Binder(user_id=self.admin.id, name='Binder A', binder_type='binder', is_public=True)
        self.binder_b = Binder(user_id=self.admin.id, name='Binder B', binder_type='binder', is_public=True)
        self.db.add_all([self.binder_a, self.binder_b])
        self.db.flush()

        self.db.add_all([
            ChecklistEntry(binder_id=self.binder_a.id, variant_id=self.var_pika.id, required_quantity=1, owned_quantity=0),
            ChecklistEntry(binder_id=self.binder_a.id, variant_id=self.var_zard.id, required_quantity=1, owned_quantity=0),
            ChecklistEntry(binder_id=self.binder_b.id, variant_id=self.var_pika.id, required_quantity=1, owned_quantity=0),
        ])

        self.shop = Shop(
            name='SpaceCardsKE', slug='spacecardske', provider='cardmarket',
            url='https://www.cardmarket.com/en/Pokemon/Users/SpaceCardsKE/Offers',
            seller_username='SpaceCardsKE', is_hidden=False, is_public=True,
        )
        self.db.add(self.shop)
        self.db.flush()

        self.db.add_all([
            ShopOffer(
                shop_id=self.shop.id, external_offer_key='s:1', category='singles', product_name='Pikachu',
                card_id=self.card_pika.id, variant_key='normal', condition='NM', language='en',
                price=3.50, currency='EUR', quantity=2, is_active=True,
            ),
            ShopOffer(
                shop_id=self.shop.id, external_offer_key='s:2', category='singles', product_name='Charizard',
                card_id=self.card_zard.id, variant_key='holo', condition='LP', language='en',
                price=60.00, currency='EUR', quantity=1, is_active=True,
            ),
        ])
        self.db.add(Setting(key='pricing_provider', value='legacy'))
        self.db.commit()

    def tearDown(self):
        self.db.close()

    def test_multiple_filters_keep_duplicates_or_deduplicate_and_support_excludes(self):
        # Two filters both matching Pikachu EN (Binder A + Binder B)
        defn_keep = saved_views.Definition(
            operation='any',
            deduplicate=False,
            operands=[
                saved_views.Definition(operation='source', source=saved_views.Source(label='Binder A', scope='list', list_ids=[self.binder_a.id], language='en')),
                saved_views.Definition(operation='source', source=saved_views.Source(label='Binder B', scope='list', list_ids=[self.binder_b.id], language='en')),
            ],
        )
        matches = saved_views.matching(self.db, defn_keep, self.admin)
        self.assertEqual(len(matches), 3)  # Pikachu (Binder A), Charizard (Binder A), Pikachu (Binder B)
        pika_rows = [row for row in matches.values() if row['card_id'] == self.card_pika.id]
        self.assertEqual(len(pika_rows), 2)
        self.assertEqual({row['filter_label'] for row in pika_rows}, {'Binder A', 'Binder B'})

        # Deduplicate toggle collapses the two Pikachu entries into one
        defn_dedup = defn_keep.model_copy(update={'deduplicate': True})
        self.assertEqual(len(saved_views.matching(self.db, defn_dedup, self.admin)), 2)

        # Summary counts both duplicate Pikachus in card_count and total value
        sum_keep = saved_views.summary(self.db, defn_keep, self.admin)
        sum_dedup = saved_views.summary(self.db, defn_dedup, self.admin)
        self.assertEqual(sum_keep['card_count'], 3)
        self.assertEqual(sum_dedup['card_count'], 2)
        self.assertGreater(sum_keep['total_quote']['amount'], sum_dedup['total_quote']['amount'])

        # Narrow (AND) returns only Pikachu (present in both Binder A and Binder B)
        defn_and = defn_keep.model_copy(update={'operation': 'all'})
        and_matches = saved_views.matching(self.db, defn_and, self.admin)
        self.assertEqual({row['card_id'] for row in and_matches.values()}, {self.card_pika.id})

        # Exclude filter subtracts Charizard from the combined view (while still keeping both Pikachus)
        defn_exclude = saved_views.Definition(
            operation='any',
            deduplicate=False,
            operands=[
                *defn_keep.operands,
                saved_views.Definition(
                    operation='source',
                    source=saved_views.Source(exclude=True, scope='catalogue', language='en', rarities=['Rare Holo']),
                ),
            ],
        )
        after_exclude = saved_views.matching(self.db, defn_exclude, self.admin)
        self.assertEqual(len(after_exclude), 2)
        self.assertEqual({row['card_id'] for row in after_exclude.values()}, {self.card_pika.id})

        # Exclude-only definitions are rejected
        with self.assertRaises(ValueError):
            saved_views.ViewBody(name='Only Exclude', definition=saved_views.Definition(operation='source', source=saved_views.Source(exclude=True, scope='catalogue', language='en')))
        with self.assertRaises(ValueError):
            saved_views.matching(self.db, saved_views.Definition(operation='source', source=saved_views.Source(exclude=True, scope='catalogue', language='en')), self.admin)

    def test_multi_set_multi_list_rarity_shop_condition_and_shop_price(self):
        # Multi-set filter across both sets + rarity filter
        defn_sets = saved_views.Definition(
            operation='source',
            source=saved_views.Source(scope='catalogue', language='en', set_ids=[self.set_obf.id, self.set_base.id], rarities=['Rare Holo']),
        )
        matches = saved_views.matching(self.db, defn_sets, self.admin)
        self.assertEqual({r['card_id'] for r in matches.values()}, {self.card_zard.id})

        # Multi-list filter combining Binder A and Binder B
        defn_lists = saved_views.Definition(
            operation='source',
            source=saved_views.Source(scope='list', language='en', list_ids=[self.binder_a.id, self.binder_b.id]),
        )
        self.assertEqual(len(saved_views.matching(self.db, defn_lists, self.admin)), 2)

        # Shop condition filter (NM only -> Pikachu, excludes LP Charizard)
        defn_cond = saved_views.Definition(
            operation='source',
            source=saved_views.Source(scope='catalogue', language='en', shop_availability='selected', shop_ids=[self.shop.id], shop_conditions=['NM']),
        )
        cond_matches = saved_views.matching(self.db, defn_cond, self.admin)
        self.assertEqual({r['card_id'] for r in cond_matches.values()}, {self.card_pika.id})

        # Shop price filter (shop offer <= 4.00 EUR matches Pikachu at 3.50 even though market price is 5.00)
        defn_shop_price = saved_views.Definition(
            operation='source',
            source=saved_views.Source(
                scope='catalogue', language='en', shop_availability='any',
                price_source='shop', max_price=Decimal('4.00'), price_currency='EUR',
            ),
        )
        sp_matches = saved_views.matching(self.db, defn_shop_price, self.admin)
        self.assertEqual({r['card_id'] for r in sp_matches.values()}, {self.card_pika.id})

    def test_favorites_mute_shop_breakdown_below_market_and_deal_sorting(self):
        # Add a second shop that ALSO stocks Pikachu (at 4.50 EUR) and Charizard (at 110.00 EUR - above 100 market)
        shop_b = Shop(
            name='Kartovo-net', slug='kartovo-net', provider='cardmarket',
            url='https://www.cardmarket.com/en/Pokemon/Users/Kartovo-net/Offers',
            seller_username='Kartovo-net', is_hidden=False, is_public=True, is_favorite=False,
        )
        self.shop.is_favorite = True
        self.db.add(shop_b)
        self.db.flush()
        self.db.add_all([
            ShopOffer(
                shop_id=shop_b.id, external_offer_key='k:1', category='singles', product_name='Pikachu',
                card_id=self.card_pika.id, variant_key='normal', condition='NM', language='en',
                price=4.50, currency='EUR', quantity=1, is_active=True,
            ),
            ShopOffer(
                shop_id=shop_b.id, external_offer_key='k:2', category='singles', product_name='Charizard',
                card_id=self.card_zard.id, variant_key='holo', condition='NM', language='en',
                price=110.00, currency='EUR', quantity=1, is_active=True,
            ),
        ])
        self.db.commit()

        # Favourite views always appear on top of listing()
        v_alpha = saved_views.save(self.db, self.admin.id, saved_views.ViewBody(
            name='Alpha View',
            definition=saved_views.Definition(operation='source', source=saved_views.Source(scope='catalogue', language='en')),
            is_favorite=False,
        ))
        v_zeta = saved_views.save(self.db, self.admin.id, saved_views.ViewBody(
            name='Zeta Favourite',
            definition=saved_views.Definition(operation='source', source=saved_views.Source(scope='catalogue', language='en')),
            is_favorite=True,
        ))
        listed = saved_views.listing(self.db, self.admin.id)
        self.assertEqual([v['id'] for v in listed], [v_zeta['id'], v_alpha['id']])
        self.assertTrue(listed[0]['is_favorite'])

        # Non-shop view returns shop_summary=None
        non_shop_summary = saved_views.summary(
            self.db,
            saved_views.Definition(operation='source', source=saved_views.Source(scope='catalogue', language='en')),
            self.admin,
        )
        self.assertIsNone(non_shop_summary['shop_summary'])

        # Shop-filtered view returns shop_summary with cheapest overall total AND full per-shop bundles
        shop_defn = saved_views.Definition(
            operation='source',
            sort='best_deal',
            source=saved_views.Source(scope='catalogue', language='en', shop_availability='any'),
        )
        shop_sum = saved_views.summary(self.db, shop_defn, self.admin)
        ss = shop_sum['shop_summary']
        self.assertIsNotNone(ss)
        self.assertEqual(ss['available_count'], 2)
        # Cheapest overall: Pikachu 3.50 + Charizard 60.00 = 63.50 EUR
        self.assertAlmostEqual(ss['total_quote']['amount'], 63.50, places=2)
        # Both shops stock both cards; favourite SpaceCardsKE comes first (63.50 EUR), Kartovo-net second (114.50 EUR)
        self.assertEqual([b['shop_name'] for b in ss['by_shop']], ['SpaceCardsKE', 'Kartovo-net'])
        self.assertEqual([b['card_count'] for b in ss['by_shop']], [2, 2])
        self.assertAlmostEqual(ss['by_shop'][0]['total_quote']['amount'], 63.50, places=2)
        self.assertAlmostEqual(ss['by_shop'][1]['total_quote']['amount'], 114.50, places=2)

        # Best deal sorting: Charizard (60 vs 100 = 40% off) ranks ahead of Pikachu (3.50 vs 5 = 30% off)
        best_deals = saved_views.resolve(self.db, shop_defn, self.admin)
        self.assertEqual([item['card_id'] for item in best_deals['items']], [self.card_zard.id, self.card_pika.id])

        # Shop price ascending: Pikachu (3.50) before Charizard (60.00)
        shop_asc = saved_views.resolve(self.db, shop_defn.model_copy(update={'sort': 'shop_price_asc'}), self.admin)
        self.assertEqual([item['card_id'] for item in shop_asc['items']], [self.card_pika.id, self.card_zard.id])

        # Below-market-only filter for Kartovo-net excludes Charizard (110 >= 100) and keeps Pikachu (4.50 < 5.00)
        below_defn = saved_views.Definition(
            operation='source',
            source=saved_views.Source(
                scope='catalogue', language='en',
                shop_availability='selected', shop_ids=[shop_b.id], shop_below_market=True,
            ),
        )
        below_matches = saved_views.matching(self.db, below_defn, self.admin)
        self.assertEqual({r['card_id'] for r in below_matches.values()}, {self.card_pika.id})

        # Muting a filter skips it cleanly; filter_label isolates one filter in resolve()
        multi_muted = saved_views.Definition(
            operation='any',
            deduplicate=False,
            operands=[
                saved_views.Definition(operation='source', source=saved_views.Source(label='Only Pika', scope='catalogue', language='en', q='Pikachu', enabled=True)),
                saved_views.Definition(operation='source', source=saved_views.Source(label='Paused Zard', scope='catalogue', language='en', q='Charizard', enabled=False)),
            ],
        )
        self.assertEqual({r['card_id'] for r in saved_views.matching(self.db, multi_muted, self.admin).values()}, {self.card_pika.id})

        multi_both = saved_views.Definition(
            operation='any',
            deduplicate=False,
            operands=[
                saved_views.Definition(operation='source', source=saved_views.Source(label='Only Pika', scope='catalogue', language='en', q='Pikachu')),
                saved_views.Definition(operation='source', source=saved_views.Source(label='Only Zard', scope='catalogue', language='en', q='Charizard')),
            ],
        )
        isolated = saved_views.resolve(self.db, multi_both, self.admin, filter_label='Only Zard')
        self.assertEqual([item['card_id'] for item in isolated['items']], [self.card_zard.id])

        # Muting every include filter is rejected
        with self.assertRaises(ValueError):
            saved_views.ViewBody(name='All Paused', definition=saved_views.Definition(operation='source', source=saved_views.Source(enabled=False, scope='catalogue', language='en')))


if __name__ == '__main__':
    unittest.main()
