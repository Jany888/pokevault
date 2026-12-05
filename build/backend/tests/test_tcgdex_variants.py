import unittest

from services.tcgdex_variants import detailed_variant_price, parse_detailed_variants, without_variant_prices


class DetailedVariantTests(unittest.TestCase):
    def test_metadata_only_payload_retains_identity_without_prices(self):
        payload = [{"type": "normal", "variantId": "normal", "thirdParty": {"cardmarket": 1}, "pricing": {"cardmarket": {"trend": 10}}}]
        stripped = without_variant_prices(payload)
        self.assertNotIn("pricing", stripped[0])
        self.assertEqual(stripped[0]["thirdParty"], {"cardmarket": 1})
        self.assertIn("pricing", payload[0])

    def test_special_printings_remain_distinct(self):
        rows = [
            {"variantId": "normal", "type": "normal", "subtype": "unlimited"},
            {"variantId": "shadowless", "type": "normal", "subtype": "shadowless"},
            {"variantId": "first", "type": "normal", "subtype": "shadowless", "stamp": ["1st-edition"]},
            {"variantId": "promo", "type": "holo", "foil": "cosmos", "stamp": ["burger-king"]},
            {"variantId": "jumbo", "type": "normal", "size": "jumbo"},
        ]
        parsed = parse_detailed_variants(rows)
        self.assertEqual(len({entry["key"] for entry in parsed}), 5)
        self.assertEqual(parsed[3]["name"], "Holo - Cosmos - Burger King")
        self.assertIn("First Edition", parsed[2]["name"])
        self.assertIn("Jumbo", parsed[4]["name"])

    def test_identity_does_not_change_with_price_or_stamp_order(self):
        first = {"type": "holo", "stamp": ["set-logo", "pokemon-day"], "pricing": {"cardmarket": {"trend": 2}}}
        second = {"type": "holo", "stamp": ["pokemon-day", "set-logo"], "pricing": {"cardmarket": {"trend": 7}}}
        self.assertEqual(parse_detailed_variants([first])[0]["key"], parse_detailed_variants([second])[0]["key"])

    def test_duplicate_provider_entry_is_not_added_twice(self):
        row = {"type": "normal", "variantId": "normal"}
        self.assertEqual(len(parse_detailed_variants([row, row])), 1)
        self.assertIsNone(parse_detailed_variants(None))
        self.assertEqual(parse_detailed_variants([None, {}, {"type": False}]), [])

    def test_exact_variant_price_does_not_borrow_a_different_printing(self):
        definition = {"type": "normal", "subtype": "shadowless"}
        self.assertEqual(detailed_variant_price(definition, {"cardmarket": {"unit": "EUR", "trend": 50}}), 50)
        self.assertIsNone(detailed_variant_price(definition, None))
        self.assertIsNone(detailed_variant_price(definition, {"tcgplayer": {"normal": {"marketPrice": 90}}}))
        self.assertIsNone(detailed_variant_price(definition, {"cardmarket": {"trend": float("inf")}}))

    def test_reverse_uses_its_foil_price_and_keeps_marketplace_ids(self):
        parsed = parse_detailed_variants([{
            "type": "reverse", "variantId": "reverse", "thirdParty": {"cardmarket": 123},
            "pricing": {"cardmarket": {"trend": 1, "trend-holo": 5}},
        }])[0]
        self.assertEqual(parsed["definition"]["thirdParty"]["cardmarket"], 123)
        self.assertEqual(detailed_variant_price(parsed["definition"], parsed["pricing"]), 5)