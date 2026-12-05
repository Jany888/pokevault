import unittest

from fastapi import Response

from api.checklists import get_lists
from api.variant_artwork import reviews
from models import Binder, BinderCard, Card, ChecklistEntry, Set, User
from services.checklists import freeze_official_variants
from services.variant_artwork_store import save_record
import test_checklists as fixtures


class ListAndReviewSearchTests(unittest.TestCase):
    def setUp(self):
        fixtures.ChecklistTests.setUp(self)
        self.card.name, self.card.number = 'Pokégear', '25'
        self.db.add(Set(id='set_en', tcg_set_id='set', name='Stellar Crown', abbreviation='SCR', lang='en'))
        self.public = Binder(name='Kanto favorites', description='Trade binder', user_id=self.user.id, binder_type='binder', is_public=True)
        self.hidden = Binder(name='Private box', user_id=self.user.id, binder_type='binder', is_public=False)
        self.empty = Binder(name='Weekend trades', description='Pikachu wishlist', user_id=self.user.id, binder_type='binder', is_public=True)
        self.deck = Binder(name='Battle deck', user_id=self.user.id, binder_type='deck')
        self.db.add_all([self.public, self.hidden, self.empty, self.deck])
        self.db.flush()
        for binder in [self.public, self.hidden, self.deck]:
            self.db.add(ChecklistEntry(binder_id=binder.id, variant_id=self.card.checklist_variants[1].id, required_quantity=3, owned_quantity=0))
        other = User(username='someone_else', hashed_password='unused', role='trainer')
        self.db.add(other)
        self.db.flush()
        self.other = Binder(name='Kanto favorites from another owner', user_id=other.id, binder_type='binder', is_public=True)
        self.db.add(self.other)
        self.db.commit()

    def tearDown(self):
        fixtures.ChecklistTests.tearDown(self)

    def names(self, query, guest=False):
        return {row['name'] for row in get_lists(Response(), db=self.db, current_user=None if guest else self.user, q=query)}

    def test_names_descriptions_and_literal_search_are_scoped_to_owner(self):
        self.assertEqual(self.names('kanto'), {'Kanto favorites'})
        self.assertEqual(self.names('pikachu'), {'Weekend trades'})
        self.assertEqual(self.names('%'), set())
        self.assertEqual(self.names('not present'), set())

    def test_card_search_matches_missing_cards_accents_set_number_language_and_variant(self):
        for query in ['pokegear', 'Pokégear SCR', 'Crown #25 en reverse']:
            self.assertEqual(self.names(query), {'Kanto favorites', 'Private box', 'Battle deck'}, query)
        self.assertEqual(self.names('Pokégear normal'), set())
        self.assertEqual(self.names('Kanto Pokégear'), {'Kanto favorites'})

    def test_guest_search_cannot_reveal_private_binders_decks_or_other_owners(self):
        self.assertEqual(self.names('pokegear', guest=True), {'Kanto favorites'})
        self.assertEqual(self.names('Private', guest=True), set())
        self.assertEqual(self.names('Battle', guest=True), set())
        self.assertEqual(self.names('someone_else', guest=True), set())

    def test_graded_lists_can_be_found_by_their_saved_card(self):
        slab = Binder(name='Slab cabinet', user_id=self.user.id, binder_type='graded')
        self.db.add(slab)
        self.db.flush()
        self.db.add(BinderCard(binder_id=slab.id, card_id=self.card.id, required_quantity=1))
        self.db.commit()
        self.assertIn('Slab cabinet', self.names('Pokégear Stellar'))

    def test_image_review_search_filters_before_pagination_and_counts_match(self):
        for variant in self.card.checklist_variants:
            save_record(self.db, variant, 'review', 'Check finish', set_id='set_en', updated_at='2000-01-01T00:00:00Z')
        for index in range(25):
            card = Card(id=f'filler{index}_en', name=f'Other card {index}', lang='en', set_id='set', variants_normal=True)
            self.db.add(card)
            freeze_official_variants(card)
            self.db.flush()
            save_record(self.db, card.checklist_variants[0], 'downloaded', set_id='set_en')
        self.db.commit()
        unfiltered = reviews(status='all', page=1, db=self.db, current_user=self.user)
        self.assertNotIn(self.card.id, [item['card']['id'] for item in unfiltered['items']])
        result = reviews(status='all', q='pokegear SCR', page=1, db=self.db, current_user=self.user)
        self.assertEqual(result['total'], 2)
        self.assertEqual(len(result['items']), 2)
        self.assertEqual(result['counts']['review'], 2)
        self.assertEqual(result['counts']['downloaded'], 0)
        exact = reviews(status='review', q='Crown #25 en reverse', page=1, db=self.db, current_user=self.user)
        self.assertEqual(exact['total'], 1)
        self.assertEqual(exact['items'][0]['variant'], 'Reverse Holo')
        self.assertEqual(reviews(status='all', q='%', page=1, db=self.db, current_user=self.user)['total'], 0)
        self.assertEqual(reviews(status='downloaded', q='pokegear', page=1, db=self.db, current_user=self.user)['total'], 0)
