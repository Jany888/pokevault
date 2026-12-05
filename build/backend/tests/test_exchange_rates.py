import unittest
from copy import deepcopy

from services.exchange_rates import ExchangeRateError, normalize_currency_pair
from services.slsp_rates import conversion_rates, parse_slsp_rates


def bank_payload():
    return {"fx": [
        {"currency": "USD", "exchangeRate": {"buy": 1.2, "sell": 1.0, "lastModified": "2026-11-19T00:00:00"},
         "banknoteRate": {"buy": 1.3, "sell": .9, "lastModified": "2026-11-19T00:00:00"}},
        {"currency": "CZK", "exchangeRate": {"buy": 26, "sell": 24, "lastModified": "2026-11-19T00:00:00"}},
    ]}


class ExchangeRateTests(unittest.TestCase):
    def snapshot(self):
        return {"rates": parse_slsp_rates(bank_payload()), "synced_at": "2026-11-19T12:00:00+00:00", "stale": False}

    def test_normalizes_currency_codes_and_rejects_malformed_inputs(self):
        self.assertEqual(normalize_currency_pair(" usd ", "eur"), ("USD", "EUR"))
        for code in ("", "EU", "EU12", None, 123, "EUR;USD"):
            with self.subTest(code=code), self.assertRaises(ExchangeRateError):
                normalize_currency_pair(code, "EUR")

    def test_parses_each_bank_table_without_using_the_ecb_middle_column(self):
        payload = bank_payload()
        payload["fx"][0]["exchangeRate"]["middle"] = 99
        rates = parse_slsp_rates(payload)
        self.assertEqual(rates["USD"]["exchangeRate"]["buy"], "1.2")
        self.assertEqual(rates["USD"]["banknoteRate"]["sell"], "0.9")

    def test_usd_to_eur_divides_by_the_published_rates_then_takes_the_midpoint(self):
        quote = conversion_rates("USD", "EUR", snapshot=self.snapshot())
        self.assertAlmostEqual(quote["bank_buy_rate"], 1 / 1.2)
        self.assertEqual(quote["bank_sell_rate"], 1)
        self.assertAlmostEqual(quote["rate"], ((1 / 1.2) + 1) / 2)
        self.assertNotAlmostEqual(quote["rate"], 1 / 1.1)

    def test_eur_to_usd_uses_the_reverse_transaction_and_cross_rates_include_both_spreads(self):
        quote = conversion_rates("EUR", "USD", snapshot=self.snapshot())
        self.assertEqual((quote["bank_buy_rate"], quote["bank_sell_rate"]), (1, 1.2))
        cross = conversion_rates("USD", "CZK", snapshot=self.snapshot())
        self.assertEqual((cross["bank_buy_rate"], cross["bank_sell_rate"]), (20, 26))
        self.assertEqual(cross["rate"], 23)

    def test_identity_does_not_apply_a_spread_or_request_a_bank_table(self):
        quote = conversion_rates("USD", "USD")
        self.assertEqual((quote["rate"], quote["bank_buy_rate"], quote["bank_sell_rate"]), (1, 1, 1))

    def test_cash_and_non_cash_use_separate_published_sides(self):
        quote = conversion_rates("USD", "EUR", snapshot=self.snapshot(), rate_type="banknoteRate")
        self.assertAlmostEqual(quote["rate"], (1 / 1.3 + 1 / .9) / 2)
        self.assertEqual(quote["rate_label"], "Valuty")

    def test_missing_sides_invalid_numbers_and_reversed_quotes_are_rejected(self):
        for changes in ({"buy": 0}, {"sell": None}, {"buy": True}, {"buy": "NaN"}, {"buy": "1e999"}, {"buy": .5}, {"lastModified": "bad-date"}):
            payload = deepcopy(bank_payload())
            payload["fx"][0]["exchangeRate"].update(changes)
            with self.subTest(changes=changes), self.assertRaises(ExchangeRateError):
                parse_slsp_rates(payload)

    def test_newest_quote_wins_and_missing_currencies_are_not_invented(self):
        payload = bank_payload()
        older = deepcopy(payload["fx"][0])
        older["exchangeRate"].update(buy=2, sell=1.5, lastModified="2026-11-18T12:00:00")
        payload["fx"].append(older)
        self.assertEqual(parse_slsp_rates(payload)["USD"]["exchangeRate"]["buy"], "1.2")
        with self.assertRaises(ExchangeRateError):
            conversion_rates("USD", "JPY", snapshot=self.snapshot())


if __name__ == "__main__":
    unittest.main()
