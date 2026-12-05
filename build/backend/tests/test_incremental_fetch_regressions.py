import datetime as dt
import hashlib
import json
from pathlib import Path
import unittest
from unittest.mock import patch

from services import card_image_files as files, catalogue_image_downloads as downloads, catalogue_sync, pricecharting_prices as pc
from services.artwork_review_search import ArtworkReviewPattern
from services.catalogue_prices import PricingContext
from models import Card, CardVariant, ImageCache, Set, Setting
import test_catalogue_prices as pricing_fixture
import test_card_image_files as image_fixture
import test_sync_jobs as sync_fixture
import test_pricecharting_prices as pc_fixture


class PreferredPriceTests(unittest.TestCase):
    setUp = pricing_fixture.CataloguePriceTests.setUp
    tearDown = pricing_fixture.CataloguePriceTests.tearDown

    def test_preference_manual_override_restore_and_guest_agree_without_replacing_sources(self):
        self.db.get(Setting, 'pricing_provider').value = 'tcgcollector'
        url = 'https://www.pricecharting.com/game/pokemon-base-set/ninetales-12'
        pc.write(self.db, pc.match_key(self.card.id, self.variant.name), {'url': url, 'status': 'matched'})
        pc.write(self.db, pc.PRODUCT_PREFIX + pc.digest(url), {'url': url, 'prices': {'Ungraded': '20'}, 'checked_at': pc.now()})
        self.db.commit()
        pricing = PricingContext(self.db)
        pricing.prepare([self.card])
        quote = pricing.variant(self.variant)
        self.assertEqual((quote['price_provider'], quote['source_amount']), ('PriceCharting', 20))
        self.assertEqual(self.client.put('/api/settings/', headers=self.headers, json={'preferred_price_source': 'tcgcollector'}).status_code, 200)
        self.assertEqual(PricingContext(self.db).variant(self.variant)['price_provider'], 'TCGCollector')
        path = f'/api/checklists/variants/{self.variant.id}/price'
        self.assertEqual(self.client.put(path, json={'amount': 5, 'currency': 'EUR'}).status_code, 401)
        response = self.client.put(path, headers=self.headers, json={'amount': 5, 'currency': 'EUR'})
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()['price_quote']['price_provider'], 'Manual')
        guest = self.client.get(f'/api/checklists/lists/{self.public.id}').json()['entries'][0]
        self.assertEqual(guest['price_quote']['amount'], 5)
        self.assertEqual(guest['price_quote']['price_provider'], 'Manual')
        self.db.refresh(self.variant)
        self.variant.name = 'Renamed Cosmos Holo'
        self.card.variants_detailed = [{**self.card.variants_detailed[0], 'label': self.variant.name}]
        self.db.commit()
        self.assertEqual(PricingContext(self.db).variant(self.variant)['amount'], 5)
        self.variant.name = 'Cosmos Holo'
        self.card.variants_detailed = [{**self.card.variants_detailed[0], 'label': self.variant.name}]
        self.db.commit()
        restored = self.client.put(path, headers=self.headers, json={'amount': None, 'currency': 'EUR'})
        self.assertEqual(restored.status_code, 200, restored.text)
        self.assertEqual(restored.json()['price_quote']['price_provider'], 'TCGCollector')
        self.db.expire_all()
        self.assertEqual(self.card.variants_detailed[0]['pricing']['tcgplayer']['marketPrice'], 100)
        self.assertEqual(pc.read(self.db, pc.PRODUCT_PREFIX + pc.digest(url), {})['prices']['Ungraded'], '20')
        for invalid in ('other', [], {}):
            self.assertEqual(self.client.put('/api/settings/', headers=self.headers, json={'preferred_price_source': invalid}).status_code, 422)
        # A missing preferred quote falls back to the other fetched source.
        self.db.query(Setting).filter(Setting.key == pc.PRODUCT_PREFIX + pc.digest(url)).delete()
        self.db.get(Setting, 'preferred_price_source').value = 'pricecharting'
        self.db.commit()
        self.assertEqual(PricingContext(self.db).variant(self.variant)['price_provider'], 'TCGCollector')


    def test_preloaded_prices_do_not_query_settings_again_for_each_summary_use(self):
        from sqlalchemy import event
        self.db.get(Setting, 'pricing_provider').value = 'tcgcollector'
        url = 'https://www.pricecharting.com/game/pokemon-base-set/ninetales-12'
        pc.write(self.db, pc.match_key(self.card.id, self.variant.name), {'url': url, 'status': 'matched'})
        pc.write(self.db, pc.PRODUCT_PREFIX + pc.digest(url), {'url': url, 'prices': {'Ungraded': '20'}, 'checked_at': pc.now()})
        self.db.commit()
        pricing = PricingContext(self.db)
        selects = []
        def capture(connection, cursor, statement, parameters, context, many):
            if statement.lstrip().upper().startswith('SELECT'):
                selects.append(statement)
        event.listen(self.engine, 'before_cursor_execute', capture)
        try:
            pricing.prepare([self.card])
            for _ in range(100):
                self.assertEqual(pricing.variant(self.variant)['price_provider'], 'PriceCharting')
        finally:
            event.remove(self.engine, 'before_cursor_execute', capture)
        self.assertLessEqual(len(selects), 12)


