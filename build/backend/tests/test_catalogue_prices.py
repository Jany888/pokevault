import json
import unittest
import tempfile
from pathlib import Path
from datetime import datetime, timezone
from unittest.mock import patch

from fastapi import Depends, FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from api.auth import require_admin_api_access
from api.checklists import router as checklist_router
from api.settings import router as settings_router
from database import Base, get_db
from models import Binder, Card, CardVariant, ChecklistEntry, Set, Setting, User, UserSetting
from services.auth import create_access_token
from services.card_upsert import upsert_card
from services.catalogue_prices import PricingContext
from services.checklists import freeze_official_variants
from services.slsp_rates import CACHE_KEY, parse_slsp_rates
from services.sqlite_database import apply_pending_restore, create_snapshot, create_sqlite_engine, initialize_schema, stage_restore
from test_exchange_rates import bank_payload


class CataloguePriceTests(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
        initialize_schema(self.engine, Base.metadata)
        self.sessions = sessionmaker(bind=self.engine)
        self.db = self.sessions()
        # Historical Collector-provider fixtures remain explicit after switching
        # the application default to PriceCharting.
        self.db.add(Setting(key="pricing_provider", value="legacy"))
        self.owner = User(username="admin", hashed_password="x", role="admin", is_active=True)
        self.db.add(self.owner)
        self.db.flush()
        self.headers = {"Authorization": "Bearer " + create_access_token({"sub": str(self.owner.id), "role": "admin"})}
        self.snapshot = {"provider": "SLSP", "tables_fetched": 2, "rates": parse_slsp_rates(bank_payload()), "synced_at": datetime.now(timezone.utc).isoformat()}
        self.db.add_all([Setting(key=CACHE_KEY, value=json.dumps(self.snapshot)), Set(id="set_en", tcg_set_id="set", name="Set", lang="en")])
        self.card = Card(id="tcgc1_en", tcg_card_id="tcgc1", name="Card", lang="en", set_id="set", variants_detailed=[
            {"variantId": "tcgc:48", "type": "holo", "label": "Cosmos Holo", "pricing": {"tcgplayer": {"unit": "USD", "marketPrice": 100, "lowPrice": 80}}},
        ])
        self.db.add(self.card)
        freeze_official_variants(self.card)
        self.db.flush()
        self.variant = self.card.checklist_variants[0]
        for name, kind, public, count in [("Official", "collection", False, 1), ("Public", "binder", True, 2), ("Private", "binder", False, 4), ("Deck", "deck", True, 1)]:
            binder = Binder(name=name, binder_type=kind, is_public=public, user_id=self.owner.id, catalogue_set_id="set_en" if kind == "collection" else None)
            binder.checklist_entries.append(ChecklistEntry(variant=self.variant, required_quantity=count, owned_quantity=count))
            self.db.add(binder)
            if name == "Public":
                self.public = binder
        self.db.commit()
        app = FastAPI(dependencies=[Depends(require_admin_api_access)])
        app.include_router(checklist_router, prefix="/api/checklists")
        app.include_router(settings_router, prefix="/api/settings")
        def dependency():
            with self.sessions() as session:
                yield session
        app.dependency_overrides[get_db] = dependency
        self.client = TestClient(app)

    def tearDown(self):
        self.client.close()
        self.db.close()
        self.engine.dispose()

    def test_usd_prices_show_in_euro_for_guests_and_totals_do_not_round_each_copy_first(self):
        response = self.client.get(f"/api/checklists/lists/{self.public.id}")
        self.assertEqual(response.status_code, 200, response.text)
        entry = response.json()["entries"][0]
        self.assertEqual(entry["price"], 91.67)
        self.assertEqual(entry["price_quote"]["bank_buy"], 83.33)
        self.assertEqual(entry["price_quote"]["bank_sell"], 100)
        self.assertEqual(entry["price_quote"]["currency"], "EUR")
        self.assertEqual(entry["owned_value"], 183.33)
        summary = self.client.get("/api/checklists/summary").json()
        self.assertEqual(summary["total_value"], 275)
        self.assertEqual(summary["total_value_quote"]["bank_buy"], 250)
        self.assertEqual(summary["total_value_quote"]["bank_sell"], 300)
        self.assertEqual(summary["total_cards"], 3)

    def test_currency_is_global_admin_controlled_and_usd_is_not_converted_twice(self):
        denied = self.client.put("/api/settings/", json={"currency": "USD"})
        self.assertEqual(denied.status_code, 401)
        saved = self.client.put("/api/settings/", json={"currency": "USD"}, headers=self.headers)
        self.assertEqual(saved.status_code, 200, saved.text)
        config = self.client.get("/api/settings/public-pricing")
        self.assertEqual(set(config.json()), {"currency", "price_primary", "fx_rate_type", "cross_language_price_fallback", "preferred_price_source"})
        self.assertEqual(config.json()["currency"], "USD")
        guest = self.client.get("/api/checklists/summary").json()
        admin = self.client.get("/api/checklists/summary", headers=self.headers).json()
        self.assertEqual((guest["currency"], guest["total_value"]), ("USD", 300))
        self.assertEqual(admin["total_value"], 800)
        self.assertEqual(guest["total_value_quote"]["bank_buy"], 300)
        self.assertEqual(guest["total_value_quote"]["bank_sell"], 300)

    def test_existing_admin_currency_preference_is_used_without_a_schema_or_data_migration(self):
        self.db.add(UserSetting(user_id=self.owner.id, key="currency", value="CZK"))
        self.db.commit()
        config = self.client.get("/api/settings/public-pricing").json()
        self.assertEqual(config["currency"], "CZK")
        entry = self.client.get(f"/api/checklists/lists/{self.public.id}").json()["entries"][0]
        self.assertEqual((entry["currency"], entry["price"]), ("CZK", 2300))
        self.assertIsNone(self.db.get(Setting, "currency"))

    def test_a_stale_legacy_global_currency_does_not_override_the_admins_saved_preference(self):
        self.db.add_all([Setting(key="currency", value="EUR"), UserSetting(user_id=self.owner.id, key="currency", value="USD")])
        self.db.commit()
        self.assertEqual(self.client.get("/api/settings/public-pricing").json()["currency"], "USD")
        saved = self.client.put("/api/settings/", json={"currency": "CZK"}, headers=self.headers)
        self.assertEqual(saved.status_code, 200, saved.text)
        self.assertEqual(self.client.get("/api/settings/public-pricing").json()["currency"], "CZK")
        self.db.expire_all()
        self.assertEqual(self.db.query(UserSetting).filter_by(user_id=self.owner.id, key="currency").one().value, "USD")
        self.assertEqual(self.db.get(Setting, "currency").value, "EUR")

    def test_frozen_variants_keep_their_identity_while_sync_refreshes_raw_usd_prices(self):
        variant_id = self.variant.id
        updated = {**self.card.variants_detailed[0], "pricing": {"tcgplayer": {"unit": "USD", "marketPrice": 200}}}
        upsert_card(self.db, {"id": self.card.id, "variants_detailed": [updated]})
        self.db.commit()
        self.assertEqual(self.variant.id, variant_id)
        self.assertEqual(self.variant.source_pricing["tcgplayer"]["marketPrice"], 200)
        self.assertIsNone(self.card.price_trend)
        options = self.client.get(f"/api/checklists/cards/{self.card.id}", headers=self.headers).json()
        self.assertEqual(options["variants"][0]["price"], 183.33)
        self.assertEqual(options["variants"][0]["price_quote"]["source_amount"], 200)

    def test_missing_variant_prices_are_not_borrowed_and_unavailable_fx_is_explicit(self):
        self.variant.source_pricing = None
        self.db.commit()
        self.assertIsNone(PricingContext(self.db).variant(self.variant))
        self.variant.source_pricing = {"tcgplayer": {"unit": "USD", "marketPrice": 100}}
        self.db.delete(self.db.get(Setting, CACHE_KEY))
        self.db.commit()
        with patch("services.slsp_rates.httpx.get", side_effect=RuntimeError("offline")):
            quote = PricingContext(self.db).variant(self.variant)
        self.assertIsNone(quote["amount"])
        self.assertEqual(quote["source_amount"], 100)
        self.assertIn("unavailable", quote["unavailable_reason"])

    def test_cash_table_and_low_source_metric_are_selected_explicitly(self):
        self.db.add(Setting(key="fx_rate_type", value="banknoteRate"))
        self.db.commit()
        quote = PricingContext(self.db).variant(self.variant, "price_low")
        self.assertEqual(quote["source_amount"], 80)
        self.assertEqual(quote["rate_label"], "Valuty")
        self.assertEqual(quote["amount"], 75.21)

    def test_existing_large_finite_manual_prices_do_not_fail_decimal_rounding(self):
        variant = CardVariant(card=self.card, name="Custom", normalized_name="custom", is_custom=True, price_override=1e40)
        quote = PricingContext(self.db).variant(variant)
        self.assertEqual(quote["amount"], 1e40)
        self.assertEqual(variant.price_override, 1e40)

    def test_card_tiles_can_use_a_legacy_usd_mid_quote_when_market_is_missing(self):
        from api.cards import _priced_card_dict
        card = Card(id="legacy_en", name="Legacy", lang="en", price_tcg_normal_mid=100)
        self.db.add(card)
        self.db.commit()
        payload = _priced_card_dict(self.db, card, self.owner.id)
        self.assertEqual(payload["price_tcg_normal_mid"], 100)
        self.assertEqual(payload["price_quote"]["amount"], 91.67)
        self.assertIn("mid", payload["price_quote"]["source"])

    def test_database_backup_carries_raw_prices_currency_and_bank_rates_to_another_installation(self):
        self.db.add(Setting(key="display_currency", value="CZK"))
        self.db.commit()
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            snapshot = create_snapshot(self.engine, root / "backup.sqlite3")
            target = create_sqlite_engine(f"sqlite:///{(root / 'moved.sqlite3').as_posix()}")
            try:
                initialize_schema(target, Base.metadata)
                stage_restore(target, snapshot, Base.metadata)
                self.assertTrue(apply_pending_restore(target, Base.metadata, root / "backups"))
                with sessionmaker(bind=target)() as db, patch("services.slsp_rates.httpx.get", side_effect=RuntimeError("offline")) as fetch:
                    variant = db.get(CardVariant, self.variant.id)
                    quote = PricingContext(db).variant(variant)
                    self.assertEqual((quote["currency"], quote["amount"]), ("CZK", 2300))
                    self.assertEqual(variant.source_pricing["tcgplayer"]["marketPrice"], 100)
                    fetch.assert_not_called()
                with target.connect() as connection:
                    self.assertEqual(connection.exec_driver_sql("PRAGMA user_version").scalar_one(), 1)
            finally:
                target.dispose()

    def test_yen_quotes_and_portfolio_totals_always_carry_independent_euro_quotes(self):
        self.snapshot["rates"]["JPY"] = {"exchangeRate": {"buy": "180", "sell": "170", "published_at": "2026-11-19T00:00:00"}}
        self.db.get(Setting, CACHE_KEY).value = json.dumps(self.snapshot)
        self.db.add_all([Setting(key="display_currency", value="JPY"), Setting(key="fx_rate_type", value="banknoteRate")])
        self.db.commit()
        quote = PricingContext(self.db).variant(self.variant)
        self.assertEqual(quote["currency"], "JPY")
        self.assertEqual(quote["amount"], 16083.33)
        self.assertEqual((quote["bank_buy"], quote["bank_sell"]), (14166.67, 18000))
        self.assertEqual(quote["rate_label"], "Devízy")
        # The EUR price is computed from USD, using the chosen EUR cash table.
        self.assertEqual(quote["eur_quote"]["amount"], 94.02)
        self.assertEqual(quote["eur_quote"]["rate_label"], "Valuty")
        summary = self.client.get("/api/checklists/summary").json()
        self.assertEqual(summary["total_value"], 48250)
        self.assertEqual(summary["total_value_quote"]["eur_quote"]["amount"], 282.05)

    def test_japanese_variant_uses_an_unambiguous_english_counterpart_and_toggle_applies_immediately(self):
        self.card.artist, self.card.hp, self.card.regulation_mark = "kodama", "70", "H"
        japanese = Card(id="tcgc2_ja", tcg_card_id="tcgc2", name=self.card.name, lang="ja", artist="kodama", hp="70", regulation_mark="H",
                        variants_detailed=[{"variantId": "tcgc:48", "type": "holo", "label": "Cosmos Holo"}])
        self.db.add(japanese)
        freeze_official_variants(japanese)
        self.db.flush()
        self.public.checklist_entries.append(ChecklistEntry(variant=japanese.checklist_variants[0], required_quantity=1, owned_quantity=1))
        self.db.commit()
        response = self.client.get(f"/api/checklists/lists/{self.public.id}").json()
        entry = next(item for item in response["entries"] if item["card"]["id"] == japanese.id)
        self.assertEqual(entry["price_quote"]["fallback_language"], "en")
        self.assertEqual(entry["price_quote"]["fallback_card_id"], self.card.id)
        self.assertEqual(entry["price"], 91.67)
        self.assertTrue(response["list"]["owned_value_quote"]["includes_fallback"])
        saved = self.client.put("/api/settings/", json={"cross_language_price_fallback": "false"}, headers=self.headers)
        self.assertEqual(saved.status_code, 200, saved.text)
        self.assertEqual(self.client.get("/api/settings/public-pricing").json()["cross_language_price_fallback"], "false")
        response = self.client.get(f"/api/checklists/lists/{self.public.id}").json()
        entry = next(item for item in response["entries"] if item["card"]["id"] == japanese.id)
        self.assertIsNone(entry["price_quote"])
        self.assertIsNone(entry["price"])
        self.assertEqual(response["list"]["unpriced_owned_quantity"], 1)
        self.assertIsNone(japanese.checklist_variants[0].source_pricing)

    def test_native_language_quote_wins_and_ambiguous_english_cards_stay_unpriced(self):
        self.card.artist, self.card.hp = "Artist", "70"
        second = Card(id="different_en", tcg_card_id="different", name=self.card.name, lang="en", artist="Artist", hp="70", price_trend=10)
        japanese = Card(id="native_ja", tcg_card_id="native", name=self.card.name, lang="ja", artist="Artist", hp="70")
        self.db.add_all([second, japanese])
        self.db.commit()
        self.assertIsNone(PricingContext(self.db).card(japanese))
        japanese.variants_detailed = [{"variantId": "native", "type": "normal", "pricing": {"tcgplayer": {"unit": "USD", "marketPrice": 25}}}]
        self.db.commit()
        quote = PricingContext(self.db).card(japanese)
        self.assertEqual(quote["amount"], 22.92)
        self.assertNotIn("fallback_language", quote)

    def test_old_stored_fallbacks_are_hidden_when_disabled_and_nested_card_schemas_use_the_same_rules(self):
        from schemas import CardBase
        card = Card(id="old_de", tcg_card_id="old", name="Legacy", lang="de", price_trend=100, price_source_lang="en")
        self.db.add(card)
        self.db.commit()
        self.assertEqual(CardBase.model_validate(card).price_quote["fallback_language"], "en")
        self.db.add(Setting(key="cross_language_price_fallback", value="false"))
        self.db.commit()
        payload = CardBase.model_validate(card)
        self.assertIsNone(payload.price_quote)
        self.assertEqual(payload.stored_price_source_lang, "en")
        self.assertEqual(card.price_trend, 100)
        self.assertEqual(card.price_source_lang, "en")


if __name__ == "__main__":
    unittest.main()
