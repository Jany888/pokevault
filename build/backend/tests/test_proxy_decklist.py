"""Fast unit tests for PTCGL / Limitless decklist parsing and indexed public-catalogue resolution."""

import datetime as dt
import time
import unittest

from sqlalchemy.orm import sessionmaker

from models import Base, Card, CardVariant, ImageCache, Set, Setting
from services.card_image_overrides import image_key as override_image_key
from services.decklist_resolver import (
    MAX_DECKLIST_CHARS,
    MAX_DECKLIST_LINES,
    parse_decklist_lines,
    resolve_decklist,
    search_proxy_cards,
)
from services.sqlite_database import create_sqlite_engine


class ProxyDecklistResolverTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.engine = create_sqlite_engine('sqlite:///:memory:')
        Base.metadata.create_all(cls.engine)
        cls.Session = sessionmaker(bind=cls.engine)

        with cls.Session() as db:
            db.add(Setting(key='card_display_languages', value='en,ja'))

            # Production-style TCGCollector set with composite id + abbreviation='OBF'
            s_obf = Set(
                id='tcgc300_en',
                tcg_set_id='tcgc300',
                name='Obsidian Flames',
                abbreviation='OBF',
                series='Scarlet & Violet',
                release_date='2023-08-11',
                printed_total=197,
                lang='en',
            )
            # Production-style set with NO abbreviation stored (must still match 'PAL' via canonical set name!)
            s_pal_en = Set(
                id='tcgc200_en',
                tcg_set_id='tcgc200',
                name='Paldea Evolved',
                abbreviation=None,
                series='Scarlet & Violet',
                release_date='2023-06-09',
                printed_total=193,
                lang='en',
            )
            s_pal_ja = Set(
                id='tcgc200_ja',
                tcg_set_id='tcgc200',
                name='Paldea Evolved',
                abbreviation='PAL',
                series='Scarlet & Violet',
                release_date='2023-06-09',
                printed_total=193,
                lang='ja',
            )
            s_sve = Set(
                id='sve_en',
                tcg_set_id='sve',
                name='Scarlet & Violet Energies',
                abbreviation='SVE',
                series='Scarlet & Violet',
                release_date='2023-03-31',
                printed_total=8,
                lang='en',
            )
            # Newer 2026 set containing Pikachu (must NOT hijack explicit OBF requests!)
            s_30th = Set(
                id='30th_en',
                tcg_set_id='30th',
                name='30th Celebration',
                abbreviation='30TH',
                series='Special',
                release_date='2026-02-27',
                printed_total=30,
                lang='en',
            )
            db.add_all([s_obf, s_pal_en, s_pal_ja, s_sve, s_30th])
            db.flush()

            cards = [
                Card(
                    id='tcgc300-025_en',
                    set_id='tcgc300',
                    name='Scovillain',
                    number='025',
                    rarity='Uncommon',
                    lang='en',
                    is_custom=False,
                ),
                Card(
                    id='tcgc300-026_en',
                    set_id='tcgc300',
                    name='Charmander',
                    number='026',
                    rarity='Common',
                    lang='en',
                    is_custom=False,
                    images_small='https://example.test/char-s.png',
                    images_large='https://example.test/char-l.png',
                ),
                Card(
                    id='tcgc300-125_en',
                    set_id='tcgc300',
                    name='Charizard ex',
                    number='125',
                    rarity='Double Rare',
                    lang='en',
                    is_custom=False,
                ),
                Card(
                    id='tcgc200-185_en',
                    set_id='tcgc200',
                    name='Iono',
                    number='185',
                    rarity='Uncommon',
                    lang='en',
                    is_custom=False,
                ),
                Card(
                    id='tcgc200-185_ja',
                    set_id='tcgc200',
                    name='Iono',
                    number='185',
                    rarity='Uncommon',
                    lang='ja',
                    is_custom=False,
                ),
                Card(
                    id='sve-002_en',
                    set_id='sve',
                    name='Basic Fire Energy',
                    number='002',
                    rarity='Common',
                    lang='en',
                    is_custom=False,
                ),
                Card(
                    id='30th-001_en',
                    set_id='30th',
                    name='Pikachu',
                    number='001',
                    rarity='Promo',
                    lang='en',
                    is_custom=False,
                ),
                # Private/custom card must NEVER be returned by the public decklist resolver
                Card(
                    id='custom-001',
                    set_id='tcgc300',
                    name='Secret Private Card',
                    number='999',
                    rarity='Promo',
                    lang='en',
                    is_custom=True,
                ),
            ]
            # Seed 2,000 filler cards to verify indexed lookup performance (no full-table scan)
            for idx in range(2000):
                cards.append(Card(
                    id=f'filler-{idx}_en',
                    set_id='30th',
                    name=f'Filler Mon {idx}',
                    number=str(100 + idx),
                    rarity='Common',
                    lang='en',
                    is_custom=False,
                ))
            db.add_all(cards)
            db.flush()

            db.add_all([
                CardVariant(card_id='tcgc300-026_en', name='Normal', normalized_name='normal', is_custom=False),
                CardVariant(card_id='tcgc300-026_en', name='Reverse Holo', normalized_name='reverse', is_custom=False),
                CardVariant(card_id='tcgc300-125_en', name='Holo', normalized_name='holo', is_custom=False),
                CardVariant(card_id='tcgc200-185_en', name='Normal', normalized_name='normal', is_custom=False),
                CardVariant(card_id='sve-002_en', name='Normal', normalized_name='normal', is_custom=False),
            ])
            db.commit()

    @classmethod
    def tearDownClass(cls):
        cls.engine.dispose()

    def test_parse_decklist_lines_formats_and_headers(self):
        raw = """
        # Comment line
        // Another comment
        * Bullet comment
        Pokémon: 6
        4 Charmander OBF 026
        2x Charizard ex (OBF 125) PH

        Trainer: 2
        2 Iono PAL 185/193

        Energy: 4
        4 Basic {R} Energy SVE 002
        Total Cards: 12
        Not a valid line
        """
        parsed = parse_decklist_lines(raw)
        self.assertEqual(len(parsed), 5)

        self.assertEqual(parsed[0]['quantity'], 4)
        self.assertEqual(parsed[0]['name'], 'Charmander')
        self.assertEqual(parsed[0]['set_code'], 'OBF')
        self.assertEqual(parsed[0]['number'], '026')
        self.assertTrue(parsed[0]['valid_syntax'])

        self.assertEqual(parsed[1]['quantity'], 2)
        self.assertEqual(parsed[1]['name'], 'Charizard ex')
        self.assertEqual(parsed[1]['set_code'], 'OBF')
        self.assertEqual(parsed[1]['number'], '125')

        self.assertEqual(parsed[2]['name'], 'Iono')
        self.assertEqual(parsed[2]['set_code'], 'PAL')
        self.assertEqual(parsed[2]['number'], '185')

        self.assertEqual(parsed[3]['name'], 'Basic Fire Energy')
        self.assertEqual(parsed[3]['set_code'], 'SVE')
        self.assertEqual(parsed[3]['number'], '002')

        self.assertFalse(parsed[4]['valid_syntax'])

    def test_parse_decklist_guardrails(self):
        with self.assertRaises(ValueError):
            parse_decklist_lines('a' * (MAX_DECKLIST_CHARS + 1))

        too_many = '\n'.join(f'1 Card {i}' for i in range(MAX_DECKLIST_LINES + 1))
        with self.assertRaises(ValueError):
            parse_decklist_lines(too_many)

    def test_resolve_decklist_matches_tcgc_sets_merges_and_isolates_public_cards(self):
        decklist = """
        Pokémon: 8
        2 Charmander OBF 026
        2 Charmander OBF 26
        1 Charizard ex
        1 Secret Private Card OBF 999

        Trainer: 2
        2 Iono PAL 185/193

        Energy: 4
        4 Basic {R} Energy SVE 002
        Missing Mystery Card XYZ 999
        """
        with self.Session() as db:
            res = resolve_decklist(db, decklist, lang='en')

        matched_by_id = {m['card_id']: m for m in res['matched']}
        self.assertIn('tcgc300-026_en', matched_by_id)
        self.assertEqual(matched_by_id['tcgc300-026_en']['copies'], 4)
        self.assertEqual(matched_by_id['tcgc300-026_en']['match_method'], 'set_number')
        self.assertEqual(matched_by_id['tcgc300-026_en']['variant_key'], 'normal')
        self.assertEqual(matched_by_id['tcgc300-026_en']['card']['set_ref']['name'], 'Obsidian Flames')

        self.assertIn('tcgc300-125_en', matched_by_id)
        self.assertEqual(matched_by_id['tcgc300-125_en']['match_method'], 'name_only')
        self.assertEqual(matched_by_id['tcgc300-125_en']['variant_key'], 'holo')

        # Matched PAL even though s_pal_en had abbreviation=None and tcg_set_id='tcgc200'!
        self.assertIn('tcgc200-185_en', matched_by_id)
        self.assertEqual(matched_by_id['tcgc200-185_en']['copies'], 2)
        self.assertEqual(matched_by_id['tcgc200-185_en']['match_method'], 'set_number')

        self.assertIn('sve-002_en', matched_by_id)
        self.assertEqual(matched_by_id['sve-002_en']['copies'], 4)

        # Private/custom card must NOT resolve
        self.assertNotIn('custom-001', matched_by_id)

        self.assertEqual(res['total_copies'], 11)
        self.assertEqual(len(res['unmatched']), 2)
        unmatched_names = [u['name'] for u in res['unmatched']]
        self.assertIn('Secret Private Card', unmatched_names)

    def test_explicit_set_never_silently_resolves_to_wrong_set_or_wrong_card(self):
        # OBF has Scovillain #025 and Charmander #026, NOT Pikachu; 30th Celebration has Pikachu #001.
        with self.Session() as db:
            t0 = time.perf_counter()
            res = resolve_decklist(db, '4 Pikachu OBF 025', lang='en')
            elapsed_ms = (time.perf_counter() - t0) * 1000.0

        self.assertEqual(res['matched'], [])
        self.assertEqual(len(res['unmatched']), 1)
        self.assertIn('Obsidian Flames', res['unmatched'][0]['reason'])
        # Indexed lookup against 2,000+ cards should stay super fast (< 100ms)
        self.assertLess(elapsed_ms, 100.0)

        # Plain name-only "4 Pikachu" without a set code SHOULD still match Pikachu from 30th Celebration
        with self.Session() as db:
            plain = resolve_decklist(db, '4 Pikachu', lang='en')
        self.assertEqual(len(plain['matched']), 1)
        self.assertEqual(plain['matched'][0]['card_id'], '30th-001_en')
        self.assertEqual(plain['matched'][0]['match_method'], 'name_only')

    def test_resolve_decklist_language_filtering(self):
        with self.Session() as db:
            ja_res = resolve_decklist(db, '2 Iono PAL 185', lang='ja')
            self.assertEqual(len(ja_res['matched']), 1)
            self.assertEqual(ja_res['matched'][0]['card_id'], 'tcgc200-185_ja')

            empty_res = resolve_decklist(db, '4 Charmander OBF 026', lang='ja')
            self.assertEqual(len(empty_res['matched']), 0)
            self.assertEqual(len(empty_res['unmatched']), 1)

    def test_search_proxy_cards_multi_token_pagination_and_variants(self):
        with self.Session() as db:
            # Multi-token search by card name + number finds the exact card
            res = search_proxy_cards(db, q='charmander 026', lang='en', page=1, page_size=48)
            self.assertEqual(res['total'], 1)
            self.assertEqual(res['cards'][0]['id'], 'tcgc300-026_en')
            self.assertEqual(res['cards'][0]['set_ref']['abbreviation'], 'OBF')
            self.assertEqual([v['key'] for v in res['cards'][0]['variants']], ['normal', 'reverse'])

            # Searching by set name or set code must NOT match cards whose own name/number don't match
            by_set_name = search_proxy_cards(db, q='Obsidian Flames', lang='en', page=1, page_size=48)
            self.assertEqual(by_set_name['total'], 0)
            by_set_abbr = search_proxy_cards(db, q='OBF', lang='en', page=1, page_size=48)
            self.assertEqual(by_set_abbr['total'], 0)

            # Paginating over many cards returns accurate total and full results
            page1 = search_proxy_cards(db, q='filler mon', lang='en', page=1, page_size=50)
            self.assertEqual(page1['total'], 2000)
            self.assertEqual(len(page1['cards']), 50)

            all_filler = search_proxy_cards(db, q='filler mon', lang='en', page=1, page_size=2000)
            self.assertEqual(len(all_filler['cards']), 2000)

            # Private/custom card must never appear in public proxy search
            secret = search_proxy_cards(db, q='Secret Private', lang='en', page=1, page_size=48)
            self.assertEqual(secret['total'], 0)

    def test_resolve_decklist_restores_variant_bracket_tags(self):
        exported = """
        # PokeVault Proxy List
        2 Charmander OBF 026 [Normal]
        3 Charmander OBF 026 [Reverse Holo]
        # Excluded:
        # 1 Pikachu 30TH 001
        """
        with self.Session() as db:
            res = resolve_decklist(db, exported, lang='en')

        self.assertEqual(len(res['matched']), 2)
        self.assertEqual(res['unmatched'], [])
        by_variant = {m['variant_key']: m for m in res['matched']}
        self.assertEqual(by_variant['normal']['copies'], 2)
        self.assertEqual(by_variant['reverse']['copies'], 3)
        self.assertEqual(by_variant['reverse']['variant'], 'Reverse Holo')

    def test_variant_specific_artwork_url_preserved_in_search_and_decklist(self):
        with self.Session() as db:
            rev = (
                db.query(CardVariant)
                .filter(CardVariant.card_id == 'tcgc300-026_en', CardVariant.normalized_name == 'reverse')
                .one()
            )
            override_row = ImageCache(
                image_key=override_image_key('tcgc300-026_en', rev.id),
                data=b'\x89PNG\r\n\x1a\n',
                content_type='image/png',
                cached_at=dt.datetime(2026, 12, 18, 12, 0, 0),
            )
            db.add(override_row)
            db.commit()
            try:
                search_res = search_proxy_cards(db, q='charmander 026', lang='en', page=1, page_size=10)
                variants_by_key = {v['key']: v for v in search_res['cards'][0]['variants']}
                self.assertEqual(variants_by_key['reverse']['variant_id'], rev.id)
                self.assertIn(f'variant_id={rev.id}', variants_by_key['reverse']['image_url'] or '')
                self.assertIsNone(variants_by_key['normal']['image_url'])

                deck_res = resolve_decklist(
                    db,
                    '1 Charmander OBF 026 [Normal]\n1 Charmander OBF 026 [Reverse Holo]',
                    lang='en',
                )
                matched_by_key = {m['variant_key']: m for m in deck_res['matched']}
                self.assertEqual(matched_by_key['reverse']['variant_id'], rev.id)
                self.assertIn(f'variant_id={rev.id}', matched_by_key['reverse']['image_url'] or '')
                self.assertIsNone(matched_by_key['normal']['image_url'])
            finally:
                db.delete(override_row)
                db.commit()


if __name__ == '__main__':
    unittest.main()