class CachedRawGuideScheduleTests(unittest.TestCase):
    setUp = pc_fixture.PriceChartingTests.setUp
    tearDown = pc_fixture.PriceChartingTests.tearDown
    cache = pc_fixture.PriceChartingTests.cache

    def test_daily_pricecharting_job_refreshes_existing_raw_matches_without_searching_other_variants(self):
        from services.catalogue_price_sync import scheduled_guide_ids
        from services.fetch_schedules import job_options
        from models import PriceHistory
        self.cache()
        self.pc_mode.stop()
        self.db.add(CardVariant(card=self.card, name='Unmatched holiday finish', normalized_name='holiday', is_custom=False))
        self.db.commit()
        ids, cached_only = scheduled_guide_ids(self.db)
        self.assertEqual(ids, {self.card.id})
        self.assertEqual(cached_only, {self.card.id})
        _kind, options = job_options(self.db, 'graded_prices', automatic=True)
        stamp = dt.datetime.now(dt.timezone.utc).isoformat()
        before = self.db.query(PriceHistory).count()
        with patch.object(pc, 'get_index', side_effect=AssertionError('Unmatched RAW variants must not be searched')), \
             patch.object(pc, '_update_price_variant', return_value=True) as update, patch.object(pc.website, 'check_available'):
            result = pc.refresh_details_slice(self.db, {**options, 'created_at': stamp}, lambda **values: None)
        self.assertEqual(result['updated'], 1)
        self.assertEqual(update.call_count, 2)
        self.assertIn(self.reverse.name, [call.args[2].name for call in update.call_args_list])
        self.assertNotIn('Unmatched holiday finish', [call.args[2].name for call in update.call_args_list])
        self.assertEqual(update.call_args.kwargs['refresh'], stamp)
        # A PC fetch must not fabricate a fresh TCGCollector history observation.
        self.assertEqual(self.db.query(PriceHistory).count(), before)


