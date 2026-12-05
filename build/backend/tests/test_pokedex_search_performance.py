import json
import unittest
from time import perf_counter
from unittest.mock import patch

from models import Binder, BinderCard, Card, Setting, UserSetting
from services import pokedex
from services.checklists import checklist_values
from services.pokedex_preferences import update_preference
import test_pokedex_checklists as fixtures
import test_manual_graded_prices as price_fixtures


class PokedexSearchPerformanceTests(unittest.TestCase):
    setUp = fixtures.ChecklistPokedexTests.setUp
    tearDown = fixtures.ChecklistPokedexTests.tearDown

    def test_name_and_number_search_skip_unrelated_preferred_card_pricing(self):
        for key, card in [('94', self.gengar), ('26', self.regional)]:
            self.db.add(UserSetting(user_id=self.user.id, key=f'pokedex:en:grouped:{key}',
                                    value=json.dumps({'preferred_card_id': card.id, 'owned': True})))
        self.db.commit()
        for search in ('Gengar', '94', '#094'):
            with self.subTest(search=search), patch.object(pokedex, 'serialize_preferred_card', wraps=pokedex.serialize_preferred_card) as serialize:
                result = pokedex.aggregate_pokedex(self.db, self.user.id, search=search)
            self.assertEqual([row['entry_id'] for row in result['entries']], ['94'])
            self.assertTrue(result['entries'][0]['owned'])
            self.assertEqual(result['summary']['owned'], 2)
            self.assertEqual(serialize.call_count, 1)
            self.assertEqual(serialize.call_args.args[0].id, self.gengar.id)

    def test_search_remains_under_one_second_with_large_bilingual_catalogue(self):
        # Warm immutable species/name catalogues before measuring database work.
        pokedex.aggregate_pokedex(self.db, self.user.id, search='Gengar')
        self.db.bulk_insert_mappings(Card, [dict(id=f'perf-{lang}-{index}', tcg_card_id=f'perf-{index}', name='Pikachu',
            lang=lang, set_id='set', dex_ids=[25], pokedex_entry_ids=['25'], supertype='Pokemon', is_custom=False)
            for lang in ('en', 'ja') for index in range(24000)])
        self.db.commit()
        for search in ('Gengar', '94'):
            started = perf_counter()
            result = pokedex.aggregate_pokedex(self.db, self.user.id, search=search)
            elapsed = perf_counter() - started
            self.assertEqual([row['entry_id'] for row in result['entries']], ['94'])
            self.assertLess(elapsed, 1.0, f'{search} search took {elapsed:.3f}s')

    def test_grouped_sql_aggregation_retains_legacy_invalid_ids_and_excludes_trainers(self):
        self.gengar.dex_ids = [0, None, 'bad']
        self.gengar.pokedex_entry_ids = ['94']
        self.owner_gengar.dex_ids = ['94', '94', 1026]
        self.db.get(Card, 'trainer_en').dex_ids = [94]
        self.db.commit()
        available = pokedex.available_pokedex_printings(self.db, self.user.id, language='en')
        self.assertEqual(available['94'], {'tcgc1', 'tcgc2'})

    def test_unpriced_pokedex_cards_warn_without_inflating_total_or_physical_counts(self):
        self.db.add(UserSetting(user_id=self.user.id, key='pokedex:en:grouped:94', value=json.dumps({'preferred_card_id': self.gengar.id, 'owned': False})))
        self.db.commit()
        before = checklist_values(self.db, self.user.id)
        self.assertEqual(before['pokedex_owned_cards'], 0)
        update_preference(self.db, self.user.id, '94', 'en', 'grouped', {'owned': True})
        self.db.add(UserSetting(user_id=self.user.id, key='pokedex:en:forms:94', value=json.dumps({'preferred_card_id': self.gengar.id, 'owned': True})))
        self.db.commit()
        after = checklist_values(self.db, self.user.id)
        self.assertEqual(after['pokedex_owned_cards'], 1)  # Same printing in both modes.
        self.assertIsNone(after['pokedex_value'])
        self.assertEqual(after['pokedex_unpriced_owned_quantity'], 1)
        self.assertEqual(after['total_value'], before['total_value'])
        self.assertEqual(after['unpriced_owned_quantity'], before['unpriced_owned_quantity'] + 1)
        self.assertEqual(after['total_cards'], before['total_cards'])
        self.assertEqual(checklist_values(self.db, self.user.id, public_only=True)['pokedex_owned_cards'], 0)


