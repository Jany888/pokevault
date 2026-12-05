"""Provider refusals are observable and shared across image/price fetchers."""

from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from email.utils import format_datetime
from pathlib import Path
import tempfile
import threading
import time
import unittest
from unittest.mock import patch

import httpx

from services import fetch_diagnostics as diagnostics
from services import pricecharting_artwork as website


URL = "https://www.pricecharting.com/game/pokemon-obsidian-flames/ninetales-199"


class PriceChartingConnectionTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        for name, value in (("_blocked_until", 0), ("_next_request", 0), ("_blocked_reason", None), ("_blocked_status", None)):
            replacement = patch.object(website, name, value)
            replacement.start()
            self.addCleanup(replacement.stop)
        replacement = patch.object(diagnostics, "FETCH_LOG_PATH", Path(self.directory.name) / "failures.jsonl")
        replacement.start()
        self.addCleanup(replacement.stop)
        diagnostics.clear_fetch_failures()

    def tearDown(self):
        diagnostics.clear_fetch_failures()
        self.directory.cleanup()

    def test_challenge_pauses_prices_and_images_without_duplicate_requests(self):
        requests = []
        def respond(request):
            requests.append(request)
            return httpx.Response(403, headers={"cf-mitigated": "challenge", "cf-ray": "trace-123"}, text="private-html")
        with httpx.Client(transport=httpx.MockTransport(respond)) as client:
            for source in ("pricecharting-prices", "pricecharting-artwork"):
                with self.assertRaises(website.PriceChartingBlocked) as caught:
                    website._request(client, URL, source=source)
                self.assertEqual(caught.exception.reason, "cloudflare_challenge")
                self.assertIn("Cloudflare", str(caught.exception))
                self.assertGreater(caught.exception.retry_at, time.time() + 3500)
        self.assertEqual(len(requests), 1)
        status = website.connection_status()
        self.assertTrue(status["blocked"])
        self.assertEqual(status["http_status"], 403)
        event, = diagnostics.read_fetch_failures()["events"]
        self.assertEqual(event["failure_reason"], "cloudflare_challenge")
        self.assertEqual(event["error_type"], "CloudflareChallenge")
        self.assertEqual(event["request_id"], "trace-123")
        self.assertNotIn("private-html", diagnostics.FETCH_LOG_PATH.read_text())

    def test_parallel_fetchers_do_not_send_a_second_request_after_refusal(self):
        calls = []
        def respond(request):
            calls.append(request)
            return httpx.Response(403)
        with httpx.Client(transport=httpx.MockTransport(respond)) as client:
            def fetch(_):
                try:
                    website._request(client, URL)
                except website.PriceChartingBlocked:
                    return "blocked"
            with ThreadPoolExecutor(max_workers=2) as pool:
                self.assertEqual(list(pool.map(fetch, range(2))), ["blocked", "blocked"])
        self.assertEqual(len(calls), 1)

    def test_reading_connection_status_does_not_wait_for_the_network(self):
        started, release = threading.Event(), threading.Event()
        def respond(request):
            started.set()
            release.wait(3)
            return httpx.Response(200)
        with httpx.Client(transport=httpx.MockTransport(respond)) as client, ThreadPoolExecutor(max_workers=2) as pool:
            fetch = pool.submit(website._request, client, URL)
            try:
                self.assertTrue(started.wait(1))
                self.assertFalse(pool.submit(website.connection_status).result(timeout=1)["blocked"])
            finally:
                release.set()
            self.assertEqual(fetch.result(timeout=1).status_code, 200)

    def test_rate_limit_respects_retry_after_and_recovers_after_the_delay(self):
        with httpx.Client(transport=httpx.MockTransport(lambda request: httpx.Response(429, headers={"Retry-After": "7200"}))) as client:
            with self.assertRaises(website.PriceChartingBlocked) as caught:
                website._request(client, URL)
        self.assertEqual(caught.exception.reason, "rate_limited")
        self.assertGreaterEqual(website.connection_status()["retry_after_seconds"], 7199)
        website._blocked_until = time.monotonic() - 1
        with httpx.Client(transport=httpx.MockTransport(lambda request: httpx.Response(200, text="ok"))) as client, patch.object(website.time, "sleep"):
            self.assertEqual(website._request(client, URL).text, "ok")
        self.assertFalse(website.connection_status()["blocked"])
        self.assertIsNone(website.connection_status()["reason"])

    def test_challenge_with_success_status_is_not_parsed_as_a_card(self):
        with httpx.Client(transport=httpx.MockTransport(lambda request: httpx.Response(200, headers={"cf-mitigated": "challenge"}))) as client:
            with self.assertRaises(website.PriceChartingBlocked):
                website._request(client, URL)
        event, = diagnostics.read_fetch_failures()["events"]
        self.assertEqual(event["failure_reason"], "cloudflare_challenge")

    def test_artwork_pagination_block_does_not_return_a_truncated_index(self):
        first = '<form class="js-next-page"><input name="cursor" value="150"></form>'
        blocked = website.PriceChartingBlocked("cloudflare_challenge", 403, time.time() + 3600)
        with patch.object(website, "_request", side_effect=[httpx.Response(200, text=first), blocked]):
            with self.assertRaises(website.PriceChartingBlocked):
                website.fetch_index(None, "https://www.pricecharting.com/console/pokemon-test")

    def test_unavailable_server_has_a_shorter_pause_and_not_a_challenge_message(self):
        with httpx.Client(transport=httpx.MockTransport(lambda request: httpx.Response(503))) as client:
            with self.assertRaises(website.PriceChartingBlocked) as caught:
                website._request(client, URL)
        self.assertEqual(caught.exception.reason, "service_unavailable")
        self.assertLessEqual(website.connection_status()["retry_after_seconds"], 60)

    def test_retry_after_dates_invalid_headers_and_bounds(self):
        now = datetime(2026, 11, 21, tzinfo=timezone.utc)
        date = format_datetime(now + timedelta(minutes=12), usegmt=True)
        self.assertEqual(diagnostics.retry_after_seconds({"retry-after": date}, now=now), 720)
        self.assertEqual(diagnostics.retry_after_seconds({"retry-after": format_datetime(now - timedelta(days=1))}, now=now), 0)
        self.assertEqual(diagnostics.retry_after_seconds({"retry-after": "99999999"}), 7 * 24 * 3600)
        self.assertIsNone(diagnostics.retry_after_seconds({"retry-after": "private-invalid-header"}))

