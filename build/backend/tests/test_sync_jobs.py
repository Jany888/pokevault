import copy
import datetime
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import httpx
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, event
from sqlalchemy.orm import sessionmaker

from api.auth import get_current_user
from api.sync import router
from database import Base, get_db
from models import Binder, Card, CardVariant, ChecklistEntry, ImageCache, Set, Setting, SyncLog, User, UserSetting
from services import sync_jobs, tcgcollector
from services.batch_prices import update_prices
from services.card_upsert import upsert_card_batch
from services.catalogue_sync import coverage, refresh_slice
from services.checklists import freeze_official_variants
from services.sync_service import _sync_set_card_catalogue, perform_price_sync


class SyncJobsTests(unittest.TestCase):
    def test_idle_recovery_does_not_create_queue_state_or_start_a_worker(self):
        from services.scheduler import resume_sync_queue
        with patch('database.SessionLocal', sessionmaker(bind=self.engine)), patch.object(sync_jobs, 'kick') as kick:
            resume_sync_queue()
        kick.assert_not_called()
        self.assertIsNone(self.db.get(Setting, sync_jobs.STATE_KEY))

    def test_recovery_respects_provider_and_image_cooldowns_but_allows_other_work(self):
        base = {'queue': [], 'active': None, 'last': None, 'paused_until': 0}
        cases = [
            ([{'kind': 'metadata', 'not_before': 1001}], {}, False),
            ([{'kind': 'metadata'}], {'paused_until': 1001}, False),
            ([{'kind': 'catalogue_images'}], {'image_paused_until': 1001}, False),
            ([{'kind': 'variant_artwork', 'provider_reason': 'cloudflare', 'not_before': 1001}, {'kind': 'pricecharting_details'}], {}, False),
            ([{'kind': 'variant_artwork', 'provider_reason': 'cloudflare', 'not_before': 1001}, {'kind': 'metadata'}], {}, True),
            ([{'kind': 'catalogue_images'}, {'kind': 'prices'}], {'image_paused_until': 1001}, True),
            ([{'kind': 'metadata', 'not_before': 1000}], {}, True),
            ([], {'active': {'kind': 'metadata'}}, True),
        ]
        for queue, extra, expected in cases:
            value = {**base, 'queue': queue, **extra}
            with self.subTest(value=value):
                sync_jobs._write(self.db, sync_jobs.STATE_KEY, value)
                before = self.db.get(Setting, sync_jobs.STATE_KEY).value
                with patch.object(sync_jobs.time, 'time', return_value=1000):
                    self.assertEqual(sync_jobs.has_runnable_work(self.db), expected)
                self.assertEqual(self.db.get(Setting, sync_jobs.STATE_KEY).value, before)

    def test_recovery_starts_ready_work_only_after_its_wait_expires(self):
        from services.scheduler import resume_sync_queue
        sync_jobs._write(self.db, sync_jobs.STATE_KEY, {'queue': [{'kind': 'metadata', 'not_before': 1001}], 'active': None, 'last': None, 'paused_until': 0})
        with patch('database.SessionLocal', sessionmaker(bind=self.engine)), patch.object(sync_jobs, 'kick') as kick:
            with patch.object(sync_jobs.time, 'time', return_value=1000):
                resume_sync_queue()
            kick.assert_not_called()
            with patch.object(sync_jobs.time, 'time', return_value=1001):
                resume_sync_queue()
            kick.assert_called_once_with(self.engine)

    def test_recovery_repairs_interrupted_history_without_queued_work(self):
        from services.scheduler import resume_sync_queue
        record = SyncLog(sync_type='full', status='running')
        self.db.add(record)
        self.db.commit()
        with patch('database.SessionLocal', sessionmaker(bind=self.engine)), \
             patch('services.sync_service.full_sync_is_running', return_value=False), \
             patch.object(sync_jobs, 'kick', side_effect=sync_jobs.drain) as kick:
            resume_sync_queue()
        kick.assert_called_once_with(self.engine)
        self.db.refresh(record)
        self.assertEqual(record.status, 'error')
        self.assertIsNotNone(record.finished_at)
        self.assertFalse(sync_jobs.has_runnable_work(self.db))

    def test_recovery_leaves_live_legacy_history_alone(self):
        self.db.add(SyncLog(sync_type='full', status='running'))
        self.db.commit()
        with patch('services.sync_service.full_sync_is_running', return_value=True):
            self.assertFalse(sync_jobs.has_runnable_work(self.db))

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.engine = create_engine(f"sqlite:///{Path(self.temp.name).as_posix()}/test.sqlite3", connect_args={"check_same_thread": False})
        Base.metadata.create_all(self.engine)
        self.db = sessionmaker(bind=self.engine, autoflush=False)()
        self.db.add(Setting(key="pricing_provider", value="legacy"))
        self.db.add_all([Setting(key="tcgdex_sync_languages", value="en"), Set(id="set_en", tcg_set_id="tcgc1", name="Set", lang="en", total=1)])
        self.db.commit()

    def tearDown(self):
        self.db.close()
        self.engine.dispose()
        self.temp.cleanup()

    def card(self, index=1, complete=True):
        card = Card(id=f"tcgc{index}_en", tcg_card_id=f"tcgc{index}", name="Bulbasaur", number=str(index), lang="en", set_id="tcgc1", is_custom=False,
                    supertype="Pokemon" if complete else None, dex_ids=[1] if complete else None, cardmarket_products=[] if complete else None,
                    images_small="https://image.test/small", images_large="https://image.test/large", custom_image_url="https://image.test/my-photo",
                    variants_detailed=[{"variantId": "tcgc:363", "type": "holo", "label": "Normal Holo", "pricing": {"tcgplayer": {"unit": "USD", "marketPrice": 2}}}])
        freeze_official_variants(card)
        self.db.add(card)
        self.db.commit()
        return card

    def test_batch_prices_use_three_requests_for_53_cards_and_preserve_metadata_and_custom_entries(self):
        cards = [self.card(index) for index in range(1, 54)]
        custom = CardVariant(card=cards[0], name="My finish", normalized_name="my finish", is_custom=True, price_override=99)
        self.db.add(custom)
        self.db.commit()
        requests = []
        def respond(keys, **kwargs):
            requests.append(keys)
            return {key: [{"cardVariantTypeId": 363, "sourceName": "TCGplayer", "marketPrice": 1234}] for key in keys}
        with patch("services.tcgcollector.price_details", side_effect=respond), patch("services.pokemon_api.get_card") as html:
            updated = update_prices(self.db, [card.id for card in cards])
        self.assertEqual([len(batch) for batch in requests], [24, 24, 5])
        self.assertEqual(len(updated), 53)
        html.assert_not_called()
        self.assertEqual(cards[0].name, "Bulbasaur")
        self.assertEqual(cards[0].set_id, "tcgc1")
        self.assertEqual(cards[0].custom_image_url, "https://image.test/my-photo")
        self.assertEqual(cards[0].checklist_variants[0].source_pricing["tcgplayer"]["marketPrice"], 12.34)
        self.assertEqual(custom.price_override, 99)
        self.assertIsNotNone(cards[0].last_price_sync_success_at)

    def test_missing_prices_keep_good_cached_quotes(self):
        card = self.card()
        with patch("services.tcgcollector.price_details", return_value={}):
            self.assertEqual(update_prices(self.db, [card.id]), [])
        self.assertEqual(card.variants_detailed[0]["pricing"]["tcgplayer"]["marketPrice"], 2)
        self.assertIsNotNone(card.last_price_sync_attempt_at)
        self.assertIsNone(card.last_price_sync_success_at)

    def test_native_variant_quotes_do_not_relabel_retained_english_fallback_fields_as_native(self):
        card = self.card()
        card.price_source_lang = "en"
        card.price_trend = 100
        self.db.commit()
        with patch("services.tcgcollector.price_details", return_value={"tcgc1": [{"cardVariantTypeId": 363, "sourceName": "TCGplayer", "marketPrice": 1234}]}):
            update_prices(self.db, [card.id])
        self.assertEqual(card.price_source_lang, "en")
        self.assertEqual(card.price_trend, 100)
        self.assertEqual(card.checklist_variants[0].source_pricing["tcgplayer"]["marketPrice"], 12.34)

    def test_localized_fallback_rows_do_not_fetch_the_english_source_as_native_prices(self):
        card = self.card()
        card.lang = "ja"
        card.data_source_lang = "en"
        card.price_source_lang = "en"
        self.db.commit()
        with patch("services.tcgcollector.price_details", return_value={}) as fetch:
            update_prices(self.db, [card.id])
        self.assertEqual(fetch.call_args.args[0], [])
        self.assertEqual(card.price_source_lang, "en")

    def test_price_retry_skips_already_committed_batches(self):
        for index in range(1, 31):
            self.card(index)
        started = datetime.datetime.utcnow()
        successful = []
        calls = []
        def respond(keys, **kwargs):
            calls.append(list(keys))
            if len(calls) == 2:
                raise httpx.ConnectError("temporary failure")
            successful.extend(keys)
            return {key: [{"cardVariantTypeId": 363, "sourceName": "TCGplayer", "marketPrice": 500}] for key in keys}
        with patch("services.tcgcollector.price_details", side_effect=respond), patch("services.sync_service.check_wishlist_alerts"), patch("services.sync_service.take_portfolio_snapshot"):
            with self.assertRaises(httpx.ConnectError):
                perform_price_sync(self.db, all_cards=True, checked_after=started)
            perform_price_sync(self.db, all_cards=True, checked_after=started)
        self.assertEqual(len(successful), 30)
        self.assertEqual(len(set(successful)), 30)
        self.assertEqual([len(keys) for keys in calls], [24, 6, 6])

    def test_complete_metadata_is_never_refetched_automatically(self):
        self.card()
        with patch("services.tcgcollector.card_detail") as fetch:
            result = refresh_slice(self.db, {"groups": ["metadata", "images", "variants"]}, lambda **values: None)
        self.assertEqual(result["current"], 0)
        fetch.assert_not_called()
        self.assertEqual(coverage(self.db)["groups"]["metadata"], {"complete": 1, "missing": 0, "pending": 0, "unavailable": 0})

    def test_owned_cards_are_filled_before_preferred_and_untracked_cards(self):
        first, preferred, owned = [self.card(index, complete=False) for index in (1, 2, 3)]
        user = User(username="owner", role="admin", hashed_password="unused")
        self.db.add(user)
        self.db.flush()
        self.db.add(UserSetting(user_id=user.id, key="pokedex:en:grouped:1", value=json.dumps({"preferred_card_id": preferred.id})))
        binder = Binder(user_id=user.id, name="Owned", binder_type="binder")
        binder.checklist_entries.append(ChecklistEntry(variant=owned.checklist_variants[0], required_quantity=2, owned_quantity=1))
        self.db.add(binder)
        self.db.commit()
        with patch("services.tcgcollector.card_detail", return_value={"id": owned.tcg_card_id, "category": "Pokemon", "dexId": [1]}) as fetch:
            refresh_slice(self.db, {"groups": ["metadata"], "automatic": True}, lambda **values: None, limit=1)
        self.assertEqual(fetch.call_args.args[0], owned.tcg_card_id)

    def test_set_manifest_keeps_shared_cards_in_scope_and_avoids_reimporting_complete_sets(self):
        card = self.card()
        card.set_id = "another-source-list"
        self.db.add(Setting(key="sync_manifest:set_en", value=json.dumps([card.id])))
        self.db.commit()
        self.assertEqual(coverage(self.db, set_id="set_en")["cards"], 1)
        with patch("services.sync_service._get_set_cards_for_sync") as fetch:
            _sync_set_card_catalogue(self.db, [self.db.get(Set, "set_en")], card_list_cache={}, complete_set_refresh_limit=0)
        fetch.assert_not_called()

    def test_selected_image_replacement_does_not_change_metadata_prices_or_uploaded_art(self):
        card = self.card()
        from services.card_image_overrides import image_key
        self.db.add_all([
            ImageCache(image_key=f"card:{card.id}:small:" + "a" * 40, data=b"cached", content_type="image/jpeg"),
            ImageCache(image_key=image_key(card.id), data=b"uploaded", content_type="image/jpeg"),
        ])
        self.db.commit()
        before = copy.deepcopy(card.variants_detailed)
        with patch("services.tcgcollector.card_detail", return_value={"id": "tcgc1", "name": "Changed name", "category": "Pokemon", "images_small": "https://new.test/small", "images_large": "https://new.test/large"}) as fetch:
            refresh_slice(self.db, {"groups": ["images"], "replace": True, "set_id": "set_en"}, lambda **values: None)
        fetch.assert_called_once_with("tcgc1", "en", prices=False)
        self.assertEqual(card.name, "Bulbasaur")
        self.assertEqual(card.images_large, "https://new.test/large")
        self.assertEqual(card.custom_image_url, "https://image.test/my-photo")
        self.assertEqual(card.variants_detailed, before)
        self.assertEqual(self.db.query(ImageCache).count(), 1)
        self.assertEqual(self.db.query(ImageCache).one().data, b"uploaded")

    def test_manual_fill_can_fetch_one_group_without_delaying_other_missing_groups(self):
        card = self.card(complete=False)
        card.images_large = None
        card.last_metadata_enrichment_attempt_at = datetime.datetime.utcnow()
        self.db.commit()
        with patch("services.tcgcollector.card_detail", return_value={"id": "tcgc1", "category": "Pokemon", "images_large": "https://new.test/large"}) as fetch:
            result = refresh_slice(self.db, {"groups": ["images"]}, lambda **values: None)
        self.assertEqual(fetch.call_count, 1)
        self.assertEqual(result["cursor"], card.id)
        self.assertEqual(card.images_large, "https://new.test/large")
        self.assertIsNone(card.supertype)
        self.assertIsNone(card.last_metadata_enrichment_attempt_at)

    def test_filling_missing_details_preserves_complete_fields_and_other_data_groups(self):
        card = self.card(complete=False)
        before = copy.deepcopy(card.variants_detailed)
        with patch("services.tcgcollector.card_detail", return_value={"id": "tcgc1", "name": "Upstream renamed card", "category": "Pokemon", "dexId": [1], "images_large": "https://new.test/changed"}):
            refresh_slice(self.db, {"groups": ["metadata", "images", "variants"]}, lambda **values: None)
        self.assertEqual(card.name, "Bulbasaur")
        self.assertEqual(card.supertype, "Pokemon")
        self.assertEqual(card.dex_ids, [1])
        self.assertEqual(card.images_large, "https://image.test/large")
        self.assertEqual(card.variants_detailed, before)

    def test_variant_replacement_keeps_existing_ids_prices_and_custom_finishes(self):
        card = self.card()
        original = card.checklist_variants[0]
        original_id = original.id
        custom = CardVariant(card=card, name="Custom", normalized_name="custom", is_custom=True, price_override=99)
        self.db.add(custom)
        self.db.commit()
        with patch("services.tcgcollector.card_detail", return_value={"id": "tcgc1", "category": "Pokemon", "name": "Bulbasaur", "variants_detailed": [
            {"variantId": "tcgc:363", "type": "holo", "label": "Corrected source label"},
            {"variantId": "tcgc:388", "type": "normal", "label": "New finish"},
        ]}):
            refresh_slice(self.db, {"groups": ["variants"], "replace": True}, lambda **values: None)
        self.assertEqual(original.id, original_id)
        self.assertEqual(original.name, "Corrected source label")
        self.assertEqual(original.source_pricing["tcgplayer"]["marketPrice"], 2)
        self.assertEqual(custom.price_override, 99)
        self.assertEqual(len(card.checklist_variants), 3)

    def test_failed_connection_is_retryable_without_waiting_seven_days(self):
        card = self.card(complete=False)
        with patch("services.tcgcollector.card_detail", side_effect=httpx.ConnectError("offline")):
            with self.assertRaises(httpx.ConnectError):
                refresh_slice(self.db, {"groups": ["metadata"]}, lambda **values: None)
        self.assertIsNone(card.last_metadata_enrichment_attempt_at)

    def test_metadata_slices_yield_to_prices_and_queue_is_deduplicated(self):
        first = sync_jobs.enqueue(self.db, "metadata", groups=["metadata"], start=False)
        same = sync_jobs.enqueue(self.db, "metadata", groups=["metadata"], start=False)
        self.assertEqual(first["job_id"], same["job_id"])
        sync_jobs.enqueue(self.db, "prices", start=False)
        order = []
        def metadata(db, job, progress):
            order.append("metadata")
            return {"more": order.count("metadata") == 1, "current": 40}
        def prices(*args, **kwargs):
            order.append("prices")
            return {"status": "success"}
        with patch("services.catalogue_sync.refresh_slice", side_effect=metadata), patch("services.sync_service.perform_price_sync", side_effect=prices):
            sync_jobs.drain(self.engine)
        self.assertEqual(order, ["metadata", "prices", "metadata"])
        self.assertEqual(sync_jobs.state(self.db)["queue"], [])
        self.assertNotIn("error", sync_jobs.state(self.db)["last"])
        self.assertEqual(sync_jobs.state(self.db)["last"]["status"], "complete")

    def test_interrupted_job_resumes_and_cancelled_job_does_not_fetch(self):
        sync_jobs.enqueue(self.db, "metadata", replace=True, start=False)
        state = sync_jobs.state(self.db)
        state["active"] = state["queue"].pop()
        state["active"]["cursor"] = "tcgc20_en"
        sync_jobs._write(self.db, sync_jobs.STATE_KEY, state)
        restarted_engine = create_engine(self.engine.url)
        try:
            with patch("services.catalogue_sync.refresh_slice", return_value={"more": False}) as run:
                sync_jobs.drain(restarted_engine)
        finally:
            restarted_engine.dispose()
        self.assertEqual(run.call_args.args[1]["cursor"], "tcgc20_en")
        job = sync_jobs.enqueue(self.db, "prices", start=False)
        sync_jobs.cancel(self.db, job["job_id"])
        with patch("services.sync_service.perform_price_sync") as fetch:
            sync_jobs.drain(self.engine)
        fetch.assert_not_called()

    def test_active_cancellation_stops_before_another_request(self):
        queued = sync_jobs.enqueue(self.db, "prices", start=False)
        def request(db, **kwargs):
            sync_jobs.cancel(db, queued["job_id"])
            kwargs["progress"](phase="prices", current=24, total=48)
            self.fail("Cancelled job continued")
        with patch("services.sync_service.perform_price_sync", side_effect=request):
            sync_jobs.drain(self.engine)
        self.assertEqual(sync_jobs.state(self.db)["last"]["status"], "cancelled")

    def test_network_pause_keeps_pending_work_and_survives_new_worker(self):
        sync_jobs.enqueue(self.db, "prices", start=False)
        with patch("services.sync_service.perform_price_sync", side_effect=tcgcollector.CollectorUnavailable("wait")) as fetch:
            sync_jobs.drain(self.engine)
            sync_jobs.drain(self.engine)
        self.assertEqual(fetch.call_count, 1)
        state = sync_jobs.state(self.db)
        self.assertTrue(state["paused_until"])
        self.assertEqual(len(state["queue"]), 1)

    def test_disabling_automatic_metadata_preserves_manual_refresh_jobs(self):
        sync_jobs.enqueue(self.db, "metadata", automatic=True, start=False)
        sync_jobs.enqueue(self.db, "metadata", replace=True, start=False)
        sync_jobs.save_policy(self.db, {"automatic_metadata": False})
        self.assertEqual(len(sync_jobs.state(self.db)["queue"]), 1)
        self.assertEqual(sync_jobs.enqueue(self.db, "metadata", automatic=True, start=False), {"status": "disabled"})

    def test_pricecharting_refusal_waits_durably_without_pausing_other_providers(self):
        import time
        from services.pricecharting_artwork import PriceChartingBlocked
        first = sync_jobs.enqueue(self.db, "variant_artwork", set_id="set_en", start=False)
        sync_jobs.enqueue(self.db, "prices", start=False)
        blocked = PriceChartingBlocked("cloudflare_challenge", 403, time.time() + 3600)
        def artwork(db, job, progress):
            progress(prepared=True, current=8, total=12)
            raise blocked
        with patch("services.variant_artwork.refresh_slice", side_effect=artwork) as images, \
             patch("services.sync_service.perform_price_sync", return_value={"more": False}) as prices:
            sync_jobs.drain(self.engine)
            sync_jobs.drain(self.engine)
        self.assertEqual(images.call_count, 1)
        prices.assert_called_once()
        state = sync_jobs.state(self.db)
        self.assertEqual(state["paused_until"], 0)
        waiting, = state["queue"]
        self.assertEqual(waiting["id"], first["job_id"])
        self.assertEqual(waiting["current"], 8)
        self.assertEqual(waiting["not_before"], blocked.retry_at)
        self.assertEqual(waiting["status"], "waiting")
        state["queue"][0]["not_before"] = time.time() - 1
        sync_jobs._write(self.db, sync_jobs.STATE_KEY, state)
        restarted = create_engine(self.engine.url)
        try:
            with patch("services.variant_artwork.refresh_slice", return_value={"more": False}) as resumed:
                sync_jobs.drain(restarted)
            self.assertEqual(resumed.call_args.args[1]["current"], 8)
        finally:
            restarted.dispose()
        self.assertEqual(sync_jobs.state(self.db)["queue"], [])

    def test_persisted_provider_pause_also_defers_new_pricecharting_jobs(self):
        import time
        sync_jobs.enqueue(self.db, "variant_artwork", set_id="set_en", start=False)
        state = sync_jobs.state(self.db)
        state["queue"][0].update(status="waiting", not_before=time.time() + 3600,
                                  provider_reason="cloudflare_challenge", provider_status=403)
        sync_jobs._write(self.db, sync_jobs.STATE_KEY, state)
        sync_jobs.enqueue(self.db, "pricecharting_details", card_ids=["tcgc1_en"], start=False)
        sync_jobs.enqueue(self.db, "prices", start=False)
        with patch("services.variant_artwork.refresh_slice") as images, \
             patch("services.pricecharting_prices.refresh_details_slice") as guides, \
             patch("services.sync_service.perform_price_sync", return_value={"more": False}) as raw:
            sync_jobs.drain(self.engine)
        images.assert_not_called()
        guides.assert_not_called()
        raw.assert_called_once()
        self.assertEqual(len(sync_jobs.state(self.db)["queue"]), 2)

    def test_catalogue_sync_also_queues_disk_image_downloads(self):
        sync_jobs.enqueue(self.db, 'catalogue', start=False, set_id='set_en')
        with patch('services.sync_service.perform_full_sync', return_value={'status': 'success'}), \
             patch('services.catalogue_image_downloads.refresh_slice', return_value={'more': False}) as images, \
             patch('services.sync_service.perform_price_sync', return_value={'more': False}), \
             patch('services.catalogue_sync.refresh_slice', return_value={'more': False}):
            sync_jobs.drain(self.engine)
        self.assertTrue(images.called)
        self.assertEqual(images.call_args_list[0].args[1]['set_id'], 'set_en')

    def test_image_source_pause_preserves_checkpoint_without_blocking_prices(self):
        from services.catalogue_image_downloads import ImagesUnavailable
        sync_jobs.enqueue(self.db, 'catalogue_images', start=False)
        sync_jobs.enqueue(self.db, 'prices', start=False)
        def fail(db, job, progress):
            progress(image_phase='cards', cursor='tcgc005_en', current=5)
            raise ImagesUnavailable(600)
        with patch('services.catalogue_image_downloads.refresh_slice', side_effect=fail) as images, \
             patch('services.sync_service.perform_price_sync', return_value={'more': False}) as prices:
            sync_jobs.drain(self.engine)
            sync_jobs.drain(self.engine)
        images.assert_called_once()
        prices.assert_called_once()
        waiting, = sync_jobs.state(self.db)['queue']
        self.assertEqual(waiting['cursor'], 'tcgc005_en')
        self.assertEqual(waiting['status'], 'waiting')
        self.assertGreater(waiting['not_before'], 0)

    def test_catalogue_batch_import_uses_bounded_queries_and_preserves_images(self):
        self.card()
        selects = []
        def record(conn, cursor, statement, *args):
            if statement.lstrip().upper().startswith("SELECT"):
                selects.append(statement)
        event.listen(self.engine, "before_cursor_execute", record)
        try:
            upsert_card_batch(self.db, [{"id": f"tcgc{index}_en", "tcg_card_id": f"tcgc{index}", "name": "Bulbasaur", "lang": "en", "set_id": "tcgc1"} for index in range(1, 101)])
        finally:
            event.remove(self.engine, "before_cursor_execute", record)
        self.assertLessEqual(len(selects), 4)
        self.assertEqual(self.db.get(Card, "tcgc1_en").custom_image_url, "https://image.test/my-photo")

    def test_upcoming_empty_set_populates_when_cards_arrive(self):
        upcoming = self.db.get(Set, "set_en")
        upcoming.total = 0
        self.db.commit()
        with patch("services.sync_service._get_set_cards_for_sync", return_value=[]):
            _sync_set_card_catalogue(self.db, [upcoming], card_list_cache={}, complete_set_refresh_limit=0)
        upcoming.total = 1
        self.db.commit()
        with patch("services.sync_service._get_set_cards_for_sync", return_value=[{"id": "tcgc1", "name": "Bulbasaur", "localId": "001"}]):
            _sync_set_card_catalogue(self.db, [upcoming], card_list_cache={}, complete_set_refresh_limit=0)
        self.assertIsNotNone(self.db.get(Card, "tcgc1_en"))
        with patch("services.sync_service._get_set_cards_for_sync") as fetch:
            _sync_set_card_catalogue(self.db, [upcoming], card_list_cache={}, complete_set_refresh_limit=0)
        fetch.assert_not_called()

    def test_admin_job_controls_validate_scope_and_reject_other_users(self):
        user = User(id=1, username="admin", role="admin", hashed_password="unused")
        app = FastAPI()
        app.include_router(router, prefix="/api/sync")
        app.dependency_overrides[get_db] = lambda: self.db
        app.dependency_overrides[get_current_user] = lambda: user
        with TestClient(app) as client, patch("services.sync_jobs.kick"):
            self.assertEqual(client.get("/api/sync/coverage").status_code, 200)
            self.assertEqual(client.post("/api/sync/jobs", json={"kind": "metadata", "groups": ["invalid"]}).status_code, 422)
            self.assertEqual(client.post("/api/sync/jobs", json={"kind": "metadata", "set_id": "unknown"}).status_code, 422)
            response = client.post("/api/sync/jobs", json={"kind": "metadata", "groups": ["images"], "replace": True, "set_id": "set_en"})
            self.assertEqual(response.status_code, 200, response.text)
            self.assertEqual(sync_jobs.state(self.db)["queue"][0]["groups"], ["images"])
            user.role = "trainer"
            self.assertEqual(client.get("/api/sync/coverage").status_code, 403)
            self.assertEqual(client.post("/api/sync/prices").status_code, 403)
