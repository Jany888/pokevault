import hashlib
import io
import sqlite3
import tempfile
import time
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

from PIL import Image, ImageDraw, ImageOps
from sqlalchemy.orm import sessionmaker

from database import Base
from models import Card, CardVariant, Set, Setting, User
from services import (
    artwork_history,
    card_image_files,
    card_image_overrides,
    image_hash_scanner as scanner,
    variant_artwork_store,
)
from services.catalogue_image_downloads import image_key as catalogue_image_key
from services.checklists import freeze_official_variants
from services.sqlite_database import create_sqlite_engine, initialize_schema


def _make_card_image(kind: str, size: tuple[int, int] = (250, 350)) -> bytes:
    """Create visually distinct synthetic card artwork with clear high-contrast features."""
    img = Image.new("RGB", size, (240, 232, 200))
    draw = ImageDraw.Draw(img)
    w, h = size
    # Outer yellow/silver frame
    draw.rectangle([8, 8, w - 9, h - 9], outline=(215, 175, 45), width=8)
    if kind == "fire":
        draw.rectangle([22, 42, w - 22, h // 2], fill=(205, 48, 32))
        draw.polygon([(w // 2, 55), (w - 45, h // 2 - 15), (45, h // 2 - 15)], fill=(255, 215, 40))
        draw.rectangle([26, h // 2 + 20, w - 26, h // 2 + 44], fill=(40, 20, 20))
        draw.ellipse([36, h - 95, 110, h - 25], fill=(230, 95, 25))
    elif kind == "water":
        draw.rectangle([22, 42, w - 22, h // 2], fill=(28, 92, 205))
        for offset in range(0, 120, 24):
            draw.ellipse([32 + offset // 2, 52 + offset // 2, w - 32 - offset // 2, h // 2 - 10], outline=(180, 235, 255), width=5)
        draw.rectangle([26, h // 2 + 55, w - 26, h - 30], fill=(16, 42, 95))
    elif kind == "grass":
        draw.rectangle([22, 42, w - 22, h // 2], fill=(32, 138, 56))
        for step in range(28, w - 28, 36):
            draw.line([(step, 46), (w - step, h // 2 - 6)], fill=(215, 248, 120), width=7)
        draw.polygon([(35, h - 30), (w - 35, h - 30), (w // 2, h // 2 + 25)], fill=(24, 88, 38))
    elif kind == "fire_variant":
        # Close visual sibling of "fire" (same layout, subtle tint/badge change)
        draw.rectangle([22, 42, w - 22, h // 2], fill=(195, 58, 40))
        draw.polygon([(w // 2, 55), (w - 45, h // 2 - 15), (45, h // 2 - 15)], fill=(250, 225, 80))
        draw.rectangle([26, h // 2 + 20, w - 26, h // 2 + 44], fill=(40, 20, 20))
        draw.ellipse([36, h - 95, 110, h - 25], fill=(230, 95, 25))
        draw.rectangle([w - 70, h - 75, w - 26, h - 30], fill=(245, 245, 255))
    elif kind == "electric":
        draw.rectangle([22, 42, w - 22, h // 2], fill=(245, 210, 28))
        draw.polygon([(w // 2 + 20, 48), (65, 118), (w // 2 + 5, 118), (w // 2 - 25, h // 2 - 8), (w - 60, 102), (w // 2 - 5, 102)], fill=(30, 30, 35))
        for row in range(h // 2 + 18, h - 28, 22):
            draw.rectangle([30, row, w - 30, row + 8], fill=(35, 35, 40))
    else:
        raise ValueError(kind)
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def _to_png(image: Image.Image) -> bytes:
    buf = io.BytesIO()
    image.save(buf, format="PNG")
    return buf.getvalue()


def _wait_idle(engine, timeout: float = 10.0) -> dict:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        current = scanner.status(engine)
        if current["status"] != "running":
            return current
        time.sleep(0.02)
    return scanner.status(engine)


class ImageHashScannerTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.engine = create_sqlite_engine("sqlite:///" + (Path(self.temp.name) / "test.sqlite3").as_posix())
        initialize_schema(self.engine, Base.metadata)
        self.db = sessionmaker(bind=self.engine)()
        self.user = User(username="admin", role="admin", hashed_password="unused", is_active=True)
        self.set_en = Set(id="set1_en", name="Base Demo", tcg_set_id="set1", lang="en", abbreviation="BDM")
        self.set_ja = Set(id="set1_ja", name="Base Demo JP", tcg_set_id="set1", lang="ja", abbreviation="BDJ")
        self.card_fire = Card(
            id="card_fire_en", tcg_card_id="card_fire", name="Charmander", number="004", lang="en",
            set_id="set1_en", images_large="https://example.test/fire.png", variants_normal=True, price_trend=4.5,
        )
        self.card_fire_reprint = Card(
            id="card_fire_reprint_en", tcg_card_id="card_fire_reprint", name="Charmander Reprint", number="004b", lang="en",
            set_id="set1_en", images_large="https://example.test/fire_reprint.png", variants_normal=True, price_trend=3.0,
        )
        self.card_water = Card(
            id="card_water_en", tcg_card_id="card_water", name="Squirtle", number="007", lang="en",
            set_id="set1_en", images_large="https://example.test/water.png", variants_normal=True, price_trend=5.0,
        )
        self.card_jp = Card(
            id="card_grass_ja", tcg_card_id="card_grass", name="Bulbasaur JP", number="001", lang="ja",
            set_id="set1_ja", images_large="https://example.test/grass.png", variants_normal=True, price_trend=6.0,
        )
        for card in (self.card_fire, self.card_fire_reprint, self.card_water, self.card_jp):
            freeze_official_variants(card)

        self.db.add_all([
            self.user, self.set_en, self.set_ja,
            self.card_fire, self.card_fire_reprint, self.card_water, self.card_jp,
            Setting(key="pricing_provider", value="legacy"),
            Setting(key="tcgdex_sync_languages", value="en,ja"),
            Setting(key="catalogue_display_languages", value="en,ja"),
            Setting(key="scanner_engine", value="image_hash"),
            Setting(key="scanner_enabled", value="true"),
        ])
        self.db.commit()

        self.img_fire = _make_card_image("fire")
        self.img_fire_variant = _make_card_image("fire_variant")
        self.img_water = _make_card_image("water")
        self.img_grass = _make_card_image("grass")
        self.img_electric = _make_card_image("electric")

        store = card_image_files.for_database(self.db)
        store.write(catalogue_image_key(self.card_fire.id, "large", self.card_fire.images_large), self.img_fire, "image/png")
        store.write(catalogue_image_key(self.card_fire_reprint.id, "large", self.card_fire_reprint.images_large), self.img_fire_variant, "image/png")
        store.write(catalogue_image_key(self.card_water.id, "large", self.card_water.images_large), self.img_water, "image/png")
        store.write(catalogue_image_key(self.card_jp.id, "large", self.card_jp.images_large), self.img_grass, "image/png")
        # Wait for any background auto-update triggered by store.write above
        _wait_idle(self.engine)

    def tearDown(self):
        _wait_idle(self.engine)
        key = scanner._state_key(self.engine)
        with scanner._lock:
            scanner._states.pop(key, None)
            scanner._pending_cards.pop(key, None)
            scanner._pending_full.discard(key)
            scanner._revisions.pop(key, None)
            for ck in [k for k in scanner._matrix_cache if k[0] == key]:
                scanner._matrix_cache.pop(ck, None)
        self.db.close()
        self.engine.dispose()
        self.temp.cleanup()

    def test_indexes_all_sync_cards_and_matches_all_four_orientations(self):
        summary = scanner.index_cards_now(self.db)
        self.assertEqual(summary["indexed_cards"], 4)
        self.assertEqual(summary["failed"], 0)

        with Image.open(io.BytesIO(self.img_water)) as base:
            views = [
                ("normal", base.copy()),
                ("rotated_180", base.rotate(180)),
                ("mirrored", ImageOps.mirror(base)),
                ("mirrored_180", ImageOps.mirror(base.rotate(180))),
            ]
        for label, view in views:
            with self.subTest(orientation=label):
                result = scanner.recognize(self.db, self.user.id, _to_png(view), language="auto", minimum=75)
                self.assertTrue(result["matches"], f"no match for {label}")
                self.assertEqual(result["matches"][0]["id"], self.card_water.id)
                self.assertGreaterEqual(result["matches"][0]["match_score"], 95)
                self.assertEqual(result["matches"][0]["match_kind"], "image_hash")

    def test_opencv_perspective_warp_recovers_card_on_contrasting_background(self):
        self.assertTrue(scanner.opencv_available())
        scanner.index_cards_now(self.db)

        # Place card centered on a dark tabletop surface so contour detection finds its 4 corners.
        table = Image.new("RGB", (600, 800), (15, 18, 22))
        with Image.open(io.BytesIO(self.img_grass)) as card_img:
            resized = card_img.resize((320, 448))
            table.paste(resized, (140, 176))
        warped = scanner.warp_card_image(table)
        self.assertIsNotNone(warped)
        self.assertEqual(warped.size, (scanner.WARP_WIDTH, scanner.WARP_HEIGHT))

        result = scanner.recognize(self.db, self.user.id, _to_png(table), language="auto", minimum=75)
        self.assertTrue(result["matches"])
        self.assertEqual(result["matches"][0]["id"], self.card_jp.id)
        self.assertGreaterEqual(result["matches"][0]["match_score"], 85)

    def test_configurable_percentage_returns_multiple_candidates_and_filters_strict_threshold(self):
        scanner.index_cards_now(self.db)
        # Fire and Fire Reprint share almost identical artwork, so both should appear for review.
        loose = scanner.recognize(self.db, self.user.id, self.img_fire, language="en", minimum=75)
        ids = [item["id"] for item in loose["matches"]]
        self.assertIn(self.card_fire.id, ids)
        self.assertIn(self.card_fire_reprint.id, ids)
        self.assertEqual(ids[0], self.card_fire.id)
        self.assertEqual(loose["matches"][0]["match_score"], 100)
        self.assertGreaterEqual(loose["matches"][1]["match_score"], 75)
        self.assertNotIn(self.card_water.id, ids)

        # Raising minimum match to 100% (or clamped 95% vs distinct) filters out lower-scoring cards.
        strict = scanner.recognize(self.db, self.user.id, self.img_water, language="en", minimum=95)
        self.assertEqual([item["id"] for item in strict["matches"]], [self.card_water.id])
        self.assertEqual(scanner.clamp_minimum_match(10), scanner.MIN_MATCH_PERCENT)
        self.assertEqual(scanner.clamp_minimum_match(999), scanner.MAX_MATCH_PERCENT)
        self.assertEqual(scanner.clamp_minimum_match("bad"), scanner.DEFAULT_MINIMUM_MATCH)

    def test_changing_card_image_override_and_undo_updates_hashes_automatically_without_touching_cache(self):
        scanner.index_cards_now(self.db)
        store = card_image_files.for_database(self.db)
        cache_key = catalogue_image_key(self.card_water.id, "large", self.card_water.images_large)
        original_digest = hashlib.sha256(store.read(cache_key)[0]).hexdigest()

        # Upload a completely different replacement image ("electric") for card_water.
        card_image_overrides.save_override(self.db, self.card_water.id, self.img_electric, "image/png")
        self.db.commit()
        _wait_idle(self.engine)

        # Original cached catalogue image must remain untouched.
        self.assertEqual(hashlib.sha256(store.read(cache_key)[0]).hexdigest(), original_digest)

        # Scanning the new uploaded image now matches card_water; the old water art no longer does.
        new_hit = scanner.recognize(self.db, self.user.id, self.img_electric, language="en", minimum=85)
        self.assertEqual(new_hit["matches"][0]["id"], self.card_water.id)
        self.assertEqual(new_hit["matches"][0]["match_score"], 100)
        old_hit = scanner.recognize(self.db, self.user.id, self.img_water, language="en", minimum=85)
        self.assertNotIn(self.card_water.id, [m["id"] for m in old_hit["matches"]])

        # Removing the uploaded override automatically re-hashes back to the cached catalogue image.
        card_image_overrides.remove_override(self.db, self.card_water.id)
        self.db.commit()
        _wait_idle(self.engine)

        restored_hit = scanner.recognize(self.db, self.user.id, self.img_water, language="en", minimum=85)
        self.assertEqual(restored_hit["matches"][0]["id"], self.card_water.id)
        self.assertNotIn(self.card_water.id, [m["id"] for m in scanner.recognize(self.db, self.user.id, self.img_electric, language="en", minimum=85)["matches"]])

        # Undoing via artwork history also triggers automatic hash refresh.
        history_rows = self.db.query(Setting).filter(Setting.key.startswith(artwork_history.PREFIX)).all()
        remove_entry = next(
            entry for row in history_rows
            for entry in [artwork_history.get(self.db, row.key.removeprefix(artwork_history.PREFIX))]
            if entry["card_id"] == self.card_water.id and entry["action"] == "Remove uploaded correction"
        )
        artwork_history.restore(self.db, remove_entry)
        _wait_idle(self.engine)
        undone_hit = scanner.recognize(self.db, self.user.id, self.img_electric, language="en", minimum=85)
        self.assertEqual(undone_hit["matches"][0]["id"], self.card_water.id)

    def test_variant_specific_artwork_is_hashed_and_updated_when_changed(self):
        variant = CardVariant(card_id=self.card_water.id, name="Reverse Holo", normalized_name="reverse holo")
        self.db.add(variant)
        self.db.commit()
        scanner.index_cards_now(self.db)

        variant_artwork_store.save_image(self.db, variant, self.img_electric, "image/png", source_title="Reverse")
        self.db.commit()
        _wait_idle(self.engine)

        # Both the base water image AND the variant's electric artwork now match card_water.
        variant_hit = scanner.recognize(self.db, self.user.id, self.img_electric, language="en", minimum=85)
        self.assertEqual(variant_hit["matches"][0]["id"], self.card_water.id)
        self.assertEqual(variant_hit["matches"][0]["matched_variant_id"], variant.id)
        base_hit = scanner.recognize(self.db, self.user.id, self.img_water, language="en", minimum=85)
        self.assertEqual(base_hit["matches"][0]["id"], self.card_water.id)

    def test_language_scope_excludes_disabled_sync_languages_immediately(self):
        scanner.index_cards_now(self.db)
        self.assertEqual(scanner.status(self.engine)["indexed_cards"], 4)

        # Disable Japanese in Data & Sync.
        self.db.get(Setting, "tcgdex_sync_languages").value = "en"
        self.db.commit()

        # Immediately excluded from counts and matches even before background prune runs.
        self.assertEqual(scanner.status(self.engine)["indexed_cards"], 3)
        jp_hit = scanner.recognize(self.db, self.user.id, self.img_grass, language="auto", minimum=75)
        self.assertNotIn(self.card_jp.id, [m["id"] for m in jp_hit["matches"]])

        # Background refresh prunes the disabled language cleanly.
        scanner.mark_languages_changed(self.engine)
        final_status = _wait_idle(self.engine)
        self.assertEqual(final_status["status"], "idle")
        self.assertEqual(final_status["indexed_cards"], 3)

    def test_analyze_lab_recovers_small_desk_card_and_persists_last_report(self):
        scanner.index_cards_now(self.db)

        # Simulate a phone photo where the card occupies ~5.5% of a textured dark desk frame.
        desk = Image.new("RGB", (900, 1200), (24, 28, 34))
        draw = ImageDraw.Draw(desk)
        for y in range(0, 1200, 40):
            draw.line([(0, y), (900, y + 12)], fill=(34, 38, 46), width=3)
        with Image.open(io.BytesIO(self.img_fire)) as card_img:
            small_card = card_img.resize((210, 294))
            desk.paste(small_card, (345, 450))

        report = scanner.analyze_lab(
            self.db,
            _to_png(desk),
            expected_card_id=self.card_fire.id,
            language="auto",
            minimum=75,
            save_last=True,
        )
        self.assertEqual(report["schema_version"], 2)
        self.assertTrue(report["detection"]["warped"])
        self.assertIsNotNone(report["detection"]["quad_corners"])
        self.assertEqual(len(report["detection"]["quad_corners"]), 4)
        self.assertTrue(report["previews"]["overlay_preview"].startswith("data:image/jpeg;base64,"))
        self.assertTrue(report["previews"]["warped_preview"].startswith("data:image/jpeg;base64,"))
        self.assertTrue(report["previews"]["artwork_preview"].startswith("data:image/jpeg;base64,"))

        self.assertIsNotNone(report["expected_card"])
        self.assertTrue(report["expected_card"]["is_indexed"])
        self.assertEqual(report["expected_card"]["rank"], 1)
        self.assertGreaterEqual(report["expected_card"]["overall_score"], 85)
        self.assertIn("artwork", report["expected_card"]["component_scores"])
        self.assertIn("color_layout", report["expected_card"]["component_scores"])

        self.assertTrue(report["candidates"])
        self.assertEqual(report["candidates"][0]["id"], self.card_fire.id)

        persisted = scanner.get_last_lab_report(self.engine)
        self.assertIsNotNone(persisted)
        self.assertEqual(persisted["expected_card"]["card_id"], self.card_fire.id)
        self.assertEqual(persisted["candidates"][0]["id"], self.card_fire.id)

    def test_analyze_lab_diagnoses_missing_local_image_and_unbuilt_index(self):
        unindexed_card = Card(
            id="card_missing_img_en",
            tcg_card_id="card_missing_img",
            name="Mew",
            number="151",
            lang="en",
            set_id="set1_en",
            images_large="https://example.test/mew.png",
            variants_normal=True,
        )
        freeze_official_variants(unindexed_card)
        self.db.add(unindexed_card)
        self.db.commit()

        # Simulate a freshly imported database before the derived hash index exists.
        for suffix in ("", "-wal", "-shm"):
            Path(str(scanner.index_path(self.engine, create=False)) + suffix).unlink(missing_ok=True)
        scanner._bump_revision(scanner._state_key(self.engine))

        unbuilt_report = scanner.analyze_lab(
            self.db,
            self.img_fire,
            expected_card_id=self.card_fire.id,
            save_last=False,
        )
        self.assertTrue(unbuilt_report["expected_card"]["has_local_image"])
        self.assertFalse(unbuilt_report["expected_card"]["is_indexed"])
        self.assertIn("Build / update hash index", unbuilt_report["expected_card"]["reason"])
        self.assertIsNone(scanner.get_last_lab_report(self.engine))

        # After building index, card_missing_img_en still has no downloaded local file.
        scanner.index_cards_now(self.db)
        status_info = scanner.status(self.engine)
        self.assertEqual(status_info["total_catalogue_cards"], 5)
        self.assertEqual(status_info["indexed_cards"], 4)
        self.assertEqual(status_info["missing_local_images"], 1)

        missing_report = scanner.analyze_lab(
            self.db,
            self.img_fire,
            expected_card_id=unindexed_card.id,
            save_last=False,
        )
        self.assertFalse(missing_report["expected_card"]["has_local_image"])
        self.assertFalse(missing_report["expected_card"]["is_indexed"])
        self.assertIn("no downloaded image file", missing_report["expected_card"]["reason"])

    def test_schema_v1_rows_are_cleared_automatically_on_v2_upgrade(self):
        with closing(scanner.connect(self.engine, create=True)):
            pass
        idx_path = scanner.index_path(self.engine, create=False)
        with closing(sqlite3.connect(idx_path)) as conn:
            conn.execute("DELETE FROM card_hashes")
            conn.execute("INSERT OR REPLACE INTO index_meta (key, value) VALUES ('schema_version', '1')")
            conn.execute(
                """
                INSERT INTO card_hashes (card_id, source_key, variant_id, lang, digest, hashes, updated_at)
                VALUES (?, ?, NULL, 'en', 'legacy', ?, '2026-01-01T00:00:00Z')
                """,
                (self.card_fire.id, "card:legacy", b"\x00" * 128),
            )
            conn.commit()
        scanner._bump_revision(scanner._state_key(self.engine))

        # status() ignores v1 rows, and connect(..., create=True) clears invalid 128-byte rows.
        self.assertEqual(scanner.status(self.engine)["indexed_cards"], 0)
        summary = scanner.index_cards_now(self.db)
        self.assertEqual(summary["indexed_cards"], 4)

    def test_landscape_1920x1080_upright_card_and_guide_cropped_card_match_cleanly(self):
        scanner.index_cards_now(self.db)
        # 1. Upright card centered inside a 1920x1080 widescreen webcam frame (must NOT rotate 90° sideways).
        frame = Image.new("RGB", (1920, 1080), (22, 24, 28))
        with Image.open(io.BytesIO(self.img_water)) as card_img:
            resized = card_img.resize((620, 866))
            frame.paste(resized, ((1920 - 620) // 2, (1080 - 866) // 2))

        report = scanner.analyze_lab(
            self.db,
            _to_png(frame),
            expected_card_id=self.card_water.id,
            language="auto",
            minimum=75,
            save_last=False,
        )
        self.assertEqual(report["expected_card"]["rank"], 1)
        self.assertGreaterEqual(report["expected_card"]["overall_score"], 90)
        self.assertIn("center_portrait_92%", report["detection"]["evaluated_views"])

        # 2. High-res guide-cropped 63:88 portrait capture with a thin dark margin.
        guide_crop = Image.new("RGB", (710, 992), (10, 10, 12))
        with Image.open(io.BytesIO(self.img_fire)) as card_img:
            guide_crop.paste(card_img.resize((660, 922)), (25, 35))
        guide_report = scanner.analyze_lab(
            self.db,
            _to_png(guide_crop),
            expected_card_id=self.card_fire.id,
            language="auto",
            minimum=75,
            save_last=False,
        )
        self.assertEqual(guide_report["expected_card"]["rank"], 1)
        self.assertGreaterEqual(guide_report["expected_card"]["overall_score"], 90)
        self.assertIn("inset_94%", guide_report["detection"]["evaluated_views"])


if __name__ == "__main__":
    unittest.main()
