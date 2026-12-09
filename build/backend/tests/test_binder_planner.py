import io
import tempfile
import unittest
from pathlib import Path

from fastapi import HTTPException
from PIL import Image
from sqlalchemy.orm import sessionmaker

from database import Base
from models import Binder, Card, Set, Setting, User
from services import binder_planner as service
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


if __name__ == "__main__":
    unittest.main()
