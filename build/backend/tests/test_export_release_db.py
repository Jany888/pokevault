"""Tests for build/scripts/export-release-db.py using disposable temporary SQLite DBs."""

from __future__ import annotations

from contextlib import closing
import datetime as dt
import gzip
import hashlib
import importlib.util
import json
from pathlib import Path
import sqlite3
import sys
import tempfile
from types import SimpleNamespace
import unittest

try:
    import fcntl  # noqa: F401
except ModuleNotFoundError:
    sys.modules["fcntl"] = SimpleNamespace(LOCK_EX=2, LOCK_UN=8, flock=lambda *a, **kw: None)

from sqlalchemy.orm import sessionmaker

from database import Base
from models import (
    Binder,
    BinderCard,
    Card,
    CardVariant,
    ChecklistEntry,
    CollectionCardPhoto,
    CollectionItem,
    CurrencyMetadata,
    CurrencyRate,
    ImageCache,
    PortfolioSnapshot,
    PriceHistory,
    Set,
    Setting,
    Shop,
    ShopOffer,
    SyncLog,
    Trade,
    TradeItem,
    User,
    UserSetting,
    WishlistItem,
)
from services.sqlite_database import create_sqlite_engine, initialize_schema

SCRIPT_PATH = Path(__file__).resolve().parents[2] / "scripts" / "export-release-db.py"
_SPEC = importlib.util.spec_from_file_location("export_release_db", SCRIPT_PATH)
export_release_db = importlib.util.module_from_spec(_SPEC)
assert _SPEC and _SPEC.loader
_SPEC.loader.exec_module(export_release_db)


