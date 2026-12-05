import unittest
import tempfile
import shutil
from io import BytesIO
from pathlib import Path
from unittest.mock import patch

from PIL import Image

from fastapi import Depends, FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from api.auth import require_admin_api_access
from api.cards import router as cards_router
from api.checklists import router as checklists_router
from api.pokedex import router as pokedex_router
from database import Base, get_db
from models import Binder, Card, ChecklistEntry, CollectionItem, Set, Setting, User, UserSetting
from services.auth import create_access_token
from services.checklists import freeze_official_variants


class ChecklistPokedexTests(unittest.TestCase):
    def setUp(self):
        enrichment = patch("api.cards._schedule_search_page_metadata_enrichment")
        enrichment.start()
        self.addCleanup(enrichment.stop)
        self.engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
        Base.metadata.create_all(self.engine)
        self.db = sessionmaker(bind=self.engine)()
        self.user = User(username="admin", hashed_password="x", role="admin", is_active=True)
        self.other = User(username="other", hashed_password="x", role="trainer", is_active=True)
        self.language_setting = Setting(key="tcgdex_sync_languages", value="en,ja")
        self.db.add_all([
            self.user, self.other, self.language_setting,
            Set(id="set_en", tcg_set_id="set", name="English Set", lang="en", release_date="2026-01-01"),
            Set(id="set_ja", tcg_set_id="set", name="Japanese Set", lang="ja", release_date="2025-01-01"),
        ])
        self.gengar = Card(id="tcgc1_en", tcg_card_id="tcgc1", name="Gengar", number="001", set_id="set", lang="en",
                           is_custom=False, variants_normal=True, variants_holo=True)
        self.owner_gengar = Card(id="tcgc2_en", tcg_card_id="tcgc2", name="Sabrina's Gengar", number="002", set_id="set", lang="en",
                                 is_custom=False, supertype="Pokemon", dex_ids=[], pokedex_entry_ids=[], variants_normal=True)
        self.japanese = Card(id="tcgc1_ja", tcg_card_id="tcgc1", name="Gengar", number="001", set_id="set", lang="ja",
                             is_custom=False, variants_normal=True)
        self.regional = Card(id="tcgc3_en", tcg_card_id="tcgc3", name="Alolan Raichu GX", number="003", set_id="set", lang="en",
                             is_custom=False, variants_normal=True)
        self.mixed = Card(id="tcgc4_en", tcg_card_id="tcgc4", name="Pikachu & Zekrom GX", number="004", set_id="set", lang="en",
                          is_custom=False, variants_normal=True)
        for card in (self.gengar, self.owner_gengar, self.japanese, self.regional, self.mixed):
            freeze_official_variants(card)
            self.db.add(card)
        self.db.add_all([
            Card(id="trainer_en", name="Gengar", supertype="Trainer", set_id="set", lang="en", is_custom=False),
            Card(id="unknown_en", name="Unrecognized Pokémon", supertype="Pokemon", set_id="set", lang="en", is_custom=False),
        ])
        self.db.commit()
        self.headers = {"Authorization": "Bearer " + create_access_token({"sub": str(self.user.id), "role": "admin"})}
        app = FastAPI(dependencies=[Depends(require_admin_api_access)])
        app.include_router(cards_router, prefix="/api/cards")
        app.include_router(checklists_router, prefix="/api/checklists")
        app.include_router(pokedex_router, prefix="/api/pokedex")
        app.dependency_overrides[get_db] = lambda: self.db
        self.client = TestClient(app)

    def tearDown(self):
        self.client.close()
        self.db.close()
        self.engine.dispose()

    def get(self, path, **params):
        response = self.client.get(path, params=params, headers=self.headers)
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def test_cold_pokedex_loads_with_an_empty_mounted_runtime_data_directory(self):
        from services import pokedex, pokemon_api

        source = pokedex._catalogue_path()
        with tempfile.TemporaryDirectory() as directory:
            app_root = Path(directory)
            (app_root / 'data').mkdir()
            (app_root / 'static').mkdir()
            shutil.copyfile(source, app_root / 'static' / 'pokedex.json')
            pokedex.load_pokedex.cache_clear()
            pokemon_api._pokedex_name_index.cache_clear()
            try:
                with patch.object(pokedex, '__file__', str(app_root / 'services' / 'pokedex.py')):
                    for language in ('en', 'ja'):
                        for mode in ('grouped', 'forms'):
                            overview = self.get('/api/pokedex', lang=language, mode=mode)
                            self.assertGreaterEqual(overview['summary']['total'], 1025)
                            gengar = next(row for row in overview['entries'] if row['entry_id'] == '94')
                            self.assertGreater(gengar['available_printings'], 0)
                        self.assertEqual(self.get('/api/pokedex/94', lang=language)['dex_id'], 94)
                    self.db.add(Setting(key='pokedex_is_public', value='true'))
                    self.db.commit()
                    public = self.client.get('/api/pokedex', params={'lang': 'en'})
                    self.assertEqual(public.status_code, 200, public.text)
                    self.assertEqual(len(public.json()['entries']), 1025)
                    self.assertEqual(list((app_root / 'data').iterdir()), [])
            finally:
                pokedex.load_pokedex.cache_clear()
                pokemon_api._pokedex_name_index.cache_clear()

    def test_cached_pokemon_images_load_without_a_bearer_header(self):
        # Browser <img> requests do not carry the API client's Authorization header.
        # Exercise the same global authentication dependency as the production app.
        from services import pokedex_images
        from services.pokedex_forms import get_entry
        stream = BytesIO()
        Image.new("RGB", (8, 8), "green").save(stream, format="PNG")
        data = stream.getvalue()
        with tempfile.TemporaryDirectory() as directory, \
             patch.object(pokedex_images, "CACHE_ROOT", Path(directory)), \
             patch("api.pokedex.fetch_image") as fetch:
            for kind, entry_id in [("artwork", "1"), ("sprites", "94"), ("artwork", "6:mega-x")]:
                image_id = int(get_entry(entry_id)["image_id"] or get_entry(entry_id)["dex_id"])
                path = pokedex_images.cache_path(kind, image_id)
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(data)
                with self.subTest(kind=kind, entry_id=entry_id):
                    response = self.client.get(f"/api/pokedex/images/{kind}/{entry_id}.png")
                    self.assertEqual(response.status_code, 200, response.text)
                    self.assertEqual(response.headers["content-type"], "image/png")
                    self.assertEqual(response.content, data)
            fetch.assert_not_called()

    def test_public_artwork_does_not_expose_private_pokedex_data_or_writes(self):
        for method, path, kwargs in [
            ("GET", "/api/pokedex", {"params": {"lang": "en"}}),
            ("GET", "/api/pokedex/94", {"params": {"lang": "en"}}),
            ("PUT", "/api/pokedex/94", {"params": {"lang": "en"}, "json": {"owned": True}}),
        ]:
            with self.subTest(method=method, path=path):
                self.assertEqual(self.client.request(method, path, **kwargs).status_code, 404 if method == 'GET' else 401)
        with patch("api.pokedex.fetch_image") as fetch:
            for entry_id in ("0", "1026", "not-a-pokemon", "6:unknown"):
                with self.subTest(entry_id=entry_id):
                    self.assertEqual(self.client.get(f"/api/pokedex/images/artwork/{entry_id}.png").status_code, 404)
            fetch.assert_not_called()

    def test_japanese_added_after_english_backfill_is_visible_in_all_pokedex_views_without_reimport(self):
        from services.pokedex_backfill import COMPLETED_SETTING_KEY, REVISION_SETTING_KEY, CURRENT_BACKFILL_REVISION
        self.db.add_all([Setting(key=COMPLETED_SETTING_KEY, value="true"), Setting(key=REVISION_SETTING_KEY, value=CURRENT_BACKFILL_REVISION)])
        examples = [("mask", "Wellspring Mask Ogerpon ex", 1017), ("surf", "Surfing Pikachu", 25),
                    ("letter", "Unown [J]", 201), ("sp", "Garchomp C", 445)]
        cards = []
        for key, name, _dex in examples:
            card = Card(id=f"{key}_ja", tcg_card_id=key, set_id="set", name=name, lang="ja", is_custom=False, variants_normal=True)
            freeze_official_variants(card)
            self.db.add(card)
            cards.append(card)
        self.db.commit()
        for card, (_, _name, dex_id) in zip(cards, examples):
            with self.subTest(card=card.id):
                overview = self.get("/api/pokedex", lang="ja", search=str(dex_id))
                self.assertEqual(overview["entries"][0]["available_printings"], 1)
                detail = self.get(f"/api/pokedex/{dex_id}", lang="ja")
                self.assertEqual(detail["available_printings"], 1)
                search = self.get("/api/cards/search", dex_id=dex_id, lang="ja", page_size=100)
                self.assertEqual([row["id"] for row in search["data"]], [card.id])
                form_search = self.get("/api/cards/search", pokedex_entry_id=str(dex_id), lang="ja", page_size=100)
                self.assertEqual([row["id"] for row in form_search["data"]], [card.id])
                chosen = self.client.put(f"/api/pokedex/{dex_id}", params={"lang": "ja"}, json={"preferred_card_id": card.id}, headers=self.headers)
                self.assertEqual(chosen.status_code, 200, chosen.text)
                self.assertIsNone(card.dex_ids)
                self.assertIsNone(card.pokedex_entry_ids)

    def test_existing_japanese_sp_rows_with_empty_form_mappings_remain_selectable_without_rewriting_them(self):
        card = Card(id="tcgc67025_ja", tcg_card_id="tcgc67025", set_id="set", name="Spiky-eared Pichu", lang="ja",
                    is_custom=False, supertype="Pokémon SP", dex_ids=[172], pokedex_entry_ids=[], variants_normal=True)
        self.db.add(card)
        self.db.commit()
        for mode in ("grouped", "forms"):
            detail = self.get("/api/pokedex/172", lang="ja", mode=mode)
            self.assertEqual(detail["available_printings"], 1)
            search = self.get("/api/cards/search", lang="ja", **({"dex_id": 172} if mode == "grouped" else {"pokedex_entry_id": "172"}))
            self.assertEqual([row["id"] for row in search["data"]], [card.id])
        self.assertEqual(card.supertype, "Pokémon SP")
        self.assertEqual(card.pokedex_entry_ids, [])

    def test_existing_full_art_bulbasaur_is_visible_owned_and_selectable_in_each_language_without_reimport(self):
        for language in ("en", "ja"):
            card = Card(id=f"tcgc46128_{language}", tcg_card_id="tcgc46128", name="Bulbasaur", number="143",
                        lang=language, set_id="set", is_custom=False, supertype="Full Art Pokémon",
                        dex_ids=[1] if language == "en" else [], pokedex_entry_ids=[], variants_normal=True)
            freeze_official_variants(card)
            self.db.add(card)
            self.db.commit()
            self.track(card, owned=1, required=2)
            for mode in ("grouped", "forms"):
                with self.subTest(language=language, mode=mode):
                    overview = self.get("/api/pokedex", lang=language, mode=mode, search="1")
                    entry = next(row for row in overview["entries"] if row["entry_id"] == "1")
                    self.assertEqual(entry["available_printings"], 1)
                    self.assertEqual(entry["owned_cards"], 1)
                    detail = self.get("/api/pokedex/1", lang=language, mode=mode)
                    self.assertEqual(detail["available_printings"], 1)
                    search = self.get("/api/cards/search", lang=language, **({"dex_id": 1} if mode == "grouped" else {"pokedex_entry_id": "1"}))
                    self.assertEqual([row["id"] for row in search["data"]], [card.id])
                    chosen = self.client.put("/api/pokedex/1", params={"lang": language, "mode": mode}, json={"preferred_card_id": card.id}, headers=self.headers)
                    self.assertEqual(chosen.status_code, 200, chosen.text)
                    self.assertEqual(chosen.json()["preferred_card_id"], card.id)
            self.assertEqual(card.supertype, "Full Art Pokémon")
            self.assertEqual(card.dex_ids, [1] if language == "en" else [])
            self.assertEqual(card.pokedex_entry_ids, [])

    def test_legacy_special_printings_are_available_but_pokemon_tools_stay_out_of_the_pokedex(self):
        for index, (name, category, dex_ids) in enumerate([
            ("Bulbasaur", "Full Art Pokémon", [1]), ("Pikachu VMAX", "Pokémon VMAX,", []),
            ("Nihilego", "Ultra Beast", [793]), ("Gengar", "Trainer's Pokémon", [94]),
            ("Charizard", "Pokémon δ", [6]),
        ]):
            card = Card(id=f"special{index}_en", tcg_card_id=f"special{index}", name=name, supertype=category,
                        set_id="set", lang="en", is_custom=False, dex_ids=dex_ids, pokedex_entry_ids=[])
            self.db.add(card)
        self.db.add(Card(id="tool_bulbasaur_en", name="Bulbasaur", supertype="Pokémon Tool", set_id="set", lang="en", dex_ids=[1], pokedex_entry_ids=["1"], is_custom=False))
        self.db.commit()
        for index, dex_id in enumerate((1, 25, 793, 94, 6)):
            with self.subTest(dex_id=dex_id):
                for param in ({"dex_id": dex_id}, {"pokedex_entry_id": str(dex_id)}):
                    results = self.get("/api/cards/search", lang="en", **param)["data"]
                    self.assertIn(f"special{index}_en", {row["id"] for row in results})
                    self.assertNotIn("tool_bulbasaur_en", {row["id"] for row in results})

    def entry(self, entry_id="94", mode="grouped"):
        rows = self.get("/api/pokedex", lang="all", mode=mode)["entries"]
        return next(row for row in rows if row["entry_id"] == entry_id)

    def track(self, card, kind="binder", owned=1, required=3, user=None, variant=0):
        binder = Binder(name="Tracked", binder_type=kind, user_id=(user or self.user).id)
        row = ChecklistEntry(variant=card.checklist_variants[variant], required_quantity=required, owned_quantity=owned)
        binder.checklist_entries.append(row)
        self.db.add(binder)
        self.db.commit()
        return binder, row

    def search(self, **params):
        return self.get("/api/cards/search", lang="all", **params)["data"]

    def test_all_brief_and_previously_unmapped_printings_match_in_overview_and_search(self):
        self.assertEqual(self.entry()["available_printings"], 2)
        self.assertEqual({card["id"] for card in self.search(dex_id=94)}, {self.gengar.id, self.owner_gengar.id, self.japanese.id})
        self.assertEqual(self.get("/api/pokedex/94", lang="all")["available_printings"], 2)

    def test_checklist_quantity_changes_update_inventory_without_completing_pokedex(self):
        binder, row = self.track(self.gengar, owned=0)
        self.assertFalse(self.entry()["owned"])
        for quantity in (2, 0):
            response = self.client.put(f"/api/checklists/lists/{binder.id}/entries/{row.id}",
                                       json={"owned_quantity": quantity}, headers=self.headers)
            self.assertEqual(response.status_code, 200, response.text)
            entry = self.entry()
            self.assertEqual((entry["owned"], entry["owned_cards"]), (False, quantity))
            card = next(card for card in self.search(dex_id=94) if card["id"] == self.gengar.id)
            self.assertEqual((card["owned"], card["owned_quantity"]), (quantity > 0, quantity))

    def test_all_owned_variants_and_list_types_count_without_inflating_printings(self):
        self.track(self.gengar, "collection", owned=1)
        self.track(self.gengar, "binder", owned=2, variant=1)
        self.track(self.gengar, "deck", owned=3)
        self.track(self.gengar, "binder", owned=3, user=self.other)
        self.assertEqual(self.entry()["owned_cards"], 6)
        self.assertEqual(self.entry()["available_printings"], 2)
        card = next(card for card in self.search(dex_id=94) if card["id"] == self.gengar.id)
        self.assertEqual(card["owned_quantity"], 6)
        self.assertEqual({variant["variant"] for variant in card["owned_variants"]}, {"Normal", "Holo"})

    def test_missing_and_other_users_checklists_do_not_count_as_owned(self):
        self.track(self.gengar, "deck", owned=0)
        self.track(self.gengar, "binder", owned=3, user=self.other)
        self.assertFalse(self.entry()["owned"])

    def test_current_checklists_take_precedence_without_duplicating_legacy_inventory(self):
        self.db.add(CollectionItem(user_id=self.user.id, card_id=self.gengar.id, variant="Normal", quantity=20))
        self.db.commit()
        self.assertEqual(self.entry()["owned_cards"], 20)
        self.track(self.gengar, owned=1)
        self.assertEqual(self.entry()["owned_cards"], 1)
        self.assertEqual(next(card for card in self.search(dex_id=94) if card["id"] == self.gengar.id)["owned_quantity"], 1)

    def test_zero_in_current_checklist_overrides_old_inventory(self):
        self.db.add(CollectionItem(user_id=self.user.id, card_id=self.gengar.id, quantity=20))
        self.track(self.gengar, owned=0)
        self.assertFalse(self.entry()["owned"])

    def test_forms_and_multispecies_brief_cards_use_the_same_resolver(self):
        self.track(self.regional)
        self.track(self.mixed, owned=2)
        self.assertFalse(self.entry("26:alola", "forms")["owned"])
        self.assertEqual(self.entry("26:alola", "forms")["owned_cards"], 1)
        self.assertFalse(self.entry("26", "forms")["owned"])
        self.assertEqual([card["id"] for card in self.search(pokedex_entry_id="26:alola")], [self.regional.id])
        for dex_id in (25, 644):
            self.assertEqual(self.entry(str(dex_id))["owned_cards"], 2)
            self.assertEqual([card["id"] for card in self.search(dex_id=dex_id)], [self.mixed.id])

    def test_checklists_keep_tracked_languages_visible_after_settings_change(self):
        self.language_setting.value = "en"
        self.track(self.japanese, owned=2)
        self.assertEqual(self.entry()["owned_cards"], 2)
        self.assertIn(self.japanese.id, {card["id"] for card in self.search(dex_id=94)})

    def test_matching_is_local_and_does_not_modify_existing_database_rows(self):
        self.track(self.gengar)
        def state():
            return [self.db.execute(text(f"SELECT * FROM {table} ORDER BY 1")).all()
                    for table in ("sqlite_master", "cards", "binders", "card_variants", "checklist_entries", "collection")]
        before = state()
        with patch("services.pokemon_api.get_card", side_effect=AssertionError("No upstream call expected")):
            self.entry()
            self.search(dex_id=94)
        self.assertEqual(state(), before)

    def language_entry(self, language, entry_id="94", mode="grouped"):
        return self.get(f"/api/pokedex/{entry_id}", lang=language, mode=mode)

    def preference(self, language, updates, entry_id="94", mode="grouped"):
        response = self.client.put(f"/api/pokedex/{entry_id}", params={"lang": language, "mode": mode}, json=updates, headers=self.headers)
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def test_completion_is_separate_for_each_card_language(self):
        self.track(self.japanese, owned=2)
        self.assertFalse(self.language_entry("en")["owned"])
        self.assertEqual(self.language_entry("ja")["owned_cards"], 2)
        self.assertFalse(self.language_entry("ja")["owned"])
        self.preference('ja', {'preferred_card_id': self.japanese.id, 'owned': True})
        for language, expected in (("en", 0), ("ja", 1)):
            overview = self.get("/api/pokedex", lang=language)
            self.assertEqual(overview["summary"]["owned"], expected)
            self.assertEqual(overview["summary"]["language"], language)

    def test_preferred_card_and_owned_mark_are_independent_by_language(self):
        english = self.preference("en", {"preferred_card_id": self.owner_gengar.id, "owned": True})
        self.assertTrue(english["owned"])
        self.assertEqual(english["preferred_card"]["id"], self.owner_gengar.id)
        self.assertFalse(self.language_entry("ja")["owned"])
        self.preference("ja", {"preferred_card_id": self.japanese.id, "owned": False})
        self.db.expire_all()
        self.assertTrue(self.language_entry("en")["owned"])
        self.assertFalse(self.language_entry("ja")["owned"])
        self.assertEqual(self.language_entry("ja")["preferred_card_id"], self.japanese.id)

    def test_preferred_target_controls_completion_and_changing_it_resets_manual_ownership(self):
        self.track(self.gengar, owned=2)
        self.assertFalse(self.language_entry("en")["owned"])
        selected = self.preference("en", {"preferred_card_id": self.owner_gengar.id})
        self.assertFalse(selected["owned"])
        self.preference("en", {"owned": True})
        self.assertTrue(self.language_entry("en")["owned"])
        other = self.preference("en", {"preferred_card_id": self.gengar.id})
        self.assertIsNone(other["ownership_override"])
        self.assertFalse(other['owned'])
        self.assertEqual(other["owned_cards"], 2)
        self.preference("en", {"owned": False})
        self.assertFalse(self.language_entry("en")["owned"])
        cleared = self.preference("en", {"preferred_card_id": None})
        self.assertIsNone(cleared["preferred_card_id"])
        self.assertEqual(cleared["owned_cards"], 2)
        self.assertFalse(cleared['owned'])

    def test_completion_requires_preferred_card_and_explicit_mark_for_flags_filters_and_summary(self):
        self.track(self.gengar, owned=2)
        entry = self.language_entry('en')
        self.assertEqual((entry['owned'], entry['owned_cards'], entry['preferred_card']), (False, 2, None))
        selected = self.preference('en', {'preferred_card_id': self.gengar.id})
        self.assertFalse(selected['owned'])
        self.assertIsNone(selected['ownership_override'])
        self.assertEqual(self.get('/api/pokedex', lang='en', status='owned', search='94')['entries'], [])
        self.assertEqual(self.get('/api/pokedex', lang='en')['summary']['owned'], 0)
        completed = self.preference('en', {'owned': True})
        self.assertTrue(completed['owned'])
        owned = self.get('/api/pokedex', lang='en', status='owned')
        self.assertEqual([row['entry_id'] for row in owned['entries']], ['94'])
        self.assertEqual(owned['summary']['owned'], 1)
        self.assertEqual(self.get('/api/pokedex', lang='en', status='missing', search='94')['entries'], [])
        self.preference('en', {'owned': False})
        self.assertFalse(self.language_entry('en')['owned'])
        self.preference('en', {'owned': True})
        self.preference('en', {'preferred_card_id': None})
        self.assertFalse(self.language_entry('en')['owned'])
        self.assertEqual(self.get('/api/pokedex', lang='en')['summary']['owned'], 0)
        self.assertEqual(self.entry()['owned_cards'], 2)  # Inventory has not changed.

    def test_manual_pokedex_ownership_does_not_change_checklists_or_schema(self):
        _, row = self.track(self.gengar, owned=2)
        def state():
            return [self.db.execute(text(f"SELECT * FROM {table} ORDER BY 1")).all()
                    for table in ("sqlite_master", "cards", "binders", "card_variants", "checklist_entries", "collection")]
        before = state()
        self.preference("en", {"preferred_card_id": self.gengar.id, "owned": False})
        self.assertEqual(state(), before)
        self.db.refresh(row)
        self.assertEqual(row.owned_quantity, 2)
        self.assertTrue(next(card for card in self.search(dex_id=94) if card["id"] == self.gengar.id)["owned"])

    def test_preferences_reject_other_languages_species_hidden_cards_and_all_languages(self):
        for language, updates in [
            ("en", {"preferred_card_id": self.japanese.id}),
            ("en", {"preferred_card_id": self.regional.id}),
            ("en", {"preferred_card_id": "trainer_en"}),
            ("en", {"preferred_card_id": "nonexistent"}),
            ("all", {"preferred_card_id": self.gengar.id}),
            ("en", {"owned": True}),
        ]:
            with self.subTest(language=language, updates=updates):
                response = self.client.put("/api/pokedex/94", params={"lang": language}, json=updates, headers=self.headers)
                self.assertEqual(response.status_code, 422, response.text)
        self.assertEqual(self.db.query(UserSetting).count(), 0)

    def test_grouped_and_separate_form_targets_are_independent(self):
        self.preference("en", {"preferred_card_id": self.regional.id, "owned": True}, entry_id="26")
        form = self.language_entry("en", entry_id="26:alola", mode="forms")
        self.assertFalse(form["owned"])
        self.assertIsNone(form["preferred_card_id"])
        self.preference("en", {"preferred_card_id": self.regional.id, "owned": True}, entry_id="26:alola", mode="forms")
        self.assertTrue(self.language_entry("en", entry_id="26:alola", mode="forms")["owned"])
        rejected = self.client.put("/api/pokedex/26", params={"lang": "en", "mode": "forms"},
                                   json={"preferred_card_id": self.regional.id}, headers=self.headers)
        self.assertEqual(rejected.status_code, 422)

    def test_pokedex_preferences_are_private_and_writes_require_admin_login(self):
        self.db.add(UserSetting(user_id=self.other.id, key="pokedex:en:grouped:94",
                                value='{"preferred_card_id":"tcgc1_en","owned":true}'))
        self.db.commit()
        self.assertIsNone(self.language_entry("en")["preferred_card_id"])
        response = self.client.put("/api/pokedex/94", params={"lang": "en"}, json={"preferred_card_id": self.gengar.id})
        self.assertEqual(response.status_code, 401)
        self.preference("en", {"preferred_card_id": self.gengar.id, "owned": True})
        from api.settings import _get_user_settings
        self.assertFalse(any(key.startswith("pokedex:") for key in _get_user_settings(self.db, self.user.id)))

    def test_deleted_preferred_card_does_not_leave_a_completed_entry(self):
        self.preference("en", {"preferred_card_id": self.owner_gengar.id, "owned": True})
        self.db.delete(self.owner_gengar)
        self.db.commit()
        result = self.language_entry("en")
        self.assertFalse(result["owned"])
        self.assertIsNone(result["preferred_card"])
        self.preference("en", {"preferred_card_id": None})

    def test_preferences_survive_database_reopening_without_a_schema_migration(self):
        from services.sqlite_database import create_sqlite_engine, initialize_schema
        from services.pokedex_preferences import update_preference
        from services.pokedex import species_detail
        with tempfile.TemporaryDirectory() as directory:
            url = f"sqlite:///{(Path(directory) / 'existing.sqlite3').as_posix()}"
            engine = create_sqlite_engine(url)
            try:
                initialize_schema(engine, Base.metadata)
                with sessionmaker(bind=engine)() as db:
                    admin = User(username="saved-admin", hashed_password="unchanged", role="admin", is_active=True)
                    db.add_all([admin, Card(id="saved-card", name="Gengar", lang="en", is_custom=False)])
                    db.commit()
                    user_id = admin.id
                    schema = db.execute(text("SELECT type, name, sql FROM sqlite_master ORDER BY type, name")).all()
                    update_preference(db, user_id, "94", "en", "grouped", {"preferred_card_id": "saved-card", "owned": True})
                engine.dispose()
                initialize_schema(engine, Base.metadata)
                with sessionmaker(bind=engine)() as db:
                    saved = species_detail(db, user_id, "94", language="en")
                    self.assertTrue(saved["owned"])
                    self.assertEqual(saved["preferred_card_id"], "saved-card")
                    self.assertEqual(db.execute(text("SELECT type, name, sql FROM sqlite_master ORDER BY type, name")).all(), schema)
                    self.assertEqual(db.execute(text("PRAGMA user_version")).scalar_one(), 1)
            finally:
                engine.dispose()


    def test_missing_preferred_filter_requires_a_valid_card_and_explicit_pokedex_ownership(self):
        def selected(language='en', mode='grouped', **params):
            return self.get('/api/pokedex', lang=language, mode=mode, status='missing_preferred', **params)
        self.assertEqual(selected()['entries'], [])
        self.preference('en', {'preferred_card_id': self.gengar.id})
        self.assertEqual([row['entry_id'] for row in selected()['entries']], ['94'])
        self.assertEqual(selected()['summary']['visible'], 1)
        self.assertEqual(selected(generation=2)['entries'], [])
        self.assertEqual(selected(search='Raichu')['entries'], [])
        self.assertEqual(selected('ja')['entries'], [])
        self.preference('en', {'owned': True})
        self.assertEqual(selected()['entries'], [])
        self.preference('en', {'owned': False})
        self.assertEqual([row['entry_id'] for row in selected()['entries']], ['94'])
        # Inventory copies cannot complete or remove an explicitly missing goal.
        binder = Binder(name='Collection', user_id=self.user.id, binder_type='collection', catalogue_set_id='set_en')
        binder.checklist_entries.append(ChecklistEntry(variant=self.gengar.checklist_variants[0], required_quantity=2, owned_quantity=2))
        self.db.add(binder); self.db.commit()
        self.assertEqual([row['entry_id'] for row in selected()['entries']], ['94'])
        self.db.add(Setting(key='pokedex_is_public', value='true')); self.db.commit()
        public = self.client.get('/api/pokedex', params={'lang': 'en', 'status': 'missing_preferred'})
        self.assertEqual(public.status_code, 200, public.text)
        self.assertEqual([row['entry_id'] for row in public.json()['entries']], ['94'])
        self.preference('en', {'preferred_card_id': None})
        self.assertEqual(selected()['entries'], [])
        self.preference('en', {'preferred_card_id': self.owner_gengar.id})
        self.db.delete(self.owner_gengar); self.db.commit()
        self.assertEqual(selected()['entries'], [])

    def test_missing_preferred_filter_keeps_forms_and_languages_independent(self):
        self.preference('en', {'preferred_card_id': self.regional.id, 'owned': False}, entry_id='26:alola', mode='forms')
        self.preference('ja', {'preferred_card_id': self.japanese.id, 'owned': False})
        english = self.get('/api/pokedex', lang='en', mode='forms', status='missing_preferred', form_family='alola')
        self.assertEqual([row['entry_id'] for row in english['entries']], ['26:alola'])
        self.assertEqual(self.get('/api/pokedex', lang='en', mode='grouped', status='missing_preferred')['entries'], [])
        japanese = self.get('/api/pokedex', lang='ja', mode='grouped', status='missing_preferred')
        self.assertEqual([row['entry_id'] for row in japanese['entries']], ['94'])


if __name__ == "__main__":
    unittest.main()