class PokedexValueTests(unittest.TestCase):
    setUp = price_fixtures.ManualGradedPriceTests.setUp
    tearDown = price_fixtures.ManualGradedPriceTests.tearDown
    slab = price_fixtures.ManualGradedPriceTests.slab

    def test_home_value_uses_preferred_price_currency_and_publication(self):
        self.slab()
        self.card.dex_ids = [38]
        self.db.commit()
        update_preference(self.db, self.owner.id, '38', 'en', 'grouped', {'preferred_card_id': self.card.id, 'owned': True})
        result = checklist_values(self.db, self.owner.id)
        self.assertEqual(result['pokedex_value'], 5)
        self.assertEqual(result['pokedex_value_quote']['eur_quote']['amount'], 4.5)
        self.assertEqual(result['pokedex_owned_cards'], 1)
        self.assertEqual(result['total_value'], 185)  # Graded portfolio plus owned preferred card.
        self.assertEqual(result['total_value_quote']['eur_quote']['amount'], 166.5)
        public = checklist_values(self.db, self.owner.id, public_only=True)
        self.assertEqual(public['pokedex_value'], 0)
        self.assertEqual(public['total_value'], 180)
        self.db.add(Setting(key='pokedex_is_public', value='true'))
        self.db.commit()
        self.assertEqual(checklist_values(self.db, self.owner.id, public_only=True)['pokedex_value'], 5)
        self.assertEqual(checklist_values(self.db, self.owner.id, public_only=True)['total_value'], 185)
        from services.portfolio_valuation import calculate_portfolio_valuation
        valuation = calculate_portfolio_valuation(self.db, self.owner.id)
        self.assertEqual(valuation.total_value, 166.5)  # Snapshot values are EUR.
        self.assertEqual(valuation.total_cards, 2)
        update_preference(self.db, self.owner.id, '38', 'en', 'grouped', {'owned': False})
        self.assertEqual(checklist_values(self.db, self.owner.id)['pokedex_value'], 0)
        self.assertEqual(checklist_values(self.db, self.owner.id)['total_value'], 180)

    def test_pokedex_only_portfolio_is_included_in_future_valuations(self):
        self.slab()
        for binder in self.db.query(Binder).all():
            self.db.delete(binder)
        self.db.commit()
        update_preference(self.db, self.owner.id, '38', 'en', 'grouped', {'preferred_card_id': self.card.id, 'owned': True})
        self.assertEqual(checklist_values(self.db, self.owner.id)['total_value'], 5)
        from services.portfolio_valuation import calculate_portfolio_valuation
        result = calculate_portfolio_valuation(self.db, self.owner.id)
        self.assertEqual(result.total_value, 4.5)
        self.assertEqual(result.total_cards, 0)

    def test_portfolio_aggregates_original_quotes_before_rounding_the_pokedex_subtotal(self):
        from services import pricecharting_prices as pc
        self.slab()
        self.db.query(BinderCard).first().required_quantity = 1
        pc.write(self.db, pc.PRODUCT_PREFIX + pc.digest(price_fixtures.URL), {'url': price_fixtures.URL,
                 'prices': {'Ungraded': '0.005', 'PSA 10': '0.005'}, 'checked_at': pc.now(), 'full_checked_at': pc.now()})
        self.db.commit()
        update_preference(self.db, self.owner.id, '38', 'en', 'grouped', {'preferred_card_id': self.card.id, 'owned': True})
        result = checklist_values(self.db, self.owner.id)
        self.assertEqual(result['graded_value'], .01)
        self.assertEqual(result['pokedex_value'], .01)
        self.assertEqual(result['total_value'], .01)
        self.assertEqual(result['total_value_quote']['eur_quote']['amount'], .01)