class IncrementalImageTests(unittest.TestCase):
    setUp = image_fixture.DiskImageTests.setUp
    tearDown = image_fixture.DiskImageTests.tearDown
    run_images = image_fixture.DiskImageTests.run_images

    def test_selected_reprint_collection_downloads_shared_primary_cards(self):
        self.db.add_all([Set(id='prize_en', tcg_set_id='prize', name='Play! Pokemon Prize Pack Series Two', lang='en'),
                         Setting(key='sync_manifest:prize_en', value=json.dumps([self.card.id]))])
        self.db.commit()
        with patch.object(downloads, 'fetch_image', return_value=image_fixture.photo('red')) as fetch:
            self.run_images({'set_id': 'prize_en'})
        self.assertEqual(fetch.call_count, 2)
        self.assertIsNone(self.db.get(Setting, downloads.CHECKPOINT_KEY))

    def test_automatic_runs_skip_saved_inventory_and_download_only_new_cards(self):
        self.card.updated_at = dt.datetime.utcnow() - dt.timedelta(minutes=5)
        self.db.commit()
        stamp = dt.datetime.now(dt.timezone.utc).isoformat()
        with patch.object(downloads, 'fetch_image', return_value=image_fixture.photo('red')):
            self.run_images({'created_at': stamp})
        self.assertIsNotNone(self.db.get(Setting, downloads.CHECKPOINT_KEY))
        with patch.object(downloads, 'download', side_effect=AssertionError('Unchanged images must not be inspected')):
            job = self.run_images({'automatic': True, 'created_at': dt.datetime.now(dt.timezone.utc).isoformat()})
        self.assertEqual(job['current'], 1)  # The small set-logo inventory only.
        self.db.add(Card(id='tcgc2_en', tcg_card_id='tcgc2', lang='en', name='New', images_small=image_fixture.SMALL + '?new', is_custom=False))
        self.db.commit()
        with patch.object(downloads, 'fetch_image', return_value=image_fixture.photo('blue')) as fetch:
            self.run_images({'automatic': True, 'created_at': dt.datetime.now(dt.timezone.utc).isoformat()})
        self.assertEqual(fetch.call_count, 1)  # Same URL deduplicated across sizes.

    def test_failed_image_does_not_force_next_run_to_scan_every_card(self):
        self.card.updated_at = dt.datetime.utcnow() - dt.timedelta(minutes=5)
        self.db.add(Card(id='tcgc2_en', tcg_card_id='tcgc2', lang='en', name='Unavailable', images_small=image_fixture.SMALL + '?bad', is_custom=False))
        self.db.commit()
        def fetch(client, url):
            if '?bad' in url:
                raise ValueError('Unavailable artwork')
            return image_fixture.photo('red')
        with patch.object(downloads, 'fetch_image', side_effect=fetch):
            self.run_images({'created_at': dt.datetime.now(dt.timezone.utc).isoformat()})
        with patch.object(downloads, 'fetch_image', return_value=image_fixture.photo('blue')) as retry:
            result = self.run_images({'automatic': True, 'created_at': dt.datetime.now(dt.timezone.utc).isoformat()})
        self.assertEqual(result['current'], 2)  # One failed card and one set, not all cards.
        self.assertEqual(retry.call_count, 1)

    def test_second_precision_sqlite_timestamps_at_the_checkpoint_are_not_skipped(self):
        stamp = dt.datetime(2030, 1, 1, 12, 0, 0, 900000)
        self.card.updated_at = stamp.replace(microsecond=0)
        self.db.add(Setting(key=downloads.CHECKPOINT_KEY, value=json.dumps({'at': stamp.isoformat() + 'Z', 'languages': ['en', 'ja']})))
        self.db.commit()
        rows = downloads._scope(self.db, {'automatic': True}, 'cards').all()
        self.assertEqual([card.id for card in rows], [self.card.id])

    def test_migration_copies_legacy_images_preserves_destination_and_never_writes_database(self):
        from scripts.migrate_card_images import migrate
        source, destination = self.root / 'legacy', self.root / 'data' / 'card-images'
        files.write('card:old:small', b'old', 'image/png', root=source)
        files.write('card:kept:small', b'source', 'image/png', root=source)
        files.write('card:kept:small', b'destination', 'image/png', root=destination)
        files.write('uploaded-art:corrected', b'old-photo', 'image/png', root=source)
        self.db.add(ImageCache(image_key='uploaded-art:corrected', data=b'current-photo', content_type='image/png'))
        self.db.commit()
        self.db.close()
        database = Path(self.engine.url.database)
        before = hashlib.sha256(database.read_bytes()).hexdigest()
        result = migrate(database, destination, [source])
        self.assertEqual(result['copied'], 2)
        self.assertEqual(files.read('card:old:small', root=destination)[0], b'old')
        self.assertEqual(files.read('card:kept:small', root=destination)[0], b'destination')
        self.assertEqual(files.read('uploaded-art:corrected', root=destination)[0], b'current-photo')
        self.assertEqual(hashlib.sha256(database.read_bytes()).hexdigest(), before)


class MetadataCheckTests(unittest.TestCase):
    setUp = sync_fixture.SyncJobsTests.setUp
    tearDown = sync_fixture.SyncJobsTests.tearDown
    card = sync_fixture.SyncJobsTests.card

    def test_successfully_checked_unavailable_fields_are_skipped_until_explicit_replace(self):
        card = self.card(1, complete=False)
        card.images_small = card.images_large = None
        self.db.commit()
        payload = {'id': card.tcg_card_id, 'category': 'Pokemon'}
        with patch('services.tcgcollector.card_detail', return_value=payload) as fetch:
            catalogue_sync.refresh_slice(self.db, {'groups': ['images'], 'automatic': True}, lambda **values: None)
            card.last_metadata_enrichment_attempt_at = dt.datetime.utcnow() - dt.timedelta(days=10)
            self.db.commit()
            result = catalogue_sync.refresh_slice(self.db, {'groups': ['images'], 'automatic': True}, lambda **values: None)
            self.assertEqual(result['current'], 0)
            self.assertEqual(fetch.call_count, 1)
            counts = catalogue_sync.coverage(self.db)['groups']['images']
            self.assertEqual((counts['pending'], counts['unavailable']), (0, 1))
            catalogue_sync.refresh_slice(self.db, {'groups': ['images'], 'replace': True}, lambda **values: None)
            self.assertEqual(fetch.call_count, 2)


class RegexBudgetTests(unittest.TestCase):
    def test_database_waits_do_not_exhaust_a_simple_pattern(self):
        pattern = ArtworkReviewPattern('^Normal$')
        clock = [0.0]
        def now():
            clock[0] += .000001
            return clock[0]
        with patch('services.artwork_review_search.monotonic', side_effect=now):
            for _ in range(20000):
                clock[0] += .01  # Slow I/O between rows is outside regex work.
                self.assertTrue(pattern.matches(['Not Normal', 'Normal']))
        self.assertGreater(pattern.remaining, 1.9)
