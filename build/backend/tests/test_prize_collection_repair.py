import json
import unittest
from unittest.mock import patch
from bs4 import BeautifulSoup
from sqlalchemy import func
from sqlalchemy.orm import Session

from models import Binder, Card, CardVariant, ChecklistEntry, Set, Setting
from services import tcgcollector
from services.checklists import ensure_official_collection
from services.prize_collection_repair import repair_prize_collections
from services.sync_service import _sync_set_card_catalogue
import test_wc_collection_membership as fixture


class PrizeCollectionTests(unittest.TestCase):
    setUp = fixture.WcCollectionMembershipTests.setUp

    def prepare_prize(self):
        original = Set(id='tcgc11453_en', tcg_set_id='tcgc11453', name='Brilliant Stars', lang='en', total=1)
        prize = Set(id='tcgc1218_en', tcg_set_id='tcgc1218', name='Play! Pokemon Prize Pack Series Two', lang='en', total=1)
        self.db.add_all([original, prize])
        self.db.flush()
        card = Card(id='tcgc37065_en', tcg_card_id='tcgc37065', name='Torterra', number='008', set_id=prize.tcg_set_id, lang='en', is_custom=False, official_variants_locked=True)
        card.checklist_variants = [CardVariant(name=name, normalized_name=name.casefold(), is_custom=False) for name in ['Normal Holo', 'Reverse Holo', 'Play! Pokemon Prize Pack, Non-holo']]
        binder = Binder(name=prize.name, user_id=self.user.id, binder_type='collection', catalogue_set_id=prize.id)
        binder.checklist_entries = [ChecklistEntry(variant=variant, owned_quantity=owned, required_quantity=max(1, owned)) for variant, owned in zip(card.checklist_variants, [2, 0, 1])]
        self.db.add_all([card, binder, Setting(key='sync_manifest:' + prize.id, value=json.dumps([card.id]))])
        self.db.commit()
        return original, prize, card, binder

    def test_title_expansion_wins_over_a_reprint_symbol(self):
        original = {'id': 'tcgc11453', 'name': 'Brilliant Stars'}
        prize = {'id': 'tcgc1218', 'name': 'Play! Pokemon Prize Pack Series Two'}
        body = '''<div class="card-image-grid-item" data-card-id="37065"><a class="card-image-grid-item-link" title="Torterra (Brilliant Stars 008/172)"></a><img class="card-image-grid-item-info-overlay-expansion-symbol" alt="Play! Pokemon Prize Pack Series Two"><span class="card-image-grid-item-info-overlay-number">008/172</span></div>'''
        rows = tcgcollector._card_tiles(BeautifulSoup(body, 'html.parser'), {'cardIds': [37065]}, prize, 'en', {'brilliant stars': original, prize['name'].casefold(): prize})
        self.assertEqual(rows[37065]['set'], original)

    def test_complete_legacy_set_is_repaired_on_next_sync_and_ownership_moves_safely(self):
        original, prize, card, binder = self.prepare_prize()
        before = self.db.query(func.sum(ChecklistEntry.owned_quantity)).scalar()
        result = _sync_set_card_catalogue(self.db, [prize], card_list_cache={(prize.tcg_set_id, 'en'): [{'id': card.tcg_card_id, 'name': card.name, 'localId': '008', 'set': {'id': original.tcg_set_id}, 'category': 'Pokemon'}]}, complete_set_refresh_limit=0)
        self.assertEqual(result['sets_refreshed'], 1)
        self.assertEqual(self.db.get(Card, card.id).set_id, original.tcg_set_id)
        self.assertEqual(self.db.get(Card, card.id).set_ref.name, 'Brilliant Stars')
        self.assertEqual(result['prize_collection_repair']['entries_moved'], 1)
        self.assertTrue(result['prize_collection_repair']['backup'])
        self.assertEqual(self.db.query(func.sum(ChecklistEntry.owned_quantity)).scalar(), before)
        self.db.expire_all()
        self.assertEqual([entry.variant.name for entry in self.db.get(Binder, binder.id).checklist_entries], ['Play! Pokemon Prize Pack, Non-holo'])
        correct = ensure_official_collection(self.db, self.user.id, original.id)
        self.db.flush()
        self.db.expire_all()
        self.assertEqual({entry.variant.name for entry in self.db.get(Binder, correct.id).checklist_entries}, {'Normal Holo', 'Reverse Holo'})
        self.db.commit()
        self.assertEqual(repair_prize_collections(self.engine)['entries_to_repair'], 0)
