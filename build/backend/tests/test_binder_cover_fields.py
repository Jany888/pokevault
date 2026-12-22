"""Unit tests for Binder Planner cover artwork framing and official collection logo fields.

Runs directly against services.binder_planner with an in-memory SQLite database so
it is portable across Linux and Windows without importing Linux-only auth helpers.
"""

from __future__ import annotations

import os
import sys
import unittest
from pathlib import Path

from fastapi import HTTPException
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

os.environ.setdefault("DATABASE_URL", "sqlite:///:memory:")

from database import Base  # noqa: E402
from services import binder_planner as bp  # noqa: E402


class BinderCoverFieldsTest(unittest.TestCase):
    def setUp(self) -> None:
        self.engine = create_engine("sqlite:///:memory:", connect_args={"check_same_thread": False})
        Base.metadata.create_all(self.engine)
        self.Session = sessionmaker(bind=self.engine)
        self.db = self.Session()

    def tearDown(self) -> None:
        self.db.close()
        self.engine.dispose()

    def test_create_and_update_persist_and_clamp_cover_fields(self) -> None:
        created = bp.create_planner(
            self.db,
            name="Obsidian Cover Test",
            linked_sources=[{"kind": "pokedex", "id": "national"}],
            cover_zoom=0.65,
            cover_offset_x=-25.5,
            cover_offset_y=18.25,
            cover_logo_set_id="sv3_en",
            cover_logo_url="/api/images/set/sv3_en/logo",
            cover_logo_size=62,
            cover_logo_x=-10,
            cover_logo_y=-32,
        )
        self.assertAlmostEqual(created["cover_zoom"], 0.65)
        self.assertAlmostEqual(created["cover_offset_x"], -25.5)
        self.assertAlmostEqual(created["cover_offset_y"], 18.25)
        self.assertEqual(created["cover_logo_set_id"], "sv3_en")
        self.assertEqual(created["cover_logo_url"], "/api/images/set/sv3_en/logo")
        self.assertAlmostEqual(created["cover_logo_size"], 62.0)
        self.assertAlmostEqual(created["cover_logo_x"], -10.0)
        self.assertAlmostEqual(created["cover_logo_y"], -32.0)

        # Clamping out-of-range values on update
        updated = bp.update_planner(
            self.db,
            created["id"],
            {
                "cover_zoom": 99.0,
                "cover_offset_x": -999.0,
                "cover_offset_y": 999.0,
                "cover_logo_size": 250.0,
                "cover_logo_x": -120.0,
                "cover_logo_y": 120.0,
            },
        )
        self.assertEqual(updated["cover_zoom"], 5.0)
        self.assertEqual(updated["cover_offset_x"], -100.0)
        self.assertEqual(updated["cover_offset_y"], 100.0)
        self.assertEqual(updated["cover_logo_size"], 100.0)
        self.assertEqual(updated["cover_logo_x"], -50.0)
        self.assertEqual(updated["cover_logo_y"], 50.0)

        # Reload from SQLite Setting row to verify persistence
        reloaded = bp.get_planner(self.db, created["id"])
        self.assertIsNotNone(reloaded)
        self.assertEqual(reloaded["cover_logo_url"], "/api/images/set/sv3_en/logo")
        self.assertEqual(reloaded["cover_zoom"], 5.0)

        # Clearing logo resets both fields cleanly
        cleared = bp.update_planner(
            self.db,
            created["id"],
            {"cover_logo_set_id": None, "cover_logo_url": None},
        )
        self.assertIsNone(cleared["cover_logo_set_id"])
        self.assertIsNone(cleared["cover_logo_url"])

    def test_validate_cover_logo_url_blocks_unsafe_values(self) -> None:
        self.assertEqual(
            bp._validate_cover_logo_url("/api/images/set/sv3_en/logo"),
            "/api/images/set/sv3_en/logo",
        )
        self.assertIsNone(bp._validate_cover_logo_url(""))
        self.assertIsNone(bp._validate_cover_logo_url(None))

        for bad in (
            "https://evil.example/logo.png",
            "javascript:alert(1)",
            "/api/images/set/../secret/logo",
            "/etc/passwd",
        ):
            with self.assertRaises(HTTPException) as ctx:
                bp._validate_cover_logo_url(bad)
            self.assertEqual(ctx.exception.status_code, 422)


if __name__ == "__main__":
    unittest.main()
