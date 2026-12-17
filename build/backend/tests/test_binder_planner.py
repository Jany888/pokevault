import io
import tempfile
import unittest
from pathlib import Path

from fastapi import HTTPException
from PIL import Image
from sqlalchemy.orm import sessionmaker

from database import Base
from models import Binder, Card, CardVariant, ChecklistEntry, Set, Setting, User, UserSetting
from models import Binder, Card, CardVariant, ChecklistEntry, Set, Setting, User, UserSetting
from services import binder_planner as service
from services.collection_hidden_cards import hidden_key
from services.collection_hidden_cards import hidden_key
from services.sqlite_database import create_sqlite_engine, initialize_schema


def _sample_png(color=(200, 60, 40)) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (120, 160), color).save(buf, format="PNG")
    return buf.getvalue()


class BinderPlannerServiceTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.engine = create_sqlite_engine("sqlite:///" + (Path(self.temp.name) / "test.sqlite3").as_posix())
        initialize_schema(self.engine, Base.metadata)
        self.db = sessionmaker(bind=self.engine)()
        self.admin = User(username="admin", role="admin", hashed_password="unused", is_active=True)
        self.set_en = Set(id="set1_en", name="Base Set", tcg_set_id="set1", lang="en")
        self.set_ja = Set(id="set1_ja", name="Base Set JP", tcg_set_id="set1", lang="ja")
        self.pub_binder = Binder(name="Public Binder", binder_type="binder", is_public=True)
        self.priv_binder = Binder(name="Private Binder", binder_type="binder", is_public=False)
        self.card_en = Card(id="c1_en", tcg_card_id="c1", name="Charizard", number="4", lang="en", set_id="set1_en")
        self.card_ja = Card(id="c1_ja", tcg_card_id="c1", name="Lizardon", number="4", lang="ja", set_id="set1_ja")
        self.db.add_all([
            self.admin, self.set_en, self.set_ja, self.pub_binder, self.priv_binder,
            self.card_en, self.card_ja,
            Setting(key="catalogue_display_languages", value="en,ja"),
        ])
        self.db.commit()

    def tearDown(self):
        self.db.close()
        self.engine.dispose()
        self.temp.cleanup()

    def test_builtin_and_custom_sizes(self):
        sizes = service.list_sizes(self.db)
        by_id = {s["id"]: s for s in sizes}
        self.assertEqual(by_id["2x2"]["capacity"], 160)
        self.assertEqual(by_id["3x3"]["capacity"], 360)
        self.assertEqual(by_id["4x3"]["capacity"], 480)
        self.assertEqual(by_id["4x3_xl"]["capacity"], 624)
        self.assertEqual(by_id["4x4"]["capacity"], 1024)

        with self.assertRaises(HTTPException):
            service.create_custom_size(self.db, "Odd Pages", 3, 3, 15)

        custom = service.create_custom_size(self.db, "5x4 Mega", 5, 4, 20)
        self.assertEqual(custom["capacity"], 400)
        self.assertFalse(custom["builtin"])
        self.assertIn(custom["id"], [s["id"] for s in service.list_sizes(self.db)])

        service.delete_custom_size(self.db, custom["id"])
        self.assertNotIn(custom["id"], [s["id"] for s in service.list_sizes(self.db)])

    def test_merged_sources_appear_in_every_linked_view_and_reject_duplicate_claims(self):
        planner = service.create_planner(
            self.db,
            name="Shared Base Binder",
            size_id="3x3",
            outer_color="#7f1d1d",
            inside_color="#0f172a",
            linked_sources=[
                {"kind": "collection", "id": "set1_en"},
                {"kind": "collection", "id": "set1_ja"},
                {"kind": "binder", "id": str(self.pub_binder.id)},
            ],
        )
        self.assertEqual(planner["placements"], [])  # Empty by default
        self.assertTrue(planner["size_locked"])
        self.assertEqual(service.find_planner_for_source(self.db, "collection", "set1_en")["id"], planner["id"])
        self.assertEqual(service.find_planner_for_source(self.db, "collection", "set1_ja")["id"], planner["id"])
        self.assertEqual(service.find_planner_for_source(self.db, "binder", str(self.pub_binder.id))["id"], planner["id"])

        # A source already claimed by a planner cannot be linked to a second planner.
        with self.assertRaises(HTTPException) as ctx:
            service.create_planner(
                self.db,
                name="Duplicate",
                linked_sources=[{"kind": "collection", "id": "set1_ja"}],
            )
        self.assertEqual(ctx.exception.status_code, 409)

    def test_two_page_spread_artwork_and_locked_resize_overflow_confirmation(self):
        art = service.save_artwork(self.db, "panorama.png", _sample_png())
        self.assertIsNotNone(service.get_artwork_image(self.db, art["id"]))

        planner = service.create_planner(
            self.db,
            name="Art Binder",
            size_id="4x3",
            linked_sources=[{"kind": "collection", "id": "set1_en"}],
        )

        # 2-page spread artwork (8x3 across pages 2 and 3 on a 4x3 binder) is valid; page 1 is invalid for spread.
        with self.assertRaises(HTTPException):
            service.update_planner(self.db, planner["id"], {
                "placements": [{
                    "type": "artwork", "artwork_id": art["id"], "page": 1, "row": 0, "col": 0,
                    "span_cols": 6, "span_rows": 3, "span_spread": True, "zoom": 1.2, "offset_x": 0, "offset_y": 0,
                }],
            })

        updated = service.update_planner(self.db, planner["id"], {
            "placements": [
                {
                    "type": "card", "page": 1, "row": 0, "col": 3,  # col 3 will overflow when shrunk to 3x3
                    "card_ref": {"source_kind": "collection", "source_id": "set1_en", "item_key": "collection:set1_en:c1_en", "name": "Charizard"},
                },
                {
                    "type": "artwork", "artwork_id": art["id"], "page": 2, "row": 0, "col": 0,
                    "span_cols": 8, "span_rows": 3, "span_spread": True, "zoom": 1.5, "offset_x": 10, "offset_y": -5,
                },
            ],
        })
        self.assertEqual(len(updated["placements"]), 2)

        # Locked size refuses resize.
        with self.assertRaises(HTTPException) as locked_ctx:
            service.update_planner(self.db, planner["id"], {"size_id": "3x3"})
        self.assertEqual(locked_ctx.exception.status_code, 409)

        # Unlocking then resizing without confirm_overflow raises structured overflow warning.
        service.update_planner(self.db, planner["id"], {"size_locked": False})
        with self.assertRaises(HTTPException) as warn_ctx:
            service.update_planner(self.db, planner["id"], {"size_id": "3x3"})
        self.assertEqual(warn_ctx.exception.status_code, 409)
        self.assertEqual(warn_ctx.exception.detail["overflow_count"], 2)

        # Confirming overflow shrinks the binder and clears overflowing items while keeping the artwork in the DB library.
        resized = service.update_planner(self.db, planner["id"], {"size_id": "3x3", "confirm_overflow": True})
        self.assertEqual(resized["cols"], 3)
        self.assertEqual(resized["placements"], [])
        self.assertIsNotNone(service.get_artwork_image(self.db, art["id"]))

    def test_guest_visibility_respects_public_and_private_binders(self):
        art = service.save_artwork(self.db, "cover.png", _sample_png((30, 120, 200)))
        priv_planner = service.create_planner(
            self.db, name="Secret", linked_sources=[{"kind": "binder", "id": str(self.priv_binder.id)}],
        )
        service.update_planner(self.db, priv_planner["id"], {
            "placements": [{"type": "artwork", "artwork_id": art["id"], "page": 1, "row": 0, "col": 0, "span_cols": 1, "span_rows": 1}],
        })
        self.assertFalse(service.source_is_public(self.db, "binder", str(self.priv_binder.id)))
        self.assertTrue(service.source_is_public(self.db, "binder", str(self.pub_binder.id)))
        self.assertFalse(service.artwork_is_public(self.db, art["id"]))

        # Deleting artwork removes it from DB and cleans up placements.
        service.delete_artwork(self.db, art["id"])
        self.assertIsNone(service.get_artwork_image(self.db, art["id"]))
        self.assertEqual(service.get_planner(self.db, priv_planner["id"])["placements"], [])

    def test_collection_cards_match_tcg_set_id_and_language(self):
        # Production sets store composite Set.id ("sv1_en") while Card.set_id holds tcg_set_id ("sv1").
        sv1_en = Set(id="sv1_en", name="Scarlet & Violet", tcg_set_id="sv1", lang="en")
        sv1_ja = Set(id="sv1_ja", name="Scarlet & Violet JP", tcg_set_id="sv1", lang="ja")
        c10 = Card(id="sv1-10_en", tcg_card_id="sv1-10", name="Sprigatito", number="10", lang="en", set_id="sv1")
        c2 = Card(id="sv1-2_en", tcg_card_id="sv1-2", name="Pineco", number="2", lang="en", set_id="sv1")
        c_ja = Card(id="sv1-2_ja", tcg_card_id="sv1-2", name="Kunugidama", number="2", lang="ja", set_id="sv1")
        self.db.add_all([sv1_en, sv1_ja, c10, c2, c_ja])
        self.db.commit()

        en_cards = service.load_source_cards(self.db, [{"kind": "collection", "id": "sv1_en"}], is_admin=True)
        self.assertEqual([c["card_id"] for c in en_cards], ["sv1-2_en", "sv1-10_en"])

        ja_cards = service.load_source_cards(self.db, [{"kind": "collection", "id": "sv1_ja"}], is_admin=True)
        self.assertEqual([c["card_id"] for c in ja_cards], ["sv1-2_ja"])

    def test_collection_variants_hidden_custom_ownership_and_legacy_key(self):
        sv2 = Set(id="sv2_en", name="Paldea Evolved", tcg_set_id="sv2", lang="en")
        card = Card(
            id="sv2-1_en",
            tcg_card_id="sv2-1",
            name="Hoppip",
            number="1",
            lang="en",
            set_id="sv2",
        )
        col_binder = Binder(
            user_id=self.admin.id,
            name="Paldea Evolved",
            binder_type="collection",
            catalogue_set_id="sv2_en",
            is_public=True,
        )
        self.db.add_all([sv2, card])
        self.db.flush()
        self.db.add(col_binder)
        self.db.flush()

        v_normal = CardVariant(card_id=card.id, name="Normal", normalized_name="normal", is_custom=False)
        v_reverse = CardVariant(card_id=card.id, name="Reverse Holo", normalized_name="reverse holo", is_custom=False)
        v_custom_in = CardVariant(card_id=card.id, name="Stamped Promo", normalized_name="stamped promo", is_custom=True)
        v_custom_out = CardVariant(card_id=card.id, name="Other Binder Custom", normalized_name="other binder custom", is_custom=True)
        self.db.add_all([v_normal, v_reverse, v_custom_in, v_custom_out])
        self.db.flush()

        # Own Normal and Stamped Promo; Reverse Holo is unowned and hidden in this Collection.
        self.db.add_all([
            ChecklistEntry(binder_id=col_binder.id, variant_id=v_normal.id, required_quantity=1, owned_quantity=1),
            ChecklistEntry(binder_id=col_binder.id, variant_id=v_reverse.id, required_quantity=1, owned_quantity=0),
            ChecklistEntry(binder_id=col_binder.id, variant_id=v_custom_in.id, required_quantity=1, owned_quantity=1),
            UserSetting(
                user_id=self.admin.id,
                key=hidden_key("sv2_en", col_binder.id, card.id, "reverse holo"),
                value="true",
            ),
        ])
        self.db.commit()

        loaded = service.load_source_cards(self.db, [{"kind": "collection", "id": "sv2_en"}], is_admin=True)
        by_key = {item["variant_key"]: item for item in loaded}

        self.assertIn("normal", by_key)
        self.assertIn("reverse holo", by_key)
        self.assertIn("stamped promo", by_key)
        self.assertNotIn("other binder custom", by_key)

        self.assertFalse(by_key["normal"]["is_hidden"])
        self.assertTrue(by_key["normal"]["owned"])
        self.assertEqual(by_key["normal"]["legacy_item_key"], f"collection:sv2_en:{card.id}")

        self.assertTrue(by_key["reverse holo"]["is_hidden"])
        self.assertFalse(by_key["reverse holo"]["owned"])
        self.assertIsNone(by_key["reverse holo"]["legacy_item_key"])

        self.assertFalse(by_key["stamped promo"]["is_hidden"])
        self.assertTrue(by_key["stamped promo"]["owned"])

    def test_cover_artwork_visibility_deletion_and_pokedex_mode(self):
        self.assertEqual(service.get_pokedex_binder_mode(self.db), "per_generation")
        self.db.add(Setting(key="pokedex_binder_mode", value="national"))
        self.db.commit()
        self.assertEqual(service.get_pokedex_binder_mode(self.db), "national")

        art = service.save_artwork(self.db, "cover.png", _sample_png((40, 120, 220)))
        planner = service.create_planner(
            self.db,
            name="Cover Test",
            linked_sources=[{"kind": "binder", "id": str(self.pub_binder.id)}],
            cover_artwork_id=art["id"],
            show_cover_title=False,
        )
        self.assertEqual(planner["cover_artwork_id"], art["id"])
        self.assertFalse(planner["show_cover_title"])
        self.assertTrue(service.artwork_is_public(self.db, art["id"]))

        service.delete_artwork(self.db, art["id"])
        reloaded = service.get_planner(self.db, planner["id"])
        self.assertIsNone(reloaded["cover_artwork_id"])

    def test_artwork_image_route_serves_img_tags_without_bearer_header_and_special_cards_load(self):
        import ast

        # Newly uploaded artwork uses a 128-bit unguessable token and get_artwork_image route requires no Bearer header
        art = service.save_artwork(self.db, "unplaced_art.png", _sample_png((90, 200, 110)))
        self.assertTrue(art["id"].startswith("art_") and len(art["id"]) >= 36)
        raw, content_type = service.get_artwork_image(self.db, art["id"])
        self.assertIn(content_type, {"image/jpeg", "image/png"})
        self.assertGreater(len(raw), 50)
        self.assertIsNone(service.get_artwork_image(self.db, "art_nonexistent_token"))

        route_src = (Path(__file__).resolve().parents[1] / "api" / "binder_planner.py").read_text(encoding="utf-8")
        tree = ast.parse(route_src)
        fn = next(node for node in tree.body if isinstance(node, ast.FunctionDef) and node.name == "get_artwork_image")
        arg_names = [arg.arg for arg in fn.args.args]
        self.assertNotIn("current_user", arg_names)

        # Special cards (secret rares > printed_total, Trainer Gallery TG01, and extra enrolled collection entries) load in order
        sv3 = Set(id="sv3_en", name="Obsidian Flames", tcg_set_id="sv3", lang="en", printed_total=197, total=230)
        base_card = Card(id="sv3-10_en", tcg_card_id="sv3-10", name="Charmander", number="10", lang="en", set_id="sv3")
        sir_card = Card(id="sv3-223_en", tcg_card_id="sv3-223", name="Charizard ex SIR", number="223", lang="en", set_id="sv3")
        tg_card = Card(id="sv3-tg01_en", tcg_card_id="sv3-tg01", name="Eevee TG", number="TG01", lang="en", set_id="sv3")
        extra_special = Card(id="svp-44_en", tcg_card_id="svp-44", name="Charmander Promo", number="044", lang="en", set_id="svp")
        self.db.add_all([sv3, base_card, sir_card, tg_card, extra_special])
        self.db.flush()

        col_binder = Binder(user_id=self.admin.id, name="Obsidian Flames", binder_type="collection", catalogue_set_id="sv3_en")
        v_extra = CardVariant(card_id=extra_special.id, name="Pokemon Center Stamp", normalized_name="pokemon center stamp", is_custom=False)
        self.db.add_all([col_binder, v_extra])
        self.db.flush()
        self.db.add(ChecklistEntry(binder_id=col_binder.id, variant_id=v_extra.id, required_quantity=1, owned_quantity=1))
        self.db.commit()

        loaded = service.load_source_cards(self.db, [{"kind": "collection", "id": "sv3_en"}], is_admin=True)
        loaded_ids = [item["card_id"] for item in loaded]
        self.assertIn("sv3-10_en", loaded_ids)
        self.assertIn("sv3-223_en", loaded_ids)
        self.assertIn("sv3-tg01_en", loaded_ids)
        self.assertIn("svp-44_en", loaded_ids)

    def test_binder_source_cards_load_for_standard_and_trade_binders(self):
        from services.trade_binders import set_trade_binder

        self.pub_binder.user_id = self.admin.id
        trade_binder = Binder(
            user_id=self.admin.id,
            name="Trade Stock",
            binder_type="binder",
            is_public=True,
        )
        v_en = CardVariant(card_id=self.card_en.id, name="Holo", normalized_name="holo", is_custom=False)
        v_ja = CardVariant(card_id=self.card_ja.id, name="Normal", normalized_name="normal", is_custom=False)
        self.db.add_all([trade_binder, v_en, v_ja])
        self.db.flush()

        e_std_owned = ChecklistEntry(binder_id=self.pub_binder.id, variant_id=v_en.id, required_quantity=2, owned_quantity=2)
        e_std_partial = ChecklistEntry(binder_id=self.pub_binder.id, variant_id=v_ja.id, required_quantity=2, owned_quantity=1)
        e_trade = ChecklistEntry(binder_id=trade_binder.id, variant_id=v_en.id, required_quantity=3, owned_quantity=1)
        self.db.add_all([e_std_owned, e_std_partial, e_trade])
        self.db.flush()
        set_trade_binder(self.db, trade_binder, True)
        self.db.commit()

        planner = service.create_planner(
            self.db,
            name="Binder Source Planner",
            linked_sources=[
                {"kind": "binder", "id": str(self.pub_binder.id)},
                {"kind": "binder", "id": str(trade_binder.id)},
            ],
        )
        cards = service.load_source_cards(self.db, planner["linked_sources"], is_admin=True)
        self.assertEqual(len(cards), 3)
        by_key = {item["item_key"]: item for item in cards}

        std_owned_item = by_key[f"binder:{self.pub_binder.id}:{e_std_owned.id}"]
        std_partial_item = by_key[f"binder:{self.pub_binder.id}:{e_std_partial.id}"]
        trade_item = by_key[f"binder:{trade_binder.id}:{e_trade.id}"]

        self.assertTrue(std_owned_item["owned"])
        self.assertFalse(std_partial_item["owned"])
        self.assertTrue(trade_item["owned"])
        self.assertEqual(std_owned_item["variant_name"], "Holo")

    def test_pokedex_placeholders_are_never_owned_even_when_species_cards_owned(self):
        from unittest.mock import patch

        fake_pokedex = {
            "entries": [
                {
                    "entry_id": "1",
                    "name_en": "Bulbasaur",
                    "display_number": "#001",
                    "artwork_url": "/api/pokedex/images/artwork/1.png",
                    "sprite_url": "/api/pokedex/images/sprites/1.png",
                    "preferred_card": None,
                    "owned": False,
                    "owned_cards": 3,
                },
                {
                    "entry_id": "4",
                    "name_en": "Charmander",
                    "display_number": "#004",
                    "artwork_url": "/api/pokedex/images/artwork/4.png",
                    "sprite_url": "/api/pokedex/images/sprites/4.png",
                    "preferred_card": {"id": "c1_en", "lang": "en", "variant": "Holo"},
                    "owned": True,
                    "owned_cards": 1,
                },
                {
                    "entry_id": "7",
                    "name_en": "Squirtle",
                    "display_number": "#007",
                    "artwork_url": "/api/pokedex/images/artwork/7.png",
                    "sprite_url": "/api/pokedex/images/sprites/7.png",
                    "preferred_card": {"id": "c1_ja", "lang": "en", "variant": "Normal"},
                    "owned": False,
                    "owned_cards": 2,
                },
            ],
        }
        with patch("services.pokedex.aggregate_pokedex", return_value=fake_pokedex):
            loaded = service.load_source_cards(self.db, [{"kind": "pokedex", "id": "gen:1"}], is_admin=True)

        by_id = {item["pokedex_entry_id"]: item for item in loaded}
        self.assertTrue(by_id["1"]["is_placeholder"])
        self.assertFalse(by_id["1"]["owned"])
        self.assertEqual(by_id["1"]["owned_quantity"], 0)

        self.assertFalse(by_id["4"]["is_placeholder"])
        self.assertTrue(by_id["4"]["owned"])
        self.assertEqual(by_id["4"]["owned_quantity"], 1)

        self.assertFalse(by_id["7"]["is_placeholder"])
        self.assertFalse(by_id["7"]["owned"])
        self.assertEqual(by_id["7"]["owned_quantity"], 0)

    def test_artwork_custom_name_group_and_update(self):
        named = service.save_artwork(
            self.db,
            "IMG_4821.png",
            _sample_png((10, 20, 30)),
            name="  Kanto Cover  ",
            group="  Covers  ",
        )
        self.assertEqual(named["name"], "Kanto Cover")
        self.assertEqual(named["group"], "Covers")

        fallback = service.save_artwork(self.db, "random_99.png", _sample_png((40, 50, 60)))
        self.assertEqual(fallback["name"], "random_99")
        self.assertIsNone(fallback["group"])

        listed = {item["id"]: item for item in service.list_artworks(self.db)}
        self.assertEqual(listed[named["id"]]["name"], "Kanto Cover")
        self.assertEqual(listed[named["id"]]["group"], "Covers")
        self.assertIsNone(listed[fallback["id"]]["group"])

        updated = service.update_artwork(self.db, fallback["id"], {"name": "Johto Spread", "group": "Spreads"})
        self.assertEqual(updated["name"], "Johto Spread")
        self.assertEqual(updated["group"], "Spreads")

        cleared = service.update_artwork(self.db, fallback["id"], {"group": ""})
        self.assertEqual(cleared["name"], "Johto Spread")
        self.assertIsNone(cleared["group"])

        with self.assertRaises(HTTPException) as ctx:
            service.update_artwork(self.db, fallback["id"], {"name": "   "})
        self.assertEqual(ctx.exception.status_code, 422)


if __name__ == "__main__":
    unittest.main()
