import json
import unittest
from datetime import datetime, timedelta, timezone
from unittest.mock import Mock, patch

import httpx
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from database import Base
from models import Setting
from services.exchange_rates import CurrencyMetadataUnavailable, ExchangeRateUnavailable, get_currency_metadata, get_exchange_rate
from services.slsp_rates import CACHE_KEY
from test_exchange_rates import bank_payload


class ExchangeRateCacheTests(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine("sqlite://")
        Base.metadata.create_all(self.engine)
        self.sessions = sessionmaker(bind=self.engine)
        self.now = datetime(2026, 11, 19, 12, tzinfo=timezone.utc)
        self.response = Mock()
        self.response.json.return_value = bank_payload()

    def tearDown(self):
        self.engine.dispose()

    def test_fetches_both_sides_once_and_reuses_the_database_cache_for_other_pairs(self):
        with patch("services.slsp_rates.httpx.get", return_value=self.response) as fetch:
            usd = get_exchange_rate("USD", "EUR", session_factory=self.sessions, now=self.now)
            czk = get_exchange_rate("USD", "CZK", session_factory=self.sessions, now=self.now)
        self.assertAlmostEqual(usd["rate"], (1 / 1.2 + 1) / 2)
        self.assertEqual(czk["rate"], 23)
        self.assertEqual(fetch.call_count, 2)
        self.assertEqual([call.kwargs["params"]["rateType"] for call in fetch.call_args_list], ["Exchange", "Banknote"])
        with self.sessions() as db:
            stored = json.loads(db.get(Setting, CACHE_KEY).value)
            self.assertEqual(stored["provider"], "SLSP")
            self.assertEqual(stored["rates"]["USD"]["exchangeRate"]["buy"], "1.2")

    def test_offline_refresh_retains_both_original_sides_and_marks_them_stale(self):
        with patch("services.slsp_rates.httpx.get", return_value=self.response):
            original = get_exchange_rate("USD", "EUR", session_factory=self.sessions, now=self.now)
        with patch("services.slsp_rates.httpx.get", side_effect=httpx.ConnectError("offline")):
            cached = get_exchange_rate("USD", "EUR", session_factory=self.sessions, now=self.now + timedelta(hours=2))
        self.assertEqual(cached["rate"], original["rate"])
        self.assertEqual(cached["bank_buy_rate"], original["bank_buy_rate"])
        self.assertTrue(cached["stale"])

    def test_failed_refresh_has_a_cooldown_instead_of_delaying_every_public_price_request(self):
        with patch("services.slsp_rates.httpx.get", return_value=self.response):
            get_exchange_rate("USD", "EUR", session_factory=self.sessions, now=self.now)
        later = self.now + timedelta(hours=2)
        with patch("services.slsp_rates.httpx.get", side_effect=httpx.ConnectError("offline")) as fetch:
            first = get_exchange_rate("USD", "EUR", session_factory=self.sessions, now=later)
            second = get_exchange_rate("USD", "EUR", session_factory=self.sessions, now=later + timedelta(seconds=1))
        self.assertEqual(first["rate"], second["rate"])
        self.assertTrue(second["stale"])
        self.assertEqual(fetch.call_count, 1)

    def test_no_previous_bank_table_does_not_fall_back_to_a_different_provider(self):
        with patch("services.slsp_rates.httpx.get", side_effect=httpx.ConnectError("offline")):
            with self.assertRaises(ExchangeRateUnavailable):
                get_exchange_rate("USD", "EUR", session_factory=self.sessions, now=self.now)
            with self.assertRaises(CurrencyMetadataUnavailable):
                get_currency_metadata(session_factory=self.sessions, now=self.now)

    def test_currency_options_only_contain_actual_complete_bank_quotes(self):
        with patch("services.slsp_rates.httpx.get", return_value=self.response):
            data = get_currency_metadata(session_factory=self.sessions, now=self.now)
        self.assertEqual([row["code"] for row in data["currencies"]], ["CZK", "EUR", "USD"])
        self.assertEqual(data["provider"], "SLSP")
        with self.sessions() as db:
            db.add(Setting(key="fx_rate_type", value="banknoteRate"))
            db.commit()
        with patch("services.slsp_rates.httpx.get") as fetch:
            cash = get_currency_metadata(session_factory=self.sessions, now=self.now)
            quote = get_exchange_rate("USD", "EUR", session_factory=self.sessions, now=self.now)
        fetch.assert_not_called()
        self.assertEqual([row["code"] for row in cash["currencies"]], ["EUR", "USD"])
        self.assertEqual(quote["rate_label"], "Valuty")

    def test_invalid_refresh_does_not_replace_a_valid_cached_table(self):
        with patch("services.slsp_rates.httpx.get", return_value=self.response):
            first = get_exchange_rate("USD", "EUR", session_factory=self.sessions, now=self.now)
        self.response.json.return_value = {"fx": []}
        with patch("services.slsp_rates.httpx.get", return_value=self.response):
            result = get_exchange_rate("USD", "EUR", session_factory=self.sessions, now=self.now + timedelta(hours=2))
        self.assertEqual(result["rate"], first["rate"])
        self.assertTrue(result["stale"])

    def test_upgrades_the_old_all_feed_cache_and_offers_yen_even_for_cash_preferences(self):
        from services.slsp_rates import parse_slsp_rates
        old = {"provider": "SLSP", "rates": parse_slsp_rates(bank_payload()), "synced_at": self.now.isoformat()}
        with self.sessions() as db:
            db.add_all([Setting(key=CACHE_KEY, value=json.dumps(old)), Setting(key="fx_rate_type", value="banknoteRate")])
            db.commit()
        exchange = bank_payload()
        exchange["fx"].append({"currency": "JPY", "exchangeRate": {"buy": 180, "sell": 170, "lastModified": "2026-11-19T00:00:00"}})
        responses = [Mock(json=Mock(return_value=exchange)), self.response]
        with patch("services.slsp_rates.httpx.get", side_effect=responses) as fetch:
            data = get_currency_metadata(session_factory=self.sessions, now=self.now)
            yen = get_exchange_rate("USD", "JPY", session_factory=self.sessions, now=self.now)
        self.assertEqual(fetch.call_count, 2)
        self.assertIn({"code": "JPY", "name": "Japanese Yen", "symbol": "JPY"}, data["currencies"])
        self.assertEqual(yen["rate_label"], "Devízy")
        self.assertAlmostEqual(yen["rate"], (170 / 1.2 + 180) / 2)
        with self.sessions() as db:
            self.assertEqual(json.loads(db.get(Setting, CACHE_KEY).value)["tables_fetched"], 2)


if __name__ == "__main__":
    unittest.main()
