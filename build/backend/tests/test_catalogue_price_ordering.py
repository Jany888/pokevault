import unittest
from unittest.mock import patch
from fastapi import Depends, FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, event
from sqlalchemy.orm import Session
from sqlalchemy.pool import StaticPool
from api.auth import require_admin_api_access
from api.checklists import router as checklist_router
from api.shopping_cart import router as cart_router
from database import Base, get_db
from models import Card, CardVariant, Set, Setting, User
from services.auth import create_access_token
from services.checklists import freeze_official_variants


def definitions(value, reverse=100):
    return [{'variantId': 'tcgc:363', 'label': 'Normal', 'type': 'normal', 'pricing': {'tcgplayer': {'unit': 'USD', 'marketPrice': value}}},
            {'variantId': 'tcgc:2', 'label': 'Reverse Holo', 'type': 'reverse', 'pricing': {'tcgplayer': {'unit': 'USD', 'marketPrice': reverse}}}]


class CataloguePriceOrderingTests(unittest.TestCase):
    def setUp(self):
        self.kick = patch('services.sync_jobs.kick'); self.kick.start(); self.addCleanup(self.kick.stop)
        self.engine = create_engine('sqlite://', connect_args={'check_same_thread': False}, poolclass=StaticPool)
        Base.metadata.create_all(self.engine); self.db = Session(self.engine)
        self.user = User(username='admin', role='admin', hashed_password='unused', is_active=True)
        self.db.add_all([self.user, Setting(key='currency', value='USD'), Setting(key='tcgdex_sync_languages', value='en,ja'),
            Set(id='set_en', tcg_set_id='set', name='Official Set', lang='en'), Set(id='set_ja', tcg_set_id='set', name='Japanese Set', lang='ja')])
        self.cards = []
        for key, name, lang, value, reverse, source in [('a_en','Alpha','en',5,100,'tcgc1'), ('b_en','Beta','en',1,None,'tcgc2'), ('c_en','Unknown','en',None,None,'tcgc3'), ('a_ja','Alpha JA','ja',None,None,'tcgc1'), ('b_ja','Beta JA','ja',2,None,'tcgc4')]:
            card = Card(id=key, name=name, lang=lang, set_id='set', tcg_card_id=source, is_custom=False, variants_detailed=definitions(value,reverse))
            freeze_official_variants(card); self.db.add(card); self.cards.append(card)
        self.db.commit()
        app = FastAPI(dependencies=[Depends(require_admin_api_access)])
        app.include_router(checklist_router, prefix='/api/checklists'); app.include_router(cart_router, prefix='/api/cart')
        app.dependency_overrides[get_db] = lambda: self.db
        self.client = TestClient(app)
        self.headers = {'Authorization': 'Bearer ' + create_access_token({'sub': str(self.user.id), 'role': 'admin'})}
        self.rates = patch('services.catalogue_prices.get_snapshot', return_value={}); self.rates.start()
        self.conversion = patch('services.catalogue_prices.conversion_rates', return_value={'bank_buy_rate':1,'bank_sell_rate':1,'provider':'Test','provider_date':None,'stale':False,'rate_label':'Test'}); self.conversion.start()

    def tearDown(self):
        self.conversion.stop(); self.rates.stop(); self.client.close(); self.db.close(); self.engine.dispose()

    def cards_at(self, sort, lang='en', guest=False, **params):
        response = self.client.get('/api/cart/catalogue' if guest else '/api/checklists/catalogue', headers={} if guest else self.headers,
            params={'sort':sort,'lang':lang,'page':1,'page_size':100,**params})
        self.assertEqual(response.status_code,200,response.text)
        rows = response.json()['cards']; return rows

    def test_order_is_global_before_paging_and_unknowns_are_last_both_directions(self):
        for guest in [False,True]:
            for sort, ids in [('price_asc',['b_en','a_en','c_en']),('price_desc',['a_en','b_en','c_en'])]:
                self.assertEqual([r['id'] for r in self.cards_at(sort,guest=guest)],ids)
                paged = [self.cards_at(sort,guest=guest,page=p,page_size=1)[0]['id'] for p in [1,2,3]]
                self.assertEqual(paged,ids)

    def test_preferred_fetched_source_and_manual_prices_are_used_before_paging_and_filtering(self):
        from services import pricecharting_prices as pc
        from services.catalogue_prices import manual_price_key
        card = self.cards[0]
        url = 'https://www.pricecharting.com/game/pokemon-base-set/ninetales-12'
        pc.write(self.db, pc.match_key(card.id, 'Normal'), {'url': url, 'status': 'matched'})
        pc.write(self.db, pc.PRODUCT_PREFIX + pc.digest(url), {'url': url, 'prices': {'Ungraded': '.5'}, 'checked_at': pc.now()})
        self.db.commit()
        self.assertEqual([row['id'] for row in self.cards_at('price_asc')], ['a_en', 'b_en', 'c_en'])
        self.assertEqual(self.cards_at('price_asc')[0]['variants'][0]['price_quote']['price_provider'], 'PriceCharting')
        self.db.add(Setting(key='preferred_price_source', value='tcgcollector')); self.db.commit()
        self.assertEqual([row['id'] for row in self.cards_at('price_asc')], ['b_en', 'a_en', 'c_en'])
        pc.write(self.db, manual_price_key(card.id, card.checklist_variants[0].normalized_name), {'amount': 10, 'currency': 'USD'}); self.db.commit()
        self.assertEqual([row['id'] for row in self.cards_at('price_desc')], ['a_en', 'b_en', 'c_en'])
        for guest in (True, False):
            from services.saved_views import Definition, resolve
            definition = Definition.model_validate({'source': {'scope': 'catalogue', 'language': 'en', 'min_price': '9', 'max_price': '11', 'price_currency': 'USD'}})
            result = resolve(self.db, definition, self.user, public=guest)['items']
            self.assertEqual([row['card_id'] for row in result], ['a_en'])

    def test_language_fallback_toggle_and_variant_minimum_match_displayed_prices(self):
        rows = self.cards_at('price_desc',lang='ja')
        self.assertEqual([r['id'] for r in rows],['a_ja','b_ja'])
        self.assertEqual(rows[0]['variants'][0]['price_quote']['fallback_language'],'en')
        self.db.add(Setting(key='cross_language_price_fallback',value='false')); self.db.commit()
        self.assertEqual([r['id'] for r in self.cards_at('price_desc',lang='ja')],['b_ja','a_ja'])
        self.assertEqual([r['id'] for r in self.cards_at('price_asc',q='Alpha')],['a_en'])

    def test_view_summary_uses_collector_fallback_settings_and_native_values(self):
        from services.saved_views import Definition, summary
        definition = Definition.model_validate({'operation': 'source', 'source': {'scope': 'catalogue', 'language': 'ja'}})
        data = summary(self.db, definition, self.user)
        self.assertEqual(data['card_count'], 4)
        self.assertEqual(data['priced_count'], 3)
        self.assertEqual(data['total_quote']['amount'], 107)
        self.assertTrue(data['total_quote']['includes_fallback'])
        if data['currency'] != 'EUR':
            self.assertTrue(data['total_quote']['eur_quote']['includes_fallback'])
        self.db.add(Setting(key='cross_language_price_fallback', value='false')); self.db.commit()
        data = summary(self.db, definition, self.user)
        self.assertEqual(data['priced_count'], 1)
        self.assertEqual(data['total_quote']['amount'], 2)
        self.assertFalse(data['total_quote']['includes_fallback'])

    def test_view_summary_includes_zero_custom_prices_only_for_admin_in_legacy_mode(self):
        from services.saved_views import Definition, summary
        self.db.add(Setting(key='pricing_provider', value='legacy'))
        self.db.add(CardVariant(card=self.cards[0], name='Ink Error', normalized_name='ink error', is_custom=True, price_override=0))
        self.db.commit()
        definition = Definition.model_validate({'operation': 'source', 'source': {'scope': 'catalogue', 'language': 'en', 'q': 'Alpha'}})
        admin = summary(self.db, definition, self.user)
        public = summary(self.db, definition, self.user, public=True)
        self.assertEqual(admin['card_count'], 3)
        self.assertEqual(public['card_count'], 2)
        self.assertEqual(admin['priced_count'], 3)
        self.assertEqual(admin['total_quote']['amount'], public['total_quote']['amount'])

    def test_custom_variant_prices_affect_admin_sorting_but_never_guest_sorting(self):
        self.db.add(CardVariant(card=self.cards[0],name='Ink Error',normalized_name='ink error',is_custom=True,price_override=0)); self.db.commit()
        self.assertEqual([r['id'] for r in self.cards_at('price_asc')],['a_en','b_en','c_en'])
        self.assertEqual([r['id'] for r in self.cards_at('price_asc',guest=True)],['b_en','a_en','c_en'])

    def test_official_set_scope_excludes_wc_variants_from_the_price_used_for_sorting(self):
        self.db.add(CardVariant(card=self.cards[0],name='WC Deck 2009 (Example)',normalized_name='wc deck 2009 (example)',is_custom=False,
            source_pricing={'tcgplayer':{'unit':'USD','marketPrice':0.01}})); self.db.commit()
        self.assertEqual([r['id'] for r in self.cards_at('price_asc')],['a_en','b_en','c_en'])
        self.assertEqual([r['id'] for r in self.cards_at('price_asc',set_id='set_en')],['b_en','a_en','c_en'])

    def test_legacy_provider_still_uses_the_selected_price_field(self):
        self.db.add(Setting(key='pricing_provider',value='legacy')); self.db.commit()
        for card, trend, low in [(self.cards[0],1,50),(self.cards[1],5,2)]:
            card.variants_detailed=None; card.price_trend=trend; card.price_low=low
            for variant in card.checklist_variants: variant.source_details=None; variant.source_pricing=None
        self.db.commit()
        self.assertEqual([r['id'] for r in self.cards_at('price_asc',price_field='price_trend')],['a_en','b_en','c_en'])
        self.assertEqual([r['id'] for r in self.cards_at('price_asc',price_field='price_low')],['b_en','a_en','c_en'])

    def test_price_sorting_loads_full_card_models_only_for_the_page(self):
        self.db.close(); self.db = Session(self.engine)
        loaded=[]; event.listen(self.db,'loaded_as_persistent',lambda db,obj:loaded.append(obj))
        rows=self.cards_at('price_desc',page_size=1)
        self.assertEqual(rows[0]['id'],'a_en')
        self.assertEqual([row.id for row in loaded if isinstance(row,Card)],['a_en'])

    def test_compact_projection_handles_null_stored_prices_and_native_legacy_fields(self):
        card=self.cards[1]; card.variants_detailed=None; card.variants_normal=True; card.price_tcg_normal_market=22
        for variant in card.checklist_variants: variant.source_details=None; variant.source_pricing=None
        self.db.commit()
        self.assertEqual([r['id'] for r in self.cards_at('price_desc')],['b_en','a_en','c_en'])


    def test_pricecharting_mode_orders_cached_guide_prices_and_not_old_raw_fields(self):
        from services import pricecharting_prices as pc
        for card, value in [(self.cards[0],80),(self.cards[1],900)]:
            for variant in card.checklist_variants:
                url='https://www.pricecharting.com/game/pokemon-test/' + card.id + '-' + variant.normalized_name.replace(' ','-')
                pc.write(self.db,pc.match_key(card.id,variant.name),{'status':'matched','validated':True,'url':url})
                pc.write(self.db,pc.PRODUCT_PREFIX+pc.digest(url),{'url':url,'prices':{'Ungraded':str(value)},'checked_at':pc.now()})
        self.db.commit()
        with patch.object(pc,'enabled',return_value=True):
            self.assertEqual([r['id'] for r in self.cards_at('price_desc')],['b_en','a_en','c_en'])

    def test_file_cache_invalidates_after_a_committed_price_change(self):
        import tempfile
        from pathlib import Path
        from services.sqlite_database import create_snapshot, create_sqlite_engine
        from api.checklists import get_catalogue
        self.db.execute(Card.__table__.insert(),[{'id':f'unknown{i}_en','name':'Unknown','lang':'en','set_id':'set'} for i in range(1100)])
        self.db.commit(); self.db.close()
        with tempfile.TemporaryDirectory() as directory:
            path=create_snapshot(self.engine,Path(directory)/'catalogue.sqlite3')
            engine=create_sqlite_engine('sqlite:///'+path.as_posix())
            try:
                with Session(engine) as db:
                    user=db.query(User).filter(User.role=='admin').one()
                    first=get_catalogue(db=db,current_user=user,lang='en',sort='price_asc',page=1,page_size=1)
                    self.assertEqual(first['cards'][0]['id'],'b_en')
                    card=db.get(Card,'a_en'); card.variants_detailed=definitions(0.01); db.commit()
                    second=get_catalogue(db=db,current_user=user,lang='en',sort='price_asc',page=1,page_size=1)
                    self.assertEqual(second['cards'][0]['id'],'a_en')
            finally: engine.dispose()
