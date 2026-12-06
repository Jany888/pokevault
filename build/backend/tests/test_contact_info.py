import json
import unittest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from database import Base
from models import Setting
from services import contact_info


class ContactInfoTests(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine('sqlite://')
        Base.metadata.create_all(self.engine)
        self.db = sessionmaker(bind=self.engine)()

    def tearDown(self):
        self.db.close(); self.engine.dispose()

    def test_default_contacts_are_empty_and_not_public(self):
        self.assertEqual(contact_info.public(self.db), {'contacts': []})
        self.assertTrue(all(item == {'value': '', 'visible': False} for item in contact_info.read(self.db).values()))

    def test_discord_user_id_is_a_profile_redirect_and_private_values_stay_hidden(self):
        user_id = '123456789012345678'  # Fictitious test identifier, not deployment data.
        self.db.add(Setting(key=contact_info.KEY, value=json.dumps({'discord': {'value': user_id, 'visible': True}, 'email': {'value': 'person@example.test', 'visible': False}})))
        self.db.commit()
        self.assertEqual(contact_info.public(self.db)['contacts'], [{'kind': 'discord', 'value': 'https://discord.com/users/' + user_id, 'href': 'https://discord.com/users/' + user_id}])

    def test_username_copy_behavior_is_preserved_and_untrusted_redirects_rejected(self):
        self.db.add(Setting(key=contact_info.KEY, value=json.dumps({'discord': {'value': 'demo.trainer', 'visible': True}})))
        self.db.commit()
        self.assertIsNone(contact_info.public(self.db)['contacts'][0]['href'])
        for value in ['https://discord.com.evil.test/users/123', 'javascript:alert(1)', 'https://example.test/', 'demo\nheader']:
            with self.subTest(value=value), self.assertRaises(ValueError): contact_info.normalize('discord', value)
