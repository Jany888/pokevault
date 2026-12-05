import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

try:
    import httpx
    from services import fetch_diagnostics as diagnostics
    DEPS_AVAILABLE = True
except ModuleNotFoundError:
    DEPS_AVAILABLE = False


@unittest.skipUnless(DEPS_AVAILABLE, "HTTPX is not installed")
class FetchDiagnosticsTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.path_patch = patch.object(diagnostics, "FETCH_LOG_PATH", Path(self.directory.name) / "failures.jsonl")
        self.path_patch.start()
        diagnostics.clear_fetch_failures()

    def tearDown(self):
        diagnostics.clear_fetch_failures()
        self.path_patch.stop()
        self.directory.cleanup()

    def test_403_is_recorded_before_status_is_raised(self):
        transport = httpx.MockTransport(lambda request: httpx.Response(403, headers={"cf-ray": "trace-123"}, text="private-response"))
        with httpx.Client(transport=transport) as client:
            response = diagnostics.fetch_get(client, "https://api.tcgdex.net/v2/en/cards/example?token=secret")
            with self.assertRaises(httpx.HTTPStatusError):
                response.raise_for_status()
        events = diagnostics.read_fetch_failures()["events"]
        self.assertEqual(len(events), 1)
        self.assertEqual(events[0]["status"], 403)
        self.assertEqual(events[0]["request_id"], "trace-123")
        self.assertEqual(events[0]["id"], response.extensions["fetch_failure_id"])
        stored = diagnostics.FETCH_LOG_PATH.read_text()
        self.assertNotIn("secret", stored)
        self.assertNotIn("private-response", stored)

    def test_success_is_not_logged_but_an_html_api_response_is(self):
        with httpx.Client(transport=httpx.MockTransport(lambda request: httpx.Response(200, json={}))) as client:
            diagnostics.fetch_get(client, "https://api.tcgdex.net/v2/en/cards/example")
        self.assertEqual(diagnostics.read_fetch_failures()["events"], [])
        with httpx.Client(transport=httpx.MockTransport(lambda request: httpx.Response(200, headers={"content-type": "text/html"}, text="blocked"))) as client:
            diagnostics.fetch_get(client, "https://api.tcgdex.net/v2/en/cards/example")
        self.assertEqual(diagnostics.read_fetch_failures()["events"][0]["error_type"], "UnexpectedContentType")

    def test_network_failure_is_logged_without_exception_credentials(self):
        def timeout(request):
            raise httpx.ReadTimeout("key=private", request=request)
        with httpx.Client(transport=httpx.MockTransport(timeout)) as client:
            with self.assertRaises(httpx.ReadTimeout):
                diagnostics.fetch_get(client, "https://user:password@example.com/private/token?key=secret", source="custom-image")
        event = diagnostics.read_fetch_failures()["events"][0]
        self.assertEqual(event["error_type"], "ReadTimeout")
        self.assertEqual(event["url"], "https://example.com/[path-redacted]")
        self.assertNotIn("password", json.dumps(event))
        self.assertNotIn("secret", json.dumps(event))

    def test_status_filter_newest_first_and_clear(self):
        diagnostics.record_fetch_failure("https://api.tcgdex.net/v2/en/cards/missing", status=404)
        newest = diagnostics.record_fetch_failure("https://api.tcgdex.net/v2/en/cards/blocked", status=403)
        self.assertEqual(diagnostics.read_fetch_failures(status=403)["events"][0]["id"], newest)
        self.assertEqual(len(diagnostics.read_fetch_failures(status=404)["events"]), 1)
        diagnostics.clear_fetch_failures()
        self.assertEqual(diagnostics.read_fetch_failures()["events"], [])

    def test_invalid_json_is_logged_without_its_response_body(self):
        url = "https://api.tcgdex.net/v2/en/cards/example"
        with httpx.Client(transport=httpx.MockTransport(lambda request: httpx.Response(200, headers={"content-type": "application/json"}, text="private-body"))) as client:
            response = diagnostics.fetch_get(client, url)
            with self.assertRaises(ValueError) as exc:
                diagnostics.fetch_json(response, url)
        event = diagnostics.read_fetch_failures()["events"][0]
        self.assertEqual(event["error_type"], "InvalidJSON")
        self.assertEqual(exc.exception.fetch_failure_id, event["id"])
        self.assertNotIn("private-body", diagnostics.FETCH_LOG_PATH.read_text())

    def test_memory_remains_available_if_file_storage_fails(self):
        with patch.object(diagnostics, "_handler", side_effect=OSError("read-only storage")):
            event_id = diagnostics.record_fetch_failure("https://api.tcgdex.net/v2/en/cards/example", status=403)
        result = diagnostics.read_fetch_failures()
        self.assertFalse(result["persistent"])
        self.assertEqual(result["events"][0]["id"], event_id)