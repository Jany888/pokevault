from contextlib import closing
import json
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import patch

from sqlalchemy.orm import Session
from database import Base
from models import Binder, Card, CardVariant, ChecklistEntry, Set, Setting, User
from services.primary_set_repair import repair_primary_sets, packaged_assignments
from services.sqlite_database import create_sqlite_engine, initialize_schema
from services.catalogue_assignment_audit import audit_assignments
from services import tcgcollector as collector
import httpx
from test_tcgcollector import listing, page, INDEX


class PrimarySetRepairTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory(); self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name); self.path = self.root / 'existing.sqlite3'
        self.engine = create_sqlite_engine('sqlite:///' + self.path.as_posix()); self.addCleanup(self.engine.dispose)
        initialize_schema(self.engine, Base.metadata)
        with Session(self.engine) as db:
            user = User(username='owner', role='admin', hashed_password='unchanged-hash', is_active=True)
            card = Card(id='tcgc51449_en', tcg_card_id='tcgc51449', name='Moltres', set_id='tcgc12148', lang='en', is_custom=False, custom_image_url='/uploaded-moltres.jpg')
            variant = CardVariant(card=card, name='Reverse Holo', normalized_name='reverse holo', is_custom=False)
            db.add(user); db.flush()
            binder = Binder(name='My binder', binder_type='binder', user_id=user.id)
            db.add_all([user, card, variant, binder, Set(id='tcgc12148_en', tcg_set_id='tcgc12148', lang='en', name='Play! Pokemon Prize Pack Series Nine')]); db.flush()
            db.add_all([ChecklistEntry(binder_id=binder.id, variant_id=variant.id, required_quantity=3, owned_quantity=2), Setting(key='sync_manifest:tcgc12148_en', value=json.dumps([card.id]))]); db.commit()

    def test_offline_upgrade_repairs_moltres_with_backup_and_keeps_memberships_ownership_and_image(self):
        with patch('httpx.Client.send', side_effect=AssertionError('Startup is offline')):
            plan = repair_primary_sets(self.engine, apply=False)
            self.assertEqual(plan['cards_reassigned'], 1)
            report = repair_primary_sets(self.engine, backup_dir=self.root / 'backups')
            self.assertEqual(report['cards_reassigned'], 1)
            self.assertEqual(repair_primary_sets(self.engine)['status'], 'already_applied')
        with Session(self.engine) as db:
            card = db.get(Card, 'tcgc51449_en')
            self.assertEqual(card.set_id, 'tcgc11669')
            self.assertEqual(card.set_ref.name, 'Phantasmal Flames')
            self.assertEqual(card.custom_image_url, '/uploaded-moltres.jpg')
            self.assertEqual(db.query(ChecklistEntry.owned_quantity).scalar(), 2)
            self.assertEqual(json.loads(db.get(Setting, 'sync_manifest:tcgc12148_en').value), [card.id])
            self.assertEqual(db.query(User.hashed_password).scalar(), 'unchanged-hash')
        with closing(sqlite3.connect(report['backup'])) as db:
            self.assertEqual(db.execute('select set_id from cards').fetchone()[0], 'tcgc12148')
            self.assertEqual(db.execute('pragma integrity_check').fetchone()[0], 'ok')

    def test_unknown_destination_aborts_before_backup_or_mutation(self):
        data = {'cards': {'tcgc51449_en': 'tcgc999999'}, 'sets': {}}
        with self.assertRaisesRegex(ValueError, 'Unverified destination'):
            repair_primary_sets(self.engine, catalogue=data, backup_dir=self.root / 'backups')
        with Session(self.engine) as db:
            self.assertEqual(db.get(Card, 'tcgc51449_en').set_id, 'tcgc12148')

    def test_packaged_data_explicitly_reports_partial_scope_and_verified_moltres(self):
        data = packaged_assignments()
        self.assertEqual(data['cards']['tcgc51449_en'], 'tcgc11669')
        self.assertIn('not a complete catalogue audit', data['scope'])


class AssignmentAuditTests(unittest.TestCase):
    def test_global_tiles_resolve_expansion_even_without_a_symbol_and_resume_saved_pages(self):
        with tempfile.TemporaryDirectory() as directory:
            catalogue = {'tcgc111': {'id': 'tcgc111', 'name': 'Base Set', 'cardCount': {'total': 2}, 'releaseDate': '1999-01-09'}}
            calls = []
            def respond(request):
                calls.append(request.url.params.get('page', '1'))
                body = listing(126, 'Blastoise', 2) if request.url.params.get('page') == '2' else listing(18, 'Alakazam', 1)
                return httpx.Response(200, text=body.replace('"hasMultiplePages": true', '"hasMultiplePages": true, "totalCardCount": 2'))
            with patch.object(collector, 'sets_for', return_value=catalogue), patch.object(collector, '_client', side_effect=lambda: httpx.Client(transport=httpx.MockTransport(respond))):
                result = audit_assignments(['en'], directory)
                self.assertEqual(result['cards'], {'tcgc18_en': 'tcgc111', 'tcgc126_en': 'tcgc111'})
                self.assertEqual(calls, ['1', '2'])
            with patch.object(collector, '_page', side_effect=AssertionError('Saved audit should not refetch')):
                again = audit_assignments(['en'], directory)
                self.assertEqual(again['cards'], result['cards'])

    def test_refused_page_never_becomes_complete_verified_output(self):
        with tempfile.TemporaryDirectory() as directory:
            catalogue = {'tcgc111': {'id': 'tcgc111', 'name': 'Base Set', 'cardCount': {'total': 2}}}
            body = listing(18, 'Alakazam', 1).replace('"hasMultiplePages": true', '"hasMultiplePages": true, "totalCardCount": 2')
            def respond(request):
                return httpx.Response(403) if request.url.params.get('page') else httpx.Response(200, text=body)
            with patch.object(collector, 'sets_for', return_value=catalogue), patch.object(collector, '_client', side_effect=lambda: httpx.Client(transport=httpx.MockTransport(respond))):
                with self.assertRaises(Exception): audit_assignments(['en'], directory)
            self.assertTrue((Path(directory) / 'en-0001.json').is_file())
            self.assertFalse((Path(directory) / 'verified.json').exists())
