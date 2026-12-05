"""Conservative matching, portable storage, uploads, and the administrator API."""

import io
import json
import tempfile
import shutil
import unittest
from pathlib import Path
from unittest.mock import patch

import httpx
from fastapi import Depends, FastAPI
from fastapi.testclient import TestClient
from PIL import Image
from sqlalchemy.orm import sessionmaker

from api.auth import require_admin_api_access
from api.checklists import router as checklists_router
from api.images import router as images_router
from api.sync import router as sync_router
from api.variant_artwork import router as artwork_router
from database import Base, get_db
from models import Card, CardVariant, ImageCache, Set, Setting, User
from services import pricecharting_artwork as provider
from services import variant_artwork as artwork, sync_jobs
from services.auth import create_access_token
from services.card_image_overrides import annotate_image_overrides, get_override, save_override
from services.sqlite_database import create_snapshot, create_sqlite_engine, initialize_schema
from services.variant_artwork_store import get_image, record, save_image, save_record

URL = "https://www.pricecharting.com/console/pokemon-delta-reign"
PHOTO = "https://storage.googleapis.com/images.pricecharting.com/abcdefgh12345678/1600.jpg"


def image_bytes(color="green", size=(490, 705)):
    output = io.BytesIO()
    Image.new("RGB", size, color).save(output, format="JPEG")
    return output.getvalue()


def source(title="Bulbasaur [Reverse Holo] #1", slug="bulbasaur-reverse-holo-1", photo=PHOTO):
    return provider.clean_record({"title": title, "url": URL.replace("/console/", "/game/") + "/" + slug, "image_url": photo}, URL)


class VariantArtworkTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.root = Path(self.directory.name)
        self.engine = create_sqlite_engine(f"sqlite:///{(self.root / 'existing.sqlite3').as_posix()}")
        initialize_schema(self.engine, Base.metadata)
        self.sessions = sessionmaker(bind=self.engine, autoflush=False)
        self.db = self.sessions()
        self.db.add_all([Setting(key="tcgdex_sync_languages", value="en,ja"),
                         Set(id="set_en", tcg_set_id="tcgc1", name="Delta Reign", lang="en", total=141),
                         Set(id="set_ja", tcg_set_id="tcgc2", name="Japanese Set", lang="ja", total=100)])
        user = User(username="admin", hashed_password="existing-hash", role="admin", is_active=True)
        trainer = User(username="trainer", hashed_password="existing-hash", role="trainer", is_active=True)
        self.db.add_all([user, trainer])
        self.db.commit()
        self.headers = {"Authorization": "Bearer " + create_access_token({"sub": str(user.id), "role": "admin"})}
        self.trainer_headers = {"Authorization": "Bearer " + create_access_token({"sub": str(trainer.id), "role": "trainer"})}
        app = FastAPI(dependencies=[Depends(require_admin_api_access)])
        app.include_router(artwork_router, prefix="/api/variant-artwork")
        app.include_router(images_router, prefix="/api/images")
        app.include_router(checklists_router, prefix="/api/checklists")
        app.include_router(sync_router, prefix="/api/sync")

        def test_db():
            with self.sessions() as db:
                yield db

        app.dependency_overrides[get_db] = test_db
        self.client = TestClient(app)

    def tearDown(self):
        self.client.close()
        self.db.close()
        self.engine.dispose()
        self.directory.cleanup()

    def card(self, number=1, names=("Normal", "Reverse Holo"), **values):
        card = Card(id=f"tcgc{number}_en", tcg_card_id=f"tcgc{number}", name="Bulbasaur", number=str(number),
                    set_id="tcgc1", lang="en", is_custom=False, official_variants_locked=True, **values)
        for name in names:
            card.checklist_variants.append(CardVariant(name=name, normalized_name=name.lower(), is_custom=False))
        self.db.add(card)
        self.db.commit()
        return card

    def run_job(self, **options):
        job = {"set_id": "set_en", **options}
        while True:
            result = artwork.refresh_slice(self.db, job, lambda **values: job.update(values))
            if not result["more"]:
                return result, job

    def test_main_count_and_confirmed_pair_exclude_extras_and_full_arts(self):
        self.card(103)
        self.card(104)
        self.card(50, rarity="Illustration Rare")
        self.card(51, names=("Normal",))
        self.card(52, names=("Reverse Holo",))
        self.card(53, names=("Normal", "Custom finish"))
        targets, excluded, config = artwork.candidates(self.db, {"set_id": "set_en"})
        self.assertEqual(config["main_total"], 103)
        self.assertEqual([(item["variant"].card.number, item["finish"]) for item in targets], [("103", "reverse")])
        self.assertEqual(excluded, 5)

    def test_ex_stamp_alias_but_special_patterns_and_languages_require_review(self):
        stamp = CardVariant(name="Expansion Stamp Holo", is_custom=False)
        self.assertEqual(artwork.finish(stamp, "EX Dragon Frontiers"), "reverse")
        self.assertEqual(artwork.finish(stamp, "Holiday Calendar 2023"), "other")
        special = self.card(1, names=("Normal", "Master Ball Reverse Holo"))
        localized = self.card(2)
        localized.lang, localized.set_id = "ja", "tcgc2"
        self.db.commit()
        with patch.object(provider, "load_index") as fetch, patch.object(provider, "download_image") as download:
            result, _ = self.run_job()
            ja_job = {"set_id": "set_ja"}
            artwork.refresh_slice(self.db, ja_job, lambda **values: ja_job.update(values))
        fetch.assert_not_called()
        download.assert_not_called()
        self.assertEqual(result["reviewed"], 1)
        self.assertIn("Special reverse", record(self.db, special.checklist_variants[1].id)["reason"])
        self.assertIn("language", record(self.db, localized.checklist_variants[1].id)["reason"])

    def test_downloads_only_the_reverse_by_default_and_is_idempotent(self):
        card = self.card()
        with patch.object(provider, "load_index", return_value=[source()]), patch.object(provider, "download_image", return_value=(image_bytes(), "image/jpeg")) as download:
            result, _ = self.run_job()
            second, _ = self.run_job()
        self.assertEqual(result["downloaded"], 1)
        self.assertEqual(second["downloaded"], 0)
        download.assert_called_once_with(PHOTO)
        self.assertIsNone(get_image(self.db, card.id, card.checklist_variants[0].id))
        reverse = get_image(self.db, card.id, card.checklist_variants[1].id)
        self.assertIsNotNone(reverse)
        self.assertEqual(record(self.db, card.checklist_variants[1].id)["status"], "downloaded")

    def test_unknown_or_reused_image_and_source_block_never_download_a_candidate(self):
        card = self.card()
        normal = source("Bulbasaur #1", "bulbasaur-1")
        for rows in ([], [source(), normal], [source(), source(slug="bulbasaur-reverse-holo-1-duplicate")]):
            with patch.object(provider, "load_index", return_value=rows), patch.object(provider, "download_image") as download:
                result, _ = self.run_job()
            self.assertEqual(result["reviewed"], 1)
            download.assert_not_called()
        with patch.object(provider, "load_index", side_effect=provider.ArtworkUnavailable("Source refused the request (403)")), patch.object(provider, "download_image") as download:
            result, job = self.run_job()
        self.assertIn("403", job["message"])
        self.assertEqual(result["failed"], 1)
        download.assert_not_called()
        self.assertEqual(self.db.query(ImageCache).count(), 0)

    def test_optional_standard_variants_and_two_standard_finishes_are_ambiguous(self):
        card = self.card(names=("Normal", "Holo", "Reverse Holo"))
        rows = [source(), source("Bulbasaur #1", "bulbasaur-1", PHOTO.replace("abcdefgh", "qwertyui"))]
        with patch.object(provider, "load_index", return_value=rows), patch.object(provider, "download_image", return_value=(image_bytes(), "image/jpeg")) as download:
            result, _ = self.run_job(include_standard=True)
        self.assertEqual((result["downloaded"], result["reviewed"]), (1, 2))
        self.assertEqual(download.call_count, 1)
        self.assertEqual(record(self.db, card.checklist_variants[0].id)["status"], "review")

    def test_provider_block_preserves_review_state_and_resumable_catalogue_position(self):
        import time
        card = self.card()
        reverse = card.checklist_variants[1]
        blocked = provider.PriceChartingBlocked("cloudflare_challenge", 403, time.time() + 3600)
        job = {}
        with patch.object(provider, "load_index", side_effect=blocked), patch.object(provider, "download_image") as download:
            with self.assertRaises(provider.PriceChartingBlocked):
                artwork.refresh_slice(self.db, job, lambda **values: job.update(values))
        self.assertEqual(job["set_index"], 0)
        self.assertEqual(job["set_job"]["current"], 0)
        self.assertEqual(job["set_job"]["reviewed"], 0)
        self.assertEqual(record(self.db, reverse.id), {})
        download.assert_not_called()
        with patch.object(provider, "load_index", return_value=[source()]), patch.object(provider, "download_image", return_value=(image_bytes(), "image/jpeg")):
            result = artwork.refresh_slice(self.db, job, lambda **values: job.update(values))
        self.assertEqual(result["downloaded"], 1)
        self.assertEqual(record(self.db, reverse.id)["status"], "downloaded")

    def test_unknown_printed_count_is_inferred_from_confirmed_pairs_without_using_secret_total(self):
        card = self.card()
        self.card(104, rarity="Illustration Rare")
        self.card(105, names=("Holo",))
        row = self.db.get(Set, "set_en")
        row.name = "Unverified Set"
        self.db.commit()
        targets, excluded, config = artwork.candidates(self.db, {"set_id": "set_en"})
        self.assertEqual(config["main_total"], 1)
        self.assertEqual(excluded, 2)
        self.assertEqual([item["variant"].card_id for item in targets], [card.id])
        with patch.object(provider, "load_index", return_value=[source()]), patch.object(provider, "download_image", return_value=(image_bytes(), "image/jpeg")) as fetch:
            result, _ = self.run_job()
        fetch.assert_called_once()
        self.assertEqual(result["downloaded"], 1)

    def test_automatic_printed_cutoff_ignores_old_manual_counts_and_skips_before_variant_freezing(self):
        from services.card_metadata import record_set_printed_total
        from services.sync_service import upsert_set
        self.card(103)
        extra = self.card(104)
        extra.official_variants_locked = False
        self.db.add(Setting(key=artwork.CONFIG_PREFIX + 'set_en', value=json.dumps({'main_total': 999, 'set_url': URL})))
        record_set_printed_total(self.db, {'_lang': 'en', 'set': {'id': 'tcgc1', 'cardCount': {'official': 103}}}, 'en')
        self.db.commit()
        self.assertEqual(artwork.configuration(self.db, self.db.get(Set, 'set_en'))['main_total'], 103)
        with patch.object(artwork, 'freeze_official_variants', wraps=artwork.freeze_official_variants) as freeze:
            targets, excluded, config = artwork.candidates(self.db, {'set_id': 'set_en', 'artwork_config': {'main_total': 999, 'set_url': URL}})
        self.assertEqual([item['variant'].card.number for item in targets], ['103'])
        self.assertEqual(excluded, 1)
        self.assertEqual([call.args[0].number for call in freeze.call_args_list], ['103'])
        upsert_set(self.db, {'id': 'set_en', 'printed_total': 0, 'total': 141})
        self.db.commit()
        self.assertEqual(self.db.get(Set, 'set_en').printed_total, 103)
        self.assertEqual(self.db.get(Set, 'set_ja').printed_total, 0)

    def test_uploaded_images_win_even_during_download_and_refresh(self):
        card = self.card()
        variant = card.checklist_variants[1]

        def concurrent_upload(_):
            save_override(self.db, card.id, b"user image", "image/jpeg", variant.id)
            self.db.commit()
            return image_bytes(), "image/jpeg"

        with patch.object(provider, "load_index", return_value=[source()]), patch.object(provider, "download_image", side_effect=concurrent_upload):
            result, _ = self.run_job()
        self.assertEqual(result["downloaded"], 0)
        self.assertIsNone(get_image(self.db, card.id, variant.id))
        self.assertEqual(get_override(self.db, card.id, variant.id).data, b"user image")
        with patch.object(provider, "download_image") as download:
            self.run_job(replace=True)
        download.assert_not_called()
        self.assertEqual(record(self.db, variant.id)["status"], "manual")

    def test_dismissal_during_a_request_prevents_the_download_from_being_applied(self):
        card = self.card()
        variant = card.checklist_variants[1]

        def dismiss(_):
            save_record(self.db, variant, "dismissed", "Dismissed while fetching")
            self.db.commit()
            return image_bytes(), "image/jpeg"

        with patch.object(provider, "load_index", return_value=[source()]), patch.object(provider, "download_image", side_effect=dismiss):
            result, _ = self.run_job()
        self.assertEqual(result["downloaded"], 0)
        self.assertIsNone(get_image(self.db, card.id, variant.id))
        self.assertEqual(record(self.db, variant.id)["status"], "dismissed")

    def test_slice_yields_after_eight_and_resumes_without_repeating_downloads(self):
        cards = [self.card(index) for index in range(1, 11)]
        rows = [source(f"Bulbasaur [Reverse Holo] #{index}", f"bulbasaur-reverse-holo-{index}") for index in range(1, 11)]
        job = {"set_id": "set_en"}
        with patch.object(provider, "load_index", return_value=rows), patch.object(provider, "download_image", return_value=(image_bytes(), "image/jpeg")) as download:
            first = artwork.refresh_slice(self.db, job, lambda **values: job.update(values))
            self.assertTrue(first["more"])
            self.assertEqual(first["downloaded"], 8)
            final = artwork.refresh_slice(self.db, job, lambda **values: job.update(values))
        self.assertFalse(final["more"])
        self.assertEqual(final["downloaded"], 10)
        self.assertEqual(download.call_count, len(cards))

    def test_serving_precedence_and_snapshot_include_the_automatic_image(self):
        card = self.card()
        variant = card.checklist_variants[1]
        save_image(self.db, variant, image_bytes(), "image/jpeg", set_id="set_en")
        self.db.commit()
        payload = {"card": {"id": card.id}, "variant_id": variant.id}
        annotate_image_overrides(self.db, [payload])
        self.assertEqual(payload["image_source"], "pricecharting")
        response = self.client.get(payload["image_url"])
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.content, image_bytes())
        save_override(self.db, card.id, b"default upload", "image/jpeg")
        self.db.commit()
        self.assertEqual(self.client.get(payload["image_url"]).content, b"default upload")
        save_override(self.db, card.id, b"variant upload", "image/jpeg", variant.id)
        self.db.commit()
        self.assertEqual(self.client.get(payload["image_url"]).content, b"variant upload")
        snapshot = self.root / "portable.sqlite3"
        create_snapshot(self.engine, snapshot)
        restored = create_sqlite_engine(f"sqlite:///{snapshot.as_posix()}")
        with sessionmaker(bind=restored)() as db:
            self.assertEqual(get_image(db, card.id, variant.id).data, image_bytes())
            self.assertEqual(record(db, variant.id)["status"], "manual")
        restored.dispose()

    def test_api_auth_validation_review_upload_and_reset(self):
        card = self.card()
        variant = card.checklist_variants[1]
        for headers in ({}, self.trainer_headers):
            for method, path, data in [("GET", "/options", None), ("GET", "/reviews", None), ("POST", "/jobs", {"set_id": "set_en"}),
                                       ("POST", "/reviews", {"card_id": card.id, "variant_key": "reverse holo"}),
                                       ("PUT", f"/reviews/{variant.id}", {"action": "dismiss"})]:
                response = self.client.request(method, "/api/variant-artwork" + path, headers=headers, json=data)
                self.assertIn(response.status_code, (401, 403))
        response = self.client.post("/api/variant-artwork/reviews", json={"card_id": card.id, "variant_key": "reverse holo"}, headers=self.headers)
        self.assertEqual(response.status_code, 200, response.text)
        reviews = self.client.get("/api/variant-artwork/reviews", headers=self.headers).json()
        self.assertEqual(reviews["counts"]["review"], 1)
        self.assertEqual(reviews["items"][0]["variant"], "Reverse Holo")
        upload = self.client.put(f"/api/checklists/cards/{card.id}/image?variant_key=reverse%20holo", headers=self.headers,
                                 files={"file": ("corrected.jpg", image_bytes(), "image/jpeg")})
        self.assertEqual(upload.status_code, 200, upload.text)
        self.db.expire_all()
        self.assertEqual(record(self.db, variant.id)["status"], "manual")
        self.assertEqual(self.client.get("/api/variant-artwork/reviews?status=manual", headers=self.headers).json()["total"], 1)
        self.assertEqual(self.client.post("/api/variant-artwork/jobs", headers=self.headers,
                                         json={"set_id": "set_en", "set_url": "https://example.com/console/pokemon-test"}).status_code, 422)
        self.assertEqual(self.client.post("/api/variant-artwork/jobs", headers=self.headers,
                                         json={"set_id": "set_en", "main_total": 0}).status_code, 422)
        save_image(self.db, variant, b"automatic", "image/jpeg")
        self.db.commit()
        reset = self.client.put(f"/api/variant-artwork/reviews/{variant.id}", json={"action": "reset"}, headers=self.headers)
        self.assertEqual(reset.status_code, 200)
        self.db.expire_all()
        self.assertIsNone(get_image(self.db, card.id, variant.id))
        self.assertIsNotNone(get_override(self.db, card.id, variant.id))

    def test_api_job_freezes_configuration_and_uses_shared_queue(self):
        with patch("services.sync_jobs.enqueue", return_value={"status": "queued", "job_id": "test"}) as enqueue, patch("services.sync_jobs.kick") as kick:
            result = self.client.post("/api/variant-artwork/jobs", headers=self.headers,
                                      json={"set_id": "set_en", "main_total": 103, "set_url": URL})
        self.assertEqual(result.status_code, 200, result.text)
        self.assertEqual(enqueue.call_args.args[1], "variant_artwork")
        self.assertEqual(enqueue.call_args.kwargs["artwork_config"]["main_total"], 103)
        self.assertFalse(enqueue.call_args.kwargs["include_standard"])
        kick.assert_called_once()

    def test_api_all_collections_uses_one_coordinator_without_overwriting_set_configuration(self):
        with patch("services.sync_jobs.enqueue", return_value={"status": "queued", "job_id": "all-test"}) as enqueue, patch("services.sync_jobs.kick") as kick, patch("api.variant_artwork.save_configuration") as save:
            result = self.client.post("/api/variant-artwork/jobs", headers=self.headers,
                                      json={"set_id": None, "include_standard": True, "refresh": True})
        self.assertEqual(result.status_code, 200, result.text)
        enqueue.assert_called_once()
        self.assertEqual(enqueue.call_args.args[1], "variant_artwork")
        self.assertIsNone(enqueue.call_args.kwargs["set_id"])
        self.assertTrue(enqueue.call_args.kwargs["include_standard"])
        self.assertTrue(enqueue.call_args.kwargs["replace"])
        self.assertTrue(enqueue.call_args.kwargs["refresh_index"])
        self.assertNotIn("artwork_config", enqueue.call_args.kwargs)
        save.assert_not_called()
        kick.assert_called_once()
        invalid = self.client.post("/api/variant-artwork/jobs", headers=self.headers, json={"set_id": None, "set_url": URL})
        self.assertEqual(invalid.status_code, 422)

    def test_all_collections_propagates_companion_and_refresh_options(self):
        job = {"include_standard": True, "replace": True, "refresh_index": True}
        with patch.object(artwork, 'refresh_slice', return_value={"more": False}) as child:
            artwork.refresh_catalogue_slice(self.db, job, lambda **values: job.update(values))
        self.assertTrue(child.call_args.args[1]['include_standard'])
        self.assertTrue(child.call_args.args[1]['replace'])
        self.assertTrue(child.call_args.args[1]['refresh_index'])

    def test_worker_dispatch_and_cancellation_stop_the_next_download(self):
        self.card(1)
        self.card(2)
        queued = sync_jobs.enqueue(self.db, "variant_artwork", start=False, set_id="set_en")

        def download(_):
            sync_jobs.cancel(self.db, queued["job_id"])
            return image_bytes(), "image/jpeg"

        rows = [source(), source("Bulbasaur [Reverse Holo] #2", "bulbasaur-reverse-holo-2")]
        with patch.object(provider, "load_index", return_value=rows), patch.object(provider, "download_image", side_effect=download) as fetch:
            sync_jobs.drain(self.engine)
        self.assertEqual(fetch.call_count, 1)
        self.assertEqual(sync_jobs.state(self.db)["last"]["status"], "cancelled")

    def test_default_upload_and_reset_update_existing_review_statuses(self):
        card = self.card()
        variant = card.checklist_variants[1]
        save_image(self.db, variant, image_bytes(), "image/jpeg")
        self.db.commit()
        response = self.client.put(f"/api/checklists/cards/{card.id}/image", headers=self.headers,
                                   files={"file": ("corrected.jpg", image_bytes(), "image/jpeg")})
        self.assertEqual(response.status_code, 200)
        self.db.expire_all()
        self.assertEqual(record(self.db, variant.id)["status"], "manual")
        self.client.delete(f"/api/checklists/cards/{card.id}/image", headers=self.headers)
        self.db.expire_all()
        self.assertEqual(record(self.db, variant.id)["status"], "downloaded")

    def test_review_language_filter_and_upload_outside_review_clear_only_the_correct_language(self):
        english = self.card()
        japanese = self.card(2)
        japanese.lang = 'ja'; japanese.set_id = 'tcgc2'
        en_variant, ja_variant = english.checklist_variants[1], japanese.checklist_variants[1]
        save_record(self.db, en_variant, 'review', 'English uncertain', set_id='set_en')
        save_record(self.db, ja_variant, 'review', 'Japanese uncertain', set_id='set_ja')
        self.db.add(Setting(key='card_display_languages', value='en')); self.db.commit()
        response = self.client.get('/api/variant-artwork/reviews?lang=ja', headers=self.headers)
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()['total'], 1)
        self.assertEqual(response.json()['counts']['review'], 1)
        self.assertEqual(response.json()['items'][0]['card']['lang'], 'ja')
        options = self.client.get('/api/variant-artwork/options', headers=self.headers).json()
        self.assertIn('ja', options['languages'])
        # This is the normal card-image endpoint used by collections/binders,
        # not an action on the image-review API. Hidden downloaded languages
        # remain manageable from the administrator's review screen.
        upload = self.client.put(f'/api/checklists/cards/{japanese.id}/image?variant_key=reverse%20holo', headers=self.headers,
                                 files={'file': ('corrected.jpg', image_bytes(), 'image/jpeg')})
        self.assertEqual(upload.status_code, 200, upload.text)
        self.assertEqual(self.client.get('/api/variant-artwork/reviews?lang=ja', headers=self.headers).json()['total'], 0)
        self.assertEqual(self.client.get('/api/variant-artwork/reviews?lang=en', headers=self.headers).json()['total'], 1)
        self.assertEqual(self.client.get('/api/variant-artwork/reviews?lang=ja&status=manual', headers=self.headers).json()['total'], 1)
        self.assertEqual(self.client.get('/api/variant-artwork/reviews?lang=invalid', headers=self.headers).status_code, 422)
        self.db.expire_all()
        self.assertEqual(record(self.db, ja_variant.id)['status'], 'manual')
        self.assertEqual(record(self.db, en_variant.id)['status'], 'review')

    def test_review_regex_matches_individual_fields_and_combines_with_filters(self):
        english = self.card()
        japanese = self.card(2)
        japanese.name, japanese.lang, japanese.set_id = 'Ninetales', 'ja', 'tcgc2'
        for card in (english, japanese):
            save_record(self.db, card.checklist_variants[1], 'review', 'Check artwork', set_id='set_ja' if card.lang == 'ja' else 'set_en')
        save_record(self.db, english.checklist_variants[0], 'dismissed', 'Confirmed', set_id='set_en')
        self.db.commit()
        def search(q, **params):
            response = self.client.get('/api/variant-artwork/reviews', params={'q': q, 'regex': 'true', **params}, headers=self.headers)
            self.assertEqual(response.status_code, 200, response.text)
            return response.json()
        self.assertEqual(search('^bulbasaur$')['total'], 1)
        self.assertEqual(search('bulbasaur|ninetales')['total'], 2)
        self.assertEqual(search('^Reverse Holo$')['total'], 2)
        self.assertEqual(search('^Delta Reign$')['total'], 1)
        self.assertEqual(search('^1$')['total'], 1)
        self.assertEqual(search('^JA$')['items'][0]['card']['lang'], 'ja')
        filtered = search('bulbasaur|ninetales', lang='en', set_id='set_en', status='all')
        self.assertEqual(filtered['total'], 2)
        self.assertEqual(filtered['counts'], {'review': 1, 'dismissed': 1, 'manual': 0, 'downloaded': 0})
        self.assertEqual(search('bulbasaur|ninetales', lang='ja', set_id='set_en')['total'], 0)
        self.assertEqual(search('', lang='ja')['total'], 1)

    def test_review_regex_filters_before_counting_and_pagination(self):
        for number in range(1, 24):
            card = self.card(number)
            card.name = 'Bulbasaur' if number <= 21 else 'Ninetales'
            save_record(self.db, card.checklist_variants[1], 'review', 'Check', set_id='set_en')
        self.db.commit()
        params = {'regex': 'true', 'q': '^bulbasaur$', 'page': 2}
        response = self.client.get('/api/variant-artwork/reviews', params=params, headers=self.headers)
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()['total'], 21)
        self.assertEqual(response.json()['counts']['review'], 21)
        self.assertEqual(len(response.json()['items']), 1)
        self.assertEqual(response.json()['items'][0]['card']['name'], 'Bulbasaur')

    def test_review_search_remains_literal_by_default_and_regex_does_not_modify_records(self):
        card = self.card()
        card.name = 'Mr. Mime'
        save_record(self.db, card.checklist_variants[1], 'review', 'Keep this record', set_id='set_en')
        self.db.commit()
        before = [(row.key, row.value) for row in self.db.query(Setting).order_by(Setting.key)]
        for params, total in [({'q': 'Mr. Mime'}, 1), ({'q': 'Mr.*Mime'}, 0), ({'q': 'Mr.*Mime', 'regex': 'true'}, 1),
                              ({'q': 'Mr. Mime|Bulbasaur'}, 0), ({'q': 'Mr. Mime|Bulbasaur', 'regex': 'true'}, 1)]:
            response = self.client.get('/api/variant-artwork/reviews', params=params, headers=self.headers)
            self.assertEqual(response.status_code, 200, response.text)
            self.assertEqual(response.json()['total'], total)
        self.db.expire_all()
        self.assertEqual([(row.key, row.value) for row in self.db.query(Setting).order_by(Setting.key)], before)

    def test_review_regex_invalid_and_expensive_patterns_return_useful_errors(self):
        card = self.card()
        card.name = 'a' * 250 + '!'
        save_record(self.db, card.checklist_variants[1], 'review', 'Check', set_id='set_en')
        self.db.commit()
        for pattern, message in [('[', 'Invalid regular expression'), ('(a|aa)+$', 'Regex search took too long')]:
            response = self.client.get('/api/variant-artwork/reviews', params={'regex': 'true', 'q': pattern}, headers=self.headers)
            self.assertEqual(response.status_code, 422, response.text)
            self.assertIn(message, response.json()['detail'])
        self.assertEqual(self.client.get('/api/variant-artwork/reviews', params={'regex': 'true', 'q': 'a' * 256}, headers=self.headers).status_code, 422)
        self.assertIn(self.client.get('/api/variant-artwork/reviews', params={'regex': 'true'}, headers=self.trainer_headers).status_code, (401, 403))
        self.assertEqual(self.client.get('/api/variant-artwork/reviews', params={'regex': 'true'}).status_code, 401)

    def test_legacy_pending_review_with_an_existing_upload_is_effectively_resolved_without_writes(self):
        card = self.card()
        variant = card.checklist_variants[1]
        save_override(self.db, card.id, image_bytes(), 'image/jpeg', variant.id)
        save_record(self.db, variant, 'review', 'Legacy stale review')
        self.db.commit()
        response = self.client.get('/api/variant-artwork/reviews', headers=self.headers)
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()['total'], 0)
        self.assertEqual(response.json()['counts']['manual'], 1)
        uploaded = self.client.get('/api/variant-artwork/reviews?status=manual', headers=self.headers).json()
        self.assertEqual(uploaded['items'][0]['variant_id'], variant.id)
        self.db.expire_all()
        self.assertEqual(record(self.db, variant.id)['status'], 'review')  # Read-only reconciliation.

    def test_verified_seed_has_the_exact_dragon_frontiers_reverse_without_network(self):
        with patch.object(provider, "_request") as fetch:
            rows = provider.load_index(self.db, "https://www.pricecharting.com/console/pokemon-dragon-frontiers")
        fetch.assert_not_called()
        match, reason = provider.match_image(Card(name="Ninetales", number="008"), None, "reverse", rows, ["holo"])
        self.assertFalse(reason)
        self.assertEqual(match["url"], "https://www.pricecharting.com/game/pokemon-dragon-frontiers/ninetales-reverse-holo-8")
        self.assertGreater(len(rows), 150)

    def test_bundled_price_and_image_seeds_survive_an_empty_runtime_data_mount(self):
        from services import pricecharting_prices as prices

        bundled = Path(provider.__file__).resolve().parents[1] / 'static'
        app_root = self.root / 'mounted-app'
        (app_root / 'data').mkdir(parents=True)
        (app_root / 'static').mkdir()
        for name in ('pricecharting-artwork-index.json', 'pricecharting-prices.json'):
            shutil.copyfile(bundled / name, app_root / 'static' / name)
        prices._seeds.cache_clear()
        try:
            with patch.object(provider, '__file__', str(app_root / 'services' / 'pricecharting_artwork.py')), \
                 patch.object(prices, '__file__', str(app_root / 'services' / 'pricecharting_prices.py')), \
                 patch.object(provider, '_request') as fetch:
                rows = provider.load_index(self.db, 'https://www.pricecharting.com/console/pokemon-dragon-frontiers')
                self.assertGreater(len(rows), 150)
                self.assertIn('https://www.pricecharting.com/game/pokemon-dragon-frontiers/ninetales-reverse-holo-8', prices._seeds()['products'])
                fetch.assert_not_called()
                self.assertEqual(list((app_root / 'data').iterdir()), [])
        finally:
            prices._seeds.cache_clear()

    def test_main_sync_queues_and_refreshes_reverse_images_but_preserves_uploads_and_cutoff(self):
        card = self.card(1)
        uploaded = self.card(2)
        extra = self.card(104)
        reverse = card.checklist_variants[1]
        save_image(self.db, reverse, b"previous automatic image", "image/jpeg", set_id="set_en")
        save_override(self.db, uploaded.id, b"protected upload", "image/jpeg", uploaded.checklist_variants[1].id)
        self.db.commit()
        with patch("services.sync_jobs.kick"):
            response = self.client.post("/api/sync/", headers=self.headers)
        self.assertEqual(response.status_code, 200, response.text)
        queued = sync_jobs.state(self.db)["queue"]
        self.assertEqual(len(queued), 1)
        self.assertTrue(queued[0]["refresh_variant_artwork"])
        self.assertTrue(self.client.get("/api/sync/status", headers=self.headers).json()["is_running"])

        def download(_):
            status = self.client.get("/api/sync/status", headers=self.headers).json()
            self.assertTrue(status["is_running"])
            self.assertTrue(status["is_variant_artwork_running"])
            return image_bytes(), "image/jpeg"

        with patch("services.sync_service.perform_full_sync", return_value={"status": "success"}) as catalogue, \
             patch("services.catalogue_sync.refresh_slice", return_value={"more": False}), \
             patch.object(provider, "load_index", return_value=[source()]) as index, \
             patch.object(provider, "download_image", side_effect=download) as fetch:
            sync_jobs.drain(self.engine)
        catalogue.assert_called_once()
        fetch.assert_called_once_with(PHOTO)
        self.assertTrue(index.call_args.kwargs["refresh"])
        self.db.expire_all()
        self.assertEqual(get_image(self.db, card.id, reverse.id).data, image_bytes())
        self.assertIsNone(get_image(self.db, card.id, card.checklist_variants[0].id))
        self.assertIsNone(get_image(self.db, extra.id, extra.checklist_variants[1].id))
        self.assertEqual(get_override(self.db, uploaded.id, uploaded.checklist_variants[1].id).data, b"protected upload")
        self.assertFalse(self.client.get("/api/sync/status", headers=self.headers).json()["is_running"])

    def test_catalogue_wide_job_resumes_across_slices_and_more_than_forty_collections(self):
        cards = [self.card(index) for index in range(1, 11)]
        for index in range(42):
            self.db.add(Set(id=f"empty{index}_en", tcg_set_id=f"tcgc_empty{index}", name=f"Empty {index}", lang="en"))
        self.db.add(Set(id="disabled_ko", tcg_set_id="tcgc_ko", name="Disabled", lang="ko"))
        self.db.commit()
        job = {"replace": True, "refresh_index": True}
        rows = [source(f"Bulbasaur [Reverse Holo] #{index}", f"bulbasaur-reverse-holo-{index}") for index in range(1, 11)]
        iterations = 0
        with patch.object(provider, "load_index", return_value=rows) as load, patch.object(provider, "download_image", return_value=(image_bytes(), "image/jpeg")) as fetch:
            while True:
                result = artwork.refresh_slice(self.db, job, lambda **values: job.update(values))
                # Round-trip the durable job through JSON like a worker restart.
                job = json.loads(json.dumps(job))
                iterations += 1
                self.assertLess(iterations, 60)
                if not result["more"]:
                    break
        self.assertEqual(len(job["set_ids"]), 44)
        self.assertNotIn("disabled_ko", job["set_ids"])
        self.assertEqual(job["downloaded"], 10)
        self.assertEqual(fetch.call_count, len(cards))
        self.assertTrue(load.call_args_list[0].kwargs["refresh"])
        self.assertFalse(load.call_args_list[1].kwargs["refresh"])
        self.assertEqual(job["current"], job["total"])
        self.assertEqual(sync_jobs.state(self.db)["queue"], [])

    def test_price_only_and_scheduled_catalogue_jobs_do_not_enqueue_artwork(self):
        with patch("services.sync_jobs.kick"):
            self.assertEqual(self.client.post("/api/sync/prices", headers=self.headers).status_code, 200)
        sync_jobs.enqueue(self.db, "catalogue", start=False, automatic=True)
        with patch("services.sync_service.perform_price_sync", return_value={"status": "success"}), \
             patch("services.sync_service.perform_full_sync", return_value={"status": "success"}), \
             patch("services.catalogue_sync.refresh_slice", return_value={"more": False}), \
             patch.object(artwork, "refresh_slice") as images:
            sync_jobs.drain(self.engine)
        images.assert_not_called()

    def test_selected_collection_sync_limits_the_followup_to_that_collection(self):
        self.card()
        with patch("services.sync_jobs.kick"):
            response = self.client.post("/api/sync/jobs", headers=self.headers, json={"kind": "catalogue", "set_id": "set_en"})
        self.assertEqual(response.status_code, 200, response.text)
        with patch("services.sync_service.perform_full_sync", return_value={"status": "success"}), \
             patch("services.catalogue_sync.refresh_slice", return_value={"more": False}), \
             patch.object(provider, "load_index", return_value=[source()]) as index, \
             patch.object(provider, "download_image", return_value=(image_bytes(), "image/jpeg")) as download:
            sync_jobs.drain(self.engine)
        download.assert_called_once()
        index.assert_called_once()
        self.assertEqual(index.call_args.args[1], URL)


