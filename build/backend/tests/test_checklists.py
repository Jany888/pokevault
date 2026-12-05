import json
import unittest
from unittest.mock import patch

try:
    from sqlalchemy import create_engine
    from sqlalchemy.exc import IntegrityError
    from sqlalchemy.orm import sessionmaker

    from database import Base
    from fastapi import HTTPException, Response
    from models import Binder, BinderCard, Card, CardVariant, ChecklistEntry, Set, Setting, User
    from services.checklists import add_cards, card_payload, checklist_values, ensure_official_collection, freeze_official_variants, inclusion_status, list_summary, normalize_variant_name, serialize_entry
    from api.checklists import CardsAdd, CustomVariantCreate, EntryUpdate, add_list_cards, create_custom_variant, delete_entry, get_card_options, get_catalogue, get_collection_detail, get_collection_languages, get_collections, open_collection, update_entry

    DEPS_AVAILABLE = True
except ModuleNotFoundError:
    DEPS_AVAILABLE = False


@unittest.skipUnless(DEPS_AVAILABLE, "Backend dependencies are not installed")
class ChecklistTests(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine("sqlite:///:memory:")
        Base.metadata.create_all(self.engine)
        self.db = sessionmaker(bind=self.engine)()
        self.db.add(Setting(key="pricing_provider", value="legacy"))
        self.user = User(username="admin", hashed_password="x", role="admin", is_active=True)
        self.card = Card(id="card_en", name="Card", lang="en", set_id="set", variants_normal=True, variants_reverse=True, price_trend=4, price_trend_holo=9)
        freeze_official_variants(self.card)
        self.db.add_all([self.user, self.card])
        self.db.commit()

    def tearDown(self):
        self.db.close()
        self.engine.dispose()

    def test_list_summary_exposes_existing_creation_date_without_changing_data(self):
        binder = Binder(name="Dated Binder", user_id=self.user.id, binder_type="binder")
        self.db.add(binder)
        self.db.commit()
        self.assertEqual(list_summary(binder)["created_at"], binder.created_at.isoformat())
        binder.created_at = None
        self.assertIsNone(list_summary(binder)["created_at"])

    def test_proxy_labels_have_existing_printed_set_total_without_schema_changes(self):
        self.db.add(Set(id="set_en", tcg_set_id="set", name="Official Set", lang="en", printed_total=94, total=130))
        self.db.commit()
        payload = card_payload(self.card)
        self.assertEqual(payload["set_ref"]["printed_total"], 94)
        self.assertEqual(payload["set_ref"]["name"], "Official Set")
        self.assertEqual(self.db.query(Set).one().total, 130)

    def test_card_detail_exposes_saved_metadata_without_expanding_list_payloads(self):
        self.db.add(Set(id="set_en", tcg_set_id="set", name="Stellar Crown", lang="en", release_date="2024-09-13", series="Scarlet & Violet"))
        self.card.attacks = [{"name": "Vine Whip", "damage": "20", "cost": ["Grass"]}]
        self.card.abilities = [{"name": "Ability", "effect": "Complete rule text"}]
        self.card.retreat = 0
        self.card.regulation_mark = "H"
        self.db.commit()
        result = get_card_options(self.card.id, db=self.db, current_user=self.user)
        self.assertEqual(result["attacks"], self.card.attacks)
        self.assertEqual(result["abilities"][0]["effect"], "Complete rule text")
        self.assertEqual(result["retreat"], 0)
        self.assertEqual(result["regulation_mark"], "H")
        self.assertEqual(result["set_ref"]["release_date"], "2024-09-13")
        self.assertEqual(result["set_ref"]["series"], "Scarlet & Violet")
        self.assertNotIn("attacks", card_payload(self.card))

    def test_collection_languages_include_only_configured_downloads(self):
        self.db.add(Set(id="cached_de", tcg_set_id="cached", name="Cached German Set", lang="de"))
        self.db.commit()
        response = Response()
        self.assertEqual(get_collection_languages(response, self.db), {"languages": ["en"]})
        self.assertEqual(response.headers["Cache-Control"], "no-store")
        self.db.add(Setting(key="tcgdex_sync_languages", value="en,ja"))
        self.db.commit()
        self.assertEqual(get_collection_languages(Response(), self.db), {"languages": ["en", "ja"]})

    def test_opening_brief_card_loads_and_persists_official_variants(self):
        brief = Card(id="ex15-70_en", tcg_card_id="ex15-70", name="Brief Card", lang="en")
        self.db.add(brief)
        self.db.commit()
        detail = {
            "id": "ex15-70", "name": "Brief Card", "localId": "70",
            "variants_detailed": [
                {"type": "normal", "variantId": "normal", "pricing": {"cardmarket": {"trend": 2.5}}},
                {"type": "holo", "foil": "cosmos", "variantId": "cosmos"},
            ],
        }
        with patch("services.card_metadata.pokemon_api.get_card", return_value=detail) as fetch:
            with patch("services.card_metadata.apply_cross_language_fallbacks", side_effect=lambda db, parsed: parsed):
                result = get_card_options(brief.id, db=self.db, current_user=self.user)
                self.assertEqual(get_card_options(brief.id, db=self.db, current_user=self.user)["variants"], result["variants"])
        fetch.assert_called_once_with("ex15-70", lang="en")
        self.assertEqual([(option["name"], option["price"]) for option in result["variants"]], [("Normal", 2.5), ("Holo - Cosmos", None)])
        self.assertTrue(brief.official_variants_locked)

    def test_missing_upstream_detail_is_not_invented_or_refetched_immediately(self):
        brief = Card(id="absent_en", tcg_card_id="absent", name="Unavailable Card", lang="en")
        self.db.add(brief)
        self.db.commit()
        with patch("services.card_metadata.pokemon_api.get_card", return_value=None) as fetch:
            for attempt in range(2):
                self.assertEqual(get_card_options(brief.id, db=self.db, current_user=self.user)["variants"], [])
        fetch.assert_called_once_with("absent", lang="en")
        self.assertFalse(brief.official_variants_locked)

    def test_collection_search_is_restricted_to_the_selected_card_language(self):
        languages = ["en", "ja", "zh-cn", "zh-tw", "ko", "id"]
        self.db.add(Setting(key="tcgdex_sync_languages", value=",".join(languages)))
        for language in languages:
            self.db.add(Set(id=f"shared_{language}", tcg_set_id="shared", name="Shared Release", series="Test Series", lang=language))
            self.db.add(Card(id=f"shared-card_{language}", tcg_card_id="shared-card", name="Shared Printing", set_id="shared", lang=language, variants_normal=True))
        self.db.add(Set(id="other_en", tcg_set_id="other", name="English Only", lang="en"))
        self.db.commit()
        for language in languages:
            with self.subTest(language=language):
                result = get_collections(response=Response(), db=self.db, lang=language, q="Shared")
                self.assertEqual([item["id"] for item in result], [f"shared_{language}"])
                cards = get_catalogue(db=self.db, current_user=self.user, lang=language, q="Shared", page=1, page_size=24)
                self.assertEqual([card["id"] for card in cards["cards"]], [f"shared-card_{language}"])
        self.assertEqual(get_collections(response=Response(), db=self.db, lang="ja", q="English Only"), [])
        self.assertEqual(len(get_collections(response=Response(), db=self.db, q="Shared")), 6)
        with self.assertRaises(HTTPException) as exc:
            get_collections(response=Response(), db=self.db, lang="invalid")
        self.assertEqual(exc.exception.status_code, 422)

    def test_only_confirmed_variants_are_frozen(self):
        self.assertEqual([variant.name for variant in self.card.checklist_variants], ["Normal", "Reverse Holo"])
        self.card.variants_holo = True
        freeze_official_variants(self.card)
        self.assertEqual(len(self.card.checklist_variants), 2)

    def test_no_normal_variant_is_invented_for_unknown_printing(self):
        card = Card(id="unknown", name="Unknown")
        freeze_official_variants(card)
        self.assertEqual(card.checklist_variants, [])
        self.assertFalse(bool(card.official_variants_locked))

    def test_metadata_refresh_keeps_frozen_variants_but_updates_prices(self):
        from services.card_upsert import update_existing_card
        update_existing_card(self.card, {"variants_holo": True, "price_trend": 12})
        self.assertIsNone(self.card.variants_holo)
        self.assertEqual(self.card.price_trend, 12)
        self.assertEqual([variant.name for variant in self.card.checklist_variants], ["Normal", "Reverse Holo"])

    def test_sibling_language_fallback_does_not_confirm_a_native_variant(self):
        from services.card_upsert import update_existing_card
        card = Card(id="native_ja", name="Card", lang="ja", data_source_lang="en", variants_normal=True)
        freeze_official_variants(card)
        self.assertEqual(card.checklist_variants, [])
        update_existing_card(card, {"data_source_lang": None, "name": "Native Card"}, partial=True)
        self.assertIsNone(card.variants_normal)
        self.assertEqual(card.checklist_variants, [])
        update_existing_card(card, {"variants_holo": True, "variants_normal": False})
        self.assertEqual([variant.name for variant in card.checklist_variants], ["Holo"])

    def test_import_preserves_special_official_variants_and_exact_prices(self):
        from services.pokemon_api import parse_card_for_db
        from services.checklists import variant_options, variant_price
        payload = {
            "id": "special", "name": "Special", "category": "Pokemon", "dexId": [25],
            "variants": {"normal": True, "firstEdition": True, "wPromo": False},
            "variants_detailed": [
                {"type": "normal", "subtype": "unlimited", "variantId": "normal", "pricing": {"cardmarket": {"trend": 4}}},
                {"type": "normal", "subtype": "shadowless", "variantId": "shadowless", "pricing": {"cardmarket": {"trend": 50}}},
                {"type": "normal", "subtype": "shadowless", "stamp": ["1st-edition"], "variantId": "first"},
                {"type": "holo", "foil": "cosmos", "stamp": ["set-logo"], "variantId": "stamp"},
                {"type": "normal", "size": "jumbo", "variantId": "jumbo"},
            ],
        }
        card = Card(**parse_card_for_db(payload, lang="en"))
        freeze_official_variants(card)
        self.db.add(card)
        self.db.commit()
        self.assertEqual(len(card.checklist_variants), 5)
        self.assertTrue(all(not variant.is_custom for variant in card.checklist_variants))
        options = variant_options(card)
        self.assertEqual(len({option["key"] for option in options}), 5)
        self.assertIn("Holo - Cosmos - Set Logo", [option["name"] for option in options])
        self.assertEqual(variant_price(card.checklist_variants[0]), 4)
        self.assertEqual(variant_price(card.checklist_variants[1]), 50)
        self.assertIsNone(variant_price(card.checklist_variants[2]))
        with self.assertRaises(HTTPException):
            create_custom_variant(CustomVariantCreate(card_id=card.id, name=card.checklist_variants[0].name), db=self.db, current_user=self.user)

    def test_provider_identity_is_scoped_to_printing_and_prices_refresh_without_new_definitions(self):
        from services.card_upsert import update_existing_card
        from services.checklists import variant_price
        definition = {"type": "normal", "variantId": "shared-id", "pricing": {"cardmarket": {"trend": 5}}}
        first = Card(id="special_en", name="Special", lang="en", variants_detailed=[definition])
        second = Card(id="other_ja", name="Other", lang="ja", variants_detailed=[definition])
        freeze_official_variants(first)
        freeze_official_variants(second)
        self.db.add_all([first, second])
        self.db.commit()
        self.assertNotEqual(first.checklist_variants[0].id, second.checklist_variants[0].id)
        update_existing_card(first, {"variants_detailed": [
            {**definition, "pricing": {"cardmarket": {"trend": 12}}},
            {"type": "holo", "foil": "cosmos", "variantId": "new-id"},
        ]})
        self.assertEqual(len(first.checklist_variants), 1)
        self.assertEqual(variant_price(first.checklist_variants[0]), 12)
        self.assertEqual(variant_price(second.checklist_variants[0]), 5)
        update_existing_card(first, {"variants_detailed": [{**definition, "pricing": {"cardmarket": {"trend": 999}}}]}, metadata_only=True)
        self.assertEqual(variant_price(first.checklist_variants[0]), 12)

    def test_extra_official_flags_are_not_limited_to_four(self):
        from services.pokemon_api import parse_card_for_db
        card = Card(**parse_card_for_db({"id": "w-promo", "name": "W Promo", "variants": {"normal": False, "wPromo": True}}))
        freeze_official_variants(card)
        self.assertEqual([variant.name for variant in card.checklist_variants], ["W Promo"])
        self.assertFalse(card.checklist_variants[0].is_custom)

    def test_checklist_cards_are_included_in_routine_price_sync(self):
        from services.sync_service import _has_any_price, _price_sync_plan
        self.card.tcg_card_id = "card"
        binder = Binder(name="Tracked", user_id=self.user.id, binder_type="binder")
        self.db.add(binder)
        self.db.flush()
        add_cards(self.db, binder, self.user.id, [self.card.id])
        self.db.commit()
        plan = _price_sync_plan(self.db, force=True)
        self.assertIn(self.card.id, plan["ids"])
        special = Card(id="priced-only-in-variant_en", tcg_card_id="priced-only-in-variant", name="Special", lang="en", variants_detailed=[
            {"type": "holo", "foil": "cosmos", "variantId": "cosmos", "pricing": {"cardmarket": {"trend": 8}}},
        ])
        self.db.add(special)
        self.db.flush()
        add_cards(self.db, binder, self.user.id, [special.id])
        self.db.commit()
        self.assertTrue(_has_any_price(special))
        plan = _price_sync_plan(self.db)
        self.assertEqual(plan["selected_missing"], 0)
        self.assertIn(special.id, plan["ids"])

    def test_ownership_is_local_and_no_collection_item_is_required(self):
        first = Binder(name="First", user_id=self.user.id, binder_type="binder")
        second = Binder(name="Second", user_id=self.user.id, binder_type="binder")
        self.db.add_all([first, second])
        self.db.flush()
        variant = self.card.checklist_variants[0]
        self.db.add_all([
            ChecklistEntry(binder_id=first.id, variant_id=variant.id, required_quantity=1, owned_quantity=1),
            ChecklistEntry(binder_id=second.id, variant_id=variant.id, required_quantity=1, owned_quantity=0),
        ])
        self.db.commit()
        self.assertEqual([entry.owned_quantity for entry in self.db.query(ChecklistEntry).order_by(ChecklistEntry.id)], [1, 0])

    def test_duplicate_variant_in_one_list_is_rejected(self):
        binder = Binder(name="Binder", user_id=self.user.id)
        self.db.add(binder)
        self.db.flush()
        variant_id = self.card.checklist_variants[0].id
        self.db.add_all([
            ChecklistEntry(binder_id=binder.id, variant_id=variant_id),
            ChecklistEntry(binder_id=binder.id, variant_id=variant_id),
        ])
        with self.assertRaises(IntegrityError):
            self.db.commit()
        self.db.rollback()

    def test_new_variant_changes_inclusion_indicator_without_changing_ownership(self):
        self.assertEqual(inclusion_status(["normal"], ["normal"]), "complete")
        self.assertEqual(inclusion_status(["normal", "error"], ["normal"]), "partial")
        self.assertEqual(inclusion_status(["normal"], []), "none")
        self.assertEqual(normalize_variant_name("  Cosmos   Holo "), "cosmos holo")

    def test_bulk_add_defaults_to_all_variants_missing_and_repeated_add_preserves_owned(self):
        binder = Binder(name="Binder", user_id=self.user.id, binder_type="binder")
        self.db.add(binder)
        self.db.commit()
        result = add_list_cards(binder.id, CardsAdd(card_ids=[self.card.id]), db=self.db, current_user=self.user)
        self.assertEqual(result, {"added": 2, "skipped": 0})
        entries = self.db.query(ChecklistEntry).filter_by(binder_id=binder.id).order_by(ChecklistEntry.id).all()
        self.assertEqual([(entry.required_quantity, entry.owned_quantity) for entry in entries], [(1, 0), (1, 0)])
        update_entry(binder.id, entries[0].id, EntryUpdate(owned_quantity=1), db=self.db, current_user=self.user)
        repeated = add_list_cards(binder.id, CardsAdd(card_ids=[self.card.id]), db=self.db, current_user=self.user)
        self.assertEqual(repeated, {"added": 0, "skipped": 2})
        self.db.refresh(entries[0])
        self.assertEqual(entries[0].owned_quantity, 1)

    def test_explicit_copies_and_owned_quantities_are_local(self):
        binder = Binder(name="Binder", user_id=self.user.id, binder_type="binder")
        self.db.add(binder)
        self.db.flush()
        add_cards(self.db, binder, self.user.id, [self.card.id])
        self.db.commit()
        entry = binder.checklist_entries[0]
        update_entry(binder.id, entry.id, EntryUpdate(required_quantity=4, owned_quantity=2), db=self.db, current_user=self.user)
        self.db.refresh(entry)
        self.assertEqual((entry.required_quantity, entry.owned_quantity), (4, 2))
        result = update_entry(binder.id, entry.id, EntryUpdate(required_quantity=1), db=self.db, current_user=self.user)
        self.assertEqual((result['required_quantity'], result['owned_quantity']), (1, 2))

    def test_custom_variant_is_distinct_and_not_given_an_invented_price(self):
        custom = create_custom_variant(CustomVariantCreate(card_id=self.card.id, name="  Ink Error  "), db=self.db, current_user=self.user)
        self.assertTrue(custom["is_custom"])
        self.assertEqual(custom["name"], "Ink Error")
        self.assertIsNone(custom["price_override"])
        binder = Binder(name="Errors", user_id=self.user.id, binder_type="binder")
        self.db.add(binder)
        self.db.flush()
        add_cards(self.db, binder, self.user.id, [self.card.id], [{"key": "ink error", "owned_quantity": 1}])
        self.db.commit()
        summary = list_summary(binder)
        self.assertEqual(summary["owned_value"], 0)
        self.assertEqual(summary["unpriced_owned_quantity"], 1)

    def test_collection_duplicates_preserve_schema_and_count_each_variant_once_for_completion(self):
        self.db.add(Set(id="set_en", tcg_set_id="set", name="Official Set", lang="en"))
        self.db.commit()
        official = ensure_official_collection(self.db, self.user.id, "set_en")
        self.db.commit()
        normal = next(entry for entry in official.checklist_entries if entry.variant.name == "Normal")
        reverse = next(entry for entry in official.checklist_entries if entry.variant.name == "Reverse Holo")
        self.assertEqual(normal.required_quantity, 1)
        result = update_entry(official.id, normal.id, EntryUpdate(owned_quantity=2), db=self.db, current_user=self.user)
        self.assertEqual((normal.required_quantity, normal.owned_quantity), (2, 2))
        self.assertEqual((result["required_quantity"], result["owned_quantity"], result["missing_quantity"], result["owned"]), (1, 2, 0, True))
        summary = list_summary(official)
        self.assertEqual((summary["collected_quantity"], summary["required_quantity"], summary["owned_quantity"]), (1, 2, 2))
        self.assertEqual((summary["owned_value"], summary["missing_value"]), (8, 9))
        self.assertEqual(reverse.owned_quantity, 0)
        # Reopening and guest reads must preserve the actual duplicate quantity.
        opened = open_collection("set_en", db=self.db, current_user=self.user)
        guest = get_collection_detail("set_en", Response(), db=self.db)
        for detail in (opened, guest):
            entry = next(row for row in detail["entries"] if row["variant"] == "Normal")
            self.assertEqual((entry["owned_quantity"], entry["required_quantity"], entry["missing_quantity"]), (2, 1, 0))
        # Trading away a duplicate leaves the variant complete, then zero makes it missing.
        for quantity in (99, 1, 0):
            result = update_entry(official.id, normal.id, EntryUpdate(owned_quantity=quantity), db=self.db, current_user=self.user)
            self.db.refresh(normal)
            self.assertEqual((normal.required_quantity, normal.owned_quantity), (max(1, quantity), quantity))
            self.assertEqual(result["missing_quantity"], int(quantity == 0))
            self.assertEqual(result["owned"], quantity > 0)
            summary = list_summary(official)
            self.assertEqual(summary["collected_quantity"], int(quantity > 0))
            self.assertEqual(summary["owned_quantity"], quantity)
            self.assertGreaterEqual(summary["missing_value"], 0)

    def test_adding_collection_variants_accepts_extra_owned_copies_without_a_copy_target(self):
        self.db.add(Set(id="set_en", tcg_set_id="set", name="Official Set", lang="en"))
        official = Binder(name="Official Set", user_id=self.user.id, binder_type="collection", catalogue_set_id="set_en")
        self.db.add(official)
        self.db.commit()
        result = add_list_cards(official.id, CardsAdd(card_ids=[self.card.id], variants=[{"key": "normal", "owned_quantity": 3}]), db=self.db, current_user=self.user)
        self.assertEqual(result, {"added": 1, "skipped": 0})
        entry = official.checklist_entries[0]
        self.assertEqual((entry.required_quantity, entry.owned_quantity), (3, 3))
        payload = serialize_entry(entry)
        self.assertEqual((payload["required_quantity"], payload["owned_quantity"], payload["missing_value"]), (1, 3, 0))
        values = checklist_values(self.db, self.user.id)
        self.assertEqual((values["total_cards"], values["unique_cards"], values["collections_value"]), (3, 1, 12))
        repeated = add_list_cards(official.id, CardsAdd(card_ids=[self.card.id], variants=[{"key": "normal", "owned_quantity": 1}]), db=self.db, current_user=self.user)
        self.assertEqual(repeated, {"added": 0, "skipped": 1})
        self.assertEqual(entry.owned_quantity, 3)

    def test_decks_keep_their_copy_target_limits(self):
        for list_type in ("deck",):
            with self.subTest(list_type=list_type):
                binder = Binder(name=list_type, user_id=self.user.id, binder_type=list_type)
                self.db.add(binder)
                self.db.flush()
                add_cards(self.db, binder, self.user.id, [self.card.id])
                self.db.commit()
                entry = binder.checklist_entries[0]
                with self.assertRaises(HTTPException) as error:
                    update_entry(binder.id, entry.id, EntryUpdate(owned_quantity=2), db=self.db, current_user=self.user)
                self.assertEqual(error.exception.status_code, 422)
                self.assertEqual((entry.required_quantity, entry.owned_quantity), (1, 0))
                with self.assertRaises(HTTPException):
                    add_cards(self.db, binder, self.user.id, [self.card.id], [{"key": "normal", "owned_quantity": 2}])

    def test_official_collection_and_binder_are_independent_and_home_values_sum(self):
        self.db.add(Set(id="set_en", tcg_set_id="set", name="Official Set", lang="en"))
        self.db.commit()
        official = ensure_official_collection(self.db, self.user.id, "set_en")
        binder = Binder(name="Custom Binder", user_id=self.user.id, binder_type="binder")
        deck = Binder(name="Deck", user_id=self.user.id, binder_type="deck")
        self.db.add_all([binder, deck])
        self.db.flush()
        add_cards(self.db, binder, self.user.id, [self.card.id])
        add_cards(self.db, deck, self.user.id, [self.card.id])
        self.db.commit()
        official_normal = next(entry for entry in official.checklist_entries if entry.variant.name == "Normal")
        binder_normal = next(entry for entry in binder.checklist_entries if entry.variant.name == "Normal")
        deck_normal = next(entry for entry in deck.checklist_entries if entry.variant.name == "Normal")
        official_normal.owned_quantity = 1
        binder_normal.required_quantity = 2
        binder_normal.owned_quantity = 2
        deck_normal.owned_quantity = 1
        self.db.commit()
        values = checklist_values(self.db, self.user.id)
        self.assertEqual(values["collections_value"], 4)
        self.assertEqual(values["binders_value"], 8)
        self.assertEqual(values["decks_value"], 4)
        self.assertEqual(values["total_value"], 16)
        self.assertEqual(values["total_cards"], 4)
        self.assertEqual(values["unique_cards"], 1)
        self.assertEqual(values["total_lists"], 3)
        with self.assertRaises(HTTPException):
            delete_entry(official.id, official_normal.id, db=self.db, current_user=self.user)

    def test_reprint_manifests_keep_original_and_reprint_collections_available_with_independent_ownership(self):
        original = Set(id="set_en", tcg_set_id="set", name="Journey Together", lang="en")
        reprint = Set(id="prize_en", tcg_set_id="prize", name="Prize Pack", lang="en")
        self.card.set_id = "prize"  # Existing databases could be reassigned by a later import.
        self.db.add_all([original, reprint, Setting(key="sync_manifest:set_en", value=json.dumps([self.card.id]))])
        self.db.commit()
        guest = get_collection_detail("set_en", Response(), db=self.db)
        self.assertEqual({row["card"]["id"] for row in guest["entries"]}, {self.card.id})
        catalogue = get_catalogue(set_id="set_en", page=1, page_size=24, db=self.db, current_user=self.user)
        self.assertEqual([row["id"] for row in catalogue["cards"]], [self.card.id])
        journey = ensure_official_collection(self.db, self.user.id, original.id)
        prize = ensure_official_collection(self.db, self.user.id, reprint.id)
        self.db.commit()
        normal = next(entry for entry in journey.checklist_entries if entry.variant.name == "Normal")
        update_entry(journey.id, normal.id, EntryUpdate(owned_quantity=2), db=self.db, current_user=self.user)
        self.assertEqual([entry.owned_quantity for entry in prize.checklist_entries], [0, 0])
        # Once the primary expansion is corrected, the reprint remains available
        # from its manifest and cannot pull in unrelated languages or custom cards.
        self.card.set_id = "set"
        self.db.add(Setting(key="sync_manifest:prize_en", value=json.dumps([self.card.id, "outside_ja", "custom_en"])))
        self.db.add_all([
            Card(id="outside_ja", name="Other language", lang="ja", set_id="set", variants_normal=True),
            Card(id="custom_en", name="Custom", lang="en", set_id="set", is_custom=True),
        ])
        self.db.commit()
        guest = get_collection_detail("prize_en", Response(), db=self.db)
        self.assertEqual({row["card"]["id"] for row in guest["entries"]}, {self.card.id})
        self.assertEqual({row["owned_quantity"] for row in guest["entries"]}, {0})

    def test_unique_owned_variants_keep_languages_and_printings_distinct(self):
        self.db.add(Setting(key="tcgdex_sync_languages", value="en,ja"))
        japanese = Card(id="card_ja", tcg_card_id="card", name=self.card.name, lang="ja", set_id="set", variants_normal=True)
        different_printing = Card(id="different_en", name=self.card.name, lang="en", set_id="different", variants_normal=True)
        unowned = Card(id="unowned_en", name="Not owned", lang="en", variants_normal=True)
        for card in (japanese, different_printing, unowned):
            freeze_official_variants(card)
            self.db.add(card)
        binder = Binder(name="Binder", user_id=self.user.id, binder_type="binder")
        deck = Binder(name="Deck", user_id=self.user.id, binder_type="deck")
        self.db.add_all([binder, deck])
        self.db.flush()
        add_cards(self.db, binder, self.user.id, [self.card.id])
        add_cards(self.db, binder, self.user.id, [different_printing.id, unowned.id])
        add_cards(self.db, deck, self.user.id, [japanese.id])
        self.db.commit()
        for entry in binder.checklist_entries:
            if entry.variant.card_id == self.card.id:
                entry.required_quantity = 3
                entry.owned_quantity = 1 if entry.variant.name == "Normal" else 2
            elif entry.variant.card_id == different_printing.id:
                entry.owned_quantity = 1
        deck.checklist_entries[0].required_quantity = 3
        deck.checklist_entries[0].owned_quantity = 2
        self.db.commit()
        values = checklist_values(self.db, self.user.id)
        self.assertEqual(values["unique_cards"], 4)
        self.assertEqual(values["total_cards"], 6)

    def test_unique_variants_deduplicate_raw_and_graded_copies_of_the_same_finish(self):
        from services.checklists import _owned_variant_keys
        binder = Binder(name='Raw', binder_type='binder', user_id=self.user.id)
        graded = Binder(name='Slabs', binder_type='graded', user_id=self.user.id)
        self.db.add_all([binder, graded])
        self.db.flush()
        add_cards(self.db, binder, self.user.id, [self.card.id], [{'key': 'normal', 'owned_quantity': 1}])
        normal = next(row for row in self.card.checklist_variants if row.name == 'Normal')
        reverse = next(row for row in self.card.checklist_variants if row.name == 'Reverse Holo')
        for variant in (normal, reverse, reverse):
            slab = BinderCard(binder_id=graded.id, card_id=self.card.id, required_quantity=1)
            self.db.add(slab)
            self.db.flush()
            self.db.add(Setting(key=f'graded_card:{slab.id}', value=json.dumps({'variant_id': variant.id, 'variant': variant.name})))
        self.db.commit()
        self.assertEqual(_owned_variant_keys(self.db, [binder, graded]), {(self.card.id, 'normal'), (self.card.id, 'reverse holo')})
