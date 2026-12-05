import unittest

from sqlalchemy import create_engine, func, literal, select

from services.card_categories import POKEMON_SUPERTYPE_VALUES, is_pokemon_category
from services.pokemon_api import infer_dex_ids_from_name, parse_card_for_db


class CardCategoryTests(unittest.TestCase):
    def test_collector_categories_and_legacy_commas_are_recognized_by_python_and_sql(self):
        # These labels occur in the supplied catalogue, including trailing commas
        # captured from pages that show multiple card-type links.
        categories = [
            "Pokémon", "Full Art Pokémon", "Pokémon-GX", "Pokémon V",
            "Trainer's Pokémon", "Pokémon VMAX", "Pokémon δ", "Pokémon ex (SV)",
            "Dark Pokémon", "Pokémon ex", "Galarian Pokémon", "Pokémon ex (ME)",
            "Alolan Pokémon", "Pokémon SP", "Rapid Strike Pokémon", "Pokémon-EX",
            "Single Strike Pokémon", "Pokémon VSTAR", "Shiny Pokémon", "Pokémon LV.X",
            "Hisuian Pokémon", "Ultra Beast", "Pokémon V-UNION", "Pokémon Prime",
            "Pokémon ☆", "Light Pokémon", "Shining Pokémon", "Pokémon ◇",
            "Pokémon LEGEND", "Fusion Strike Pokémon", "Crystal Pokémon", "Ancient Pokémon",
            "Radiant Pokémon", "Paldean Pokémon", "Pokémon BREAK", "Future Pokémon",
        ]
        engine = create_engine("sqlite:///:memory:")
        try:
            with engine.connect() as connection:
                for original in categories:
                    for category in (original, original + ",", original.replace("Pokémon", "Pokemon")):
                        with self.subTest(category=category):
                            self.assertTrue(is_pokemon_category(category))
                            self.assertTrue(connection.execute(select(func.lower(literal(category)).in_(POKEMON_SUPERTYPE_VALUES))).scalar())
                for category in ("Trainer", "Pokémon Tool", "Pokémon Tool,", "Item", "Supporter,", "Stadium", "Basic Energy", "Special Energy", "Unknown Pokémon Category"):
                    with self.subTest(category=category):
                        self.assertFalse(is_pokemon_category(category))
        finally:
            engine.dispose()
        self.assertTrue(is_pokemon_category("  Full   Art Pokémon,  "))
        self.assertTrue(is_pokemon_category(None, allow_missing=True))
        self.assertFalse(is_pokemon_category(None))

    def test_new_imports_use_pokemon_supertype_and_keep_source_category_as_a_subtype(self):
        for category in ("Full Art Pokémon", "Pokémon V,", "Ultra Beast", "Trainer's Pokémon"):
            with self.subTest(category=category):
                parsed = parse_card_for_db({
                    "id": "tcgc46128", "name": "Bulbasaur", "category": category,
                    "stage": "Basic", "dexId": [1],
                })
                self.assertEqual(parsed["supertype"], "Pokemon")
                self.assertEqual(parsed["dex_ids"], [1])
                self.assertEqual(parsed["pokedex_entry_ids"], ["1"])
                self.assertIn(category.rstrip(","), parsed["subtypes"])
        parsed = parse_card_for_db({"id": "tool", "name": "Bulbasaur", "category": "Pokémon Tool", "dexId": [1]})
        self.assertEqual(parsed["supertype"], "Pokémon Tool")
        self.assertEqual(parsed["pokedex_entry_ids"], [])

    def test_missing_published_dex_ids_use_only_known_form_and_promo_titles(self):
        examples = {
            "Origin Forme Palkia VSTAR": 484, "Origin Forme Dialga V": 483,
            "Ice Rider Calyrex V": 898, "Shadow Rider Calyrex VMAX": 898,
            "Castform (Sunny)": 351, "Castform (Rainy)": 351, "Castform (Snowy)": 351,
            "Special Delivery Charizard": 6, "Detective Pikachu": 25,
            "Special Delivery Pikachu": 25, "Special Delivery Bidoof": 399,
            "Pikachu on the Ball": 25, "Eevee on the Ball": 133,
            "Grookey on the Ball": 810, "Scorbunny on the Ball": 813,
            "Sobble on the Ball": 816, "Pokémon RUN Pikachu": 25,
        }
        for name, dex_id in examples.items():
            with self.subTest(name=name):
                self.assertEqual(infer_dex_ids_from_name({"name": name, "category": "Full Art Pokémon"}), [dex_id])
        for name in ("Ishihara-GX", "Doug Ferguson-GX", "Buried Fossil", "Pikachu's Summer Vacation", "Unknown Pikachu Card"):
            with self.subTest(name=name):
                self.assertIsNone(infer_dex_ids_from_name({"name": name, "category": "Pokémon-GX"}))