class PriceChartingProviderTests(unittest.TestCase):
    def test_exact_name_number_finish_and_variant_qualifiers(self):
        card = Card(name="Bulbasaur", number="001")
        rows = [source()]
        self.assertIsNotNone(provider.match_image(card, None, "reverse", rows, ["normal"])[0])
        self.assertIsNone(provider.match_image(Card(name="Bulbasaur", number="2"), None, "reverse", rows, ["normal"])[0])
        self.assertIsNone(provider.match_image(Card(name="Ivysaur", number="1"), None, "reverse", rows, ["normal"])[0])
        self.assertEqual(provider.parse_title("Alolan Vulpix V [Prize Pack] #33")["finish"], "special")
        self.assertEqual(provider.parse_title("Ninetales [Reverse Holo] #8")["finish"], "reverse")
        self.assertIsNone(provider.parse_title("Unnumbered card"))

    def test_whitelisted_urls_reject_lookalikes_queries_and_other_languages(self):
        for bad in ("http://www.pricecharting.com/console/pokemon-test", URL + "?sort=name", URL.replace(".com", ".com.evil.test")):
            with self.assertRaises(ValueError):
                provider.set_url(bad)
        for bad in (PHOTO.replace("storage.googleapis.com", "evil.test"), PHOTO + "?redirect=bad", PHOTO.replace("images.pricecharting.com", "another-bucket")):
            with self.assertRaises(ValueError):
                provider.image_url(bad)
        wrong_set = {"title": "Bulbasaur [Reverse Holo] #1", "url": "/game/pokemon-other-set/bulbasaur-1", "image_url": PHOTO}
        self.assertIsNone(provider.clean_record(wrong_set, URL))
        self.assertIsNotNone(source("Zinnia's Trust [Reverse Holo] #103", "zinnia%27s-trust-reverse-holo-103"))

    def test_public_grid_pagination_includes_cards_after_first_150(self):
        first = f'<div class="item" data-product="1"><div class="title"><a href="/game/pokemon-delta-reign/bulbasaur-reverse-holo-1">Bulbasaur [Reverse Holo] #1</a></div><div class="cover"><img src="{PHOTO}"></div></div><form class="js-next-page"><input name="cursor" value="150"></form>'
        requests = []

        def respond(request):
            requests.append(request)
            if request.url.params.get("format") == "json":
                return httpx.Response(200, json={"products": [{"consoleUri": "pokemon-delta-reign", "productUri": "bulbasaur-reverse-holo-103",
                                       "productName": "Bulbasaur [Reverse Holo] #103", "imageUri": PHOTO, "id": "2"}]})
            return httpx.Response(200, text=first)

        with httpx.Client(transport=httpx.MockTransport(respond)) as client, patch.object(provider, "_next_request", 0), patch.object(provider, "_blocked_until", 0), patch.object(provider.time, "sleep"):
            rows = provider.fetch_index(client, URL)
        self.assertEqual([row["number"] for row in rows], ["1", "103"])
        self.assertEqual(len(requests), 2)
        self.assertEqual(requests[1].url.params["cursor"], "150")

    def test_download_checks_image_shape_and_rejects_bad_content(self):
        def client(body, content_type="image/jpeg"):
            return httpx.Client(transport=httpx.MockTransport(lambda request: httpx.Response(200, content=body, headers={"Content-Type": content_type})))
        with client(image_bytes()) as http:
            data, content_type = provider.download_image(PHOTO, client=http)
            self.assertTrue(data)
            self.assertEqual(content_type, "image/jpeg")
        for body, mime in [(image_bytes(size=(80, 110)), "image/jpeg"), (b"not an image", "text/html"), (image_bytes(size=(700, 700)), "image/jpeg")]:
            with client(body, mime) as http, self.assertRaises(ValueError):
                provider.download_image(PHOTO, client=http)