class ExportReleaseDbTests(unittest.TestCase):
    def _build_synthetic_source_db(self, db_path: Path) -> None:
        engine = create_sqlite_engine(f"sqlite:///{db_path.as_posix()}")
        try:
            initialize_schema(engine, Base.metadata)
            Session = sessionmaker(bind=engine)
            with Session() as db:
                # Private admin user & secrets (MUST NEVER leak)
                admin = User(
                    username="secret_admin_owner",
                    hashed_password="$2b$12$SUPERSECRETPASSWORDHASH99999999999999",
                    role="admin",
                    public_handle="private-handle",
                )
                db.add(admin)
                db.flush()

                db.add_all([
                    Setting(key="contact_email", value="private-owner@example.com"),
                    Setting(key="telegram_bot_token", value="999999:SECRET_TELEGRAM_TOKEN"),
                    Setting(key="pricecharting_api_key", value="SECRET_PC_API_KEY"),
                    Setting(key="tcgdex_sync_languages", value="en,ja"),
                    UserSetting(user_id=admin.id, key="gemini_api_key", value="AIzaSySUPERSECRETGEMINIKEY"),
                ])

                # Official catalogue sets + cards + variants + price history + Pokédex metadata
                db.add_all([
                    Set(id="sv3_en", tcg_set_id="sv3", name="Obsidian Flames", abbreviation="OBF", lang="en", is_new=True),
                    Set(id="sv3_ja", tcg_set_id="sv3", name="Ruler of the Black Flame", abbreviation="SV3", lang="ja", is_new=True),
                ])

                official_card = Card(
                    id="sv3-25_en",
                    tcg_card_id="sv3-25",
                    name="Pikachu",
                    set_id="sv3",
                    number="025",
                    lang="en",
                    is_custom=False,
                    dex_ids=[25],
                    pokedex_entry_ids=["25"],
                    price_market=12.5,
                    custom_owner_id=admin.id,  # should be scrubbed to NULL
                    custom_source_card_id="private-source",  # should be scrubbed to NULL
                    custom_image_url="https://private.internal/custom.png",  # should be scrubbed to NULL
                    is_shared_template=True,  # should be scrubbed to 0
                )
                custom_card = Card(
                    id="custom-999_en",
                    tcg_card_id=None,
                    name="My Private Custom Card",
                    set_id="sv3",
                    number="999",
                    lang="en",
                    is_custom=True,
                    custom_owner_id=admin.id,
                )
                db.add_all([official_card, custom_card])
                db.flush()

                official_variant = CardVariant(
                    card_id=official_card.id,
                    name="Normal",
                    normalized_name="normal",
                    is_custom=False,
                    price_override=99.99,  # personal override — MUST be scrubbed to NULL
                )
                custom_variant = CardVariant(
                    card_id=official_card.id,
                    name="My Private Stamp",
                    normalized_name="my-private-stamp",
                    is_custom=True,
                    price_override=50.0,
                )
                db.add_all([official_variant, custom_variant])
                db.flush()

                db.add_all([
                    PriceHistory(card_id=official_card.id, price_market=12.5, date=dt.date(2026, 1, 1)),
                    PriceHistory(card_id=custom_card.id, price_market=500.0, date=dt.date(2026, 1, 1)),
                ])

                # Image cache: official card/set/variant art, corrected uploaded-art, plus private/orphan keys
                card_hash = hashlib.sha256(official_card.id.encode()).hexdigest()
                custom_hash = hashlib.sha256(custom_card.id.encode()).hexdigest()
                db.add_all([
                    ImageCache(image_key=f"card:{official_card.id}:small", data=b"PNG-OFFICIAL-CARD", content_type="image/webp"),
                    ImageCache(image_key="set:sv3_en:logo", data=b"PNG-OFFICIAL-SET", content_type="image/webp"),
                    ImageCache(image_key=f"downloaded-variant-art:{card_hash}:{official_variant.id}", data=b"PNG-VAR", content_type="image/webp"),
                    ImageCache(image_key=f"uploaded-art:{card_hash}:{official_variant.id}", data=b"PNG-CORRECTED", content_type="image/webp"),
                    ImageCache(image_key=f"uploaded-art:{custom_hash}:default", data=b"PNG-PRIVATE-CUSTOM", content_type="image/webp"),
                    ImageCache(image_key="private-binder-cover:42", data=b"PNG-SECRET-COVER", content_type="image/webp"),
                ])

                # Public currency metadata
                now_utc = dt.datetime(2026, 1, 2, tzinfo=dt.timezone.utc)
                db.add_all([
                    CurrencyRate(base_currency="EUR", quote_currency="USD", rate=1.08, provider_date=dt.date(2026, 1, 2), synced_at=now_utc),
                    CurrencyMetadata(currency_code="USD", name="US Dollar", symbol="$", synced_at=now_utc),
                ])

                # Personal collection, photos, binders, checklists, wishlist, trades, shops, logs (MUST BE 0 ROWS!)
                col = CollectionItem(user_id=admin.id, card_id=official_card.id, quantity=3, variant="Normal", lang="en")
                db.add(col)
                db.flush()
                db.add(CollectionCardPhoto(user_id=admin.id, card_id=official_card.id, data=b"SECRET-PHOTO", content_type="image/jpeg"))
                db.add(WishlistItem(user_id=admin.id, card_id=official_card.id, quantity=1))

                binder = Binder(user_id=admin.id, name="My Private Binder", binder_type="collection", is_public=False)
                db.add(binder)
                db.flush()
                db.add(BinderCard(binder_id=binder.id, card_id=official_card.id, collection_item_id=col.id, required_quantity=1))
                db.add(ChecklistEntry(binder_id=binder.id, variant_id=official_variant.id, required_quantity=1, owned_quantity=1))

                trade = Trade(user_id=admin.id, partner_name="Secret Friend", trade_date=dt.date(2026, 1, 1), notes="Private trade notes")
                db.add(trade)
                db.flush()
                db.add(TradeItem(trade_id=trade.id, user_id=admin.id, direction="outgoing", card_id=official_card.id, quantity=1, value_per_card=12.5, value_total=12.5))

                shop = Shop(name="PrivateShop", slug="private-shop", url="https://www.cardmarket.com/en/Pokemon/Users/SecretShop/Offers", seller_username="SecretShop")
                db.add(shop)
                db.flush()
                db.add(ShopOffer(shop_id=shop.id, external_offer_key="offer-1", product_name="Pikachu", card_id=official_card.id, price=10.0))

                db.add(PortfolioSnapshot(date=dt.datetime(2026, 1, 2), user_id=admin.id, total_value=1234.5))
                db.add(SyncLog(sync_type="full", status="success", cards_updated=1))
                db.commit()
        finally:
            engine.dispose()

    def test_export_strips_all_private_data_and_produces_bootable_archive(self):
        with tempfile.TemporaryDirectory(prefix="pokevault-test-export-") as tmp_raw:
            tmp = Path(tmp_raw)
            src_db = tmp / "live-mock.sqlite3"
            out_gz = tmp / "pokevault-catalogue.db.gz"
            manifest = tmp / "manifest.json"
            self._build_synthetic_source_db(src_db)

            report = export_release_db.export_release_database(
                src_db,
                out_gz,
                gzip_output=True,
                include_images=True,
                include_corrected_art=False,
                manifest_path=manifest,
            )

            self.assertTrue(out_gz.exists())
            self.assertTrue((tmp / "pokevault-catalogue.db.gz.sha256").exists())
            self.assertTrue(manifest.exists())
            self.assertEqual(json.loads(manifest.read_text(encoding="utf-8"))["output_sha256"], report["output_sha256"])

            # Catalogue counts match ONLY official non-custom rows
            self.assertEqual(report["counts"]["sets"], 2)
            self.assertEqual(report["counts"]["cards"], 1)
            self.assertEqual(report["counts"]["card_variants"], 1)
            self.assertEqual(report["counts"]["price_history"], 1)
            self.assertEqual(report["counts"]["image_cache"], 3)  # card + set + downloaded-variant-art (no uploaded-art / private keys)
            self.assertEqual(report["counts"]["currency_rates"], 1)
            self.assertEqual(report["counts"]["currency_metadata"], 1)
            self.assertEqual(report["languages"], ["en", "ja"])
            self.assertGreaterEqual(report["private_tables_verified_empty"], 20)

            # Verify --verify-only passes on the generated .db.gz
            verified = export_release_db.verify_archive(out_gz)
            self.assertEqual(verified["counts"], report["counts"])

            # Decompress and verify raw SQLite binary contains ZERO leaked secrets & boots via initialize_schema
            extracted = tmp / "boot-test.sqlite3"
            with gzip.open(out_gz, "rb") as gz_f:
                raw_bytes = gz_f.read()
            extracted.write_bytes(raw_bytes)

            for secret in (
                b"secret_admin_owner",
                b"SUPERSECRETPASSWORDHASH",
                b"AIzaSySUPERSECRETGEMINIKEY",
                b"SECRET_TELEGRAM_TOKEN",
                b"SECRET_PC_API_KEY",
                b"private-owner@example.com",
                b"My Private Binder",
                b"My Private Custom Card",
                b"Secret Friend",
                b"PrivateShop",
                b"SECRET-PHOTO",
                b"PNG-SECRET-COVER",
                b"PNG-PRIVATE-CUSTOM",
                b"private.internal",
            ):
                self.assertNotIn(secret, raw_bytes, f"Leaked private bytes found: {secret!r}")

            # Verify Pokédex metadata survived cleanly on the official card
            with closing(sqlite3.connect(extracted)) as conn:
                dex_ids, pokedex_ids, custom_owner, custom_url = conn.execute(
                    "SELECT dex_ids, pokedex_entry_ids, custom_owner_id, custom_image_url FROM cards WHERE id = 'sv3-25_en'"
                ).fetchone()
                self.assertEqual(json.loads(dex_ids), [25])
                self.assertEqual(json.loads(pokedex_ids), ["25"])
                self.assertIsNone(custom_owner)
                self.assertIsNone(custom_url)

                # Verify settings only contains safe catalogue language keys
                settings_rows = dict(conn.execute("SELECT key, value FROM settings").fetchall())
                self.assertEqual(settings_rows, {
                    "tcgdex_sync_languages": "en,ja",
                    "card_display_languages": "en,ja",
                })

            # Verify PokeVault's real startup initialize_schema() boots cleanly on the exported DB
            boot_engine = create_sqlite_engine(f"sqlite:///{extracted.as_posix()}")
            try:
                initialize_schema(boot_engine, Base.metadata)
            finally:
                boot_engine.dispose()

    def test_include_corrected_art_includes_official_uploads_only(self):
        with tempfile.TemporaryDirectory(prefix="pokevault-test-export-art-") as tmp_raw:
            tmp = Path(tmp_raw)
            src_db = tmp / "live-mock.sqlite3"
            out_db = tmp / "catalogue.sqlite3"
            self._build_synthetic_source_db(src_db)

            report = export_release_db.export_release_database(
                src_db,
                out_db,
                gzip_output=False,
                include_images=True,
                include_corrected_art=True,
            )
            # 3 official images + 1 official uploaded-art correction (custom card upload & private binder cover still excluded)
            self.assertEqual(report["counts"]["image_cache"], 4)
            raw = out_db.read_bytes()
            self.assertIn(b"PNG-CORRECTED", raw)
            self.assertNotIn(b"PNG-PRIVATE-CUSTOM", raw)
            self.assertNotIn(b"PNG-SECRET-COVER", raw)


if __name__ == "__main__":
    unittest.main()
