"""Guest Binder access uses the existing schema and never grants write access."""

import tempfile
import unittest
from pathlib import Path

from fastapi import Depends, FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.orm import sessionmaker

from api.auth import require_admin_api_access
from api.checklists import router
from database import Base, get_db
from models import Binder, Card, CardVariant, ChecklistEntry, Set, Setting, User
from services.auth import create_access_token
from services.sqlite_database import create_sqlite_engine, initialize_schema


class GuestBinderTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        path = Path(self.directory.name) / "existing.sqlite3"
        self.engine = create_sqlite_engine(f"sqlite:///{path.as_posix()}")
        initialize_schema(self.engine, Base.metadata)
        self.sessions = sessionmaker(bind=self.engine)
        self.db = self.sessions()
        # These fixtures store legacy EUR price fields, not Collector quotes.
        self.db.add(Setting(key="pricing_provider", value="legacy"))
        admin = User(username="admin", hashed_password="existing-hash", role="admin", is_active=True)
        other = User(username="other", hashed_password="other-hash", role="trainer", is_active=True)
        self.db.add_all([admin, other])
        self.db.flush()
        self.admin_id, self.other_id = admin.id, other.id
        self.headers = {"Authorization": "Bearer " + create_access_token({"sub": str(admin.id), "role": "admin"})}
        card = Card(id="existing_en", name="Existing Card", lang="en", price_trend=4)
        variant = CardVariant(card=card, name="Normal", normalized_name="normal", is_custom=False)
        self.db.add_all([card, variant])
        self.db.flush()
        self.ids = {}
        for name, kind, public, owner in [
            ("hidden", "binder", False, admin.id),
            ("visible", "binder", True, admin.id),
            ("deck", "deck", True, admin.id),
            ("collection", "collection", True, admin.id),
            ("legacy", "wishlist", True, admin.id),
            ("other", "binder", True, other.id),
        ]:
            binder = Binder(name=name, binder_type=kind, user_id=owner, is_public=public)
            binder.checklist_entries.append(ChecklistEntry(variant=variant, required_quantity=2, owned_quantity=1))
            self.db.add(binder)
            self.db.flush()
            self.ids[name] = binder.id
        self.db.commit()

        app = FastAPI(dependencies=[Depends(require_admin_api_access)])
        app.include_router(router, prefix="/api/checklists")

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

    def url(self, name):
        return f"/api/checklists/lists/{self.ids[name]}"

    def test_guests_list_only_visible_binders_owned_by_the_admin(self):
        response = self.client.get("/api/checklists/lists")
        self.assertEqual(response.status_code, 200)
        self.assertEqual([item["name"] for item in response.json()], ["visible"])
        self.assertTrue(response.json()[0]["is_public"])
        self.assertNotIn("user_id", response.json()[0])
        self.assertEqual(response.headers["Cache-Control"], "no-store")

    def test_guest_detail_contains_existing_cards_and_quantities(self):
        response = self.client.get(self.url("visible"))
        self.assertEqual(response.status_code, 200)
        entry = response.json()["entries"][0]
        self.assertEqual((entry["card"]["id"], entry["required_quantity"], entry["owned_quantity"]), ("existing_en", 2, 1))
        self.assertEqual(entry["owned_value"], 4)
        self.assertEqual(response.headers["Cache-Control"], "no-store")

    def test_private_other_owner_and_non_binder_links_are_indistinguishable(self):
        for name in ("hidden", "deck", "collection", "legacy", "other"):
            with self.subTest(name=name):
                response = self.client.get(self.url(name))
                self.assertEqual(response.status_code, 404)
                self.assertEqual(response.json(), {"detail": "Checklist not found"})
        self.assertEqual(self.client.get("/api/checklists/lists/999999").status_code, 404)

    def test_invalid_and_non_admin_tokens_receive_only_the_guest_view(self):
        trainer_token = create_access_token({"sub": str(self.other_id), "role": "trainer"})
        for token in ("invalid-token", trainer_token):
            headers = {"Authorization": "Bearer " + token}
            with self.subTest(token=token):
                response = self.client.get("/api/checklists/lists", headers=headers)
                self.assertEqual([item["name"] for item in response.json()], ["visible"])
                self.assertEqual(self.client.get(self.url("hidden"), headers=headers).status_code, 404)

    def test_admin_keeps_access_to_hidden_binders_and_decks(self):
        response = self.client.get("/api/checklists/lists", headers=self.headers)
        self.assertEqual([item["name"] for item in response.json()], ["hidden", "visible", "deck"])
        self.assertEqual(self.client.get(self.url("hidden"), headers=self.headers).status_code, 200)

    def test_visibility_toggle_persists_and_revokes_guest_access_immediately(self):
        response = self.client.put(self.url("hidden"), json={"is_public": True}, headers=self.headers)
        self.assertEqual(response.status_code, 200)
        self.assertTrue(response.json()["is_public"])
        self.assertEqual(self.client.get(self.url("hidden")).status_code, 200)
        self.assertEqual(len(self.client.get("/api/checklists/lists").json()), 2)
        response = self.client.put(self.url("hidden"), json={"is_public": False}, headers=self.headers)
        self.assertEqual(response.status_code, 200)
        self.assertFalse(response.json()["is_public"])
        self.assertEqual(self.client.get(self.url("hidden")).status_code, 404)
        self.db.expire_all()
        self.assertFalse(self.db.get(Binder, self.ids["hidden"]).is_public)
        self.assertEqual(self.db.get(Binder, self.ids["hidden"]).checklist_entries[0].owned_quantity, 1)

    def test_new_binders_default_to_hidden(self):
        response = self.client.post("/api/checklists/lists", json={"name": "New Binder", "type": "binder"}, headers=self.headers)
        self.assertEqual(response.status_code, 200)
        self.assertFalse(response.json()["is_public"])
        self.assertEqual(self.client.get(f"/api/checklists/lists/{response.json()['id']}").status_code, 404)

    def test_no_shared_binders_returns_an_empty_list(self):
        self.client.put(self.url("visible"), json={"is_public": False}, headers=self.headers)
        self.assertEqual(self.client.get("/api/checklists/lists").json(), [])

    def test_home_summary_includes_all_three_categories_for_admin_and_only_visible_lists_for_guests(self):
        self.db.add(Set(id="official_en", tcg_set_id="official", name="Official", lang="en"))
        self.db.get(Binder, self.ids["collection"]).catalogue_set_id = "official_en"
        self.db.commit()
        guest = self.client.get("/api/checklists/summary")
        self.assertEqual(guest.status_code, 200, guest.text)
        self.assertEqual(guest.headers["Cache-Control"], "no-store")
        self.assertEqual(guest.json()["total_value"], 8)
        self.assertEqual(guest.json()["collections_value"], 4)
        self.assertEqual(guest.json()["binders_value"], 4)
        self.assertEqual(guest.json()["decks_value"], 0)
        self.assertEqual(guest.json()["total_cards"], 2)
        self.assertEqual(guest.json()["unique_cards"], 1)
        self.assertEqual(guest.json()["total_lists"], 2)
        self.assertEqual(guest.json()["decks_count"], 0)
        admin = self.client.get("/api/checklists/summary", headers=self.headers)
        self.assertEqual(admin.status_code, 200, admin.text)
        self.assertEqual(admin.json()["total_value"], 16)
        self.assertEqual(admin.json()["decks_value"], 4)
        self.assertEqual(admin.json()["total_cards"], 4)
        self.assertEqual(admin.json()["unique_cards"], 1)
        self.assertEqual(admin.json()["total_lists"], 4)
        for token in ("invalid-token", create_access_token({"sub": str(self.other_id), "role": "trainer"})):
            response = self.client.get("/api/checklists/summary", headers={"Authorization": "Bearer " + token})
            self.assertEqual(response.json(), guest.json())

    def test_guest_home_value_changes_immediately_when_a_binder_is_shared_or_hidden(self):
        self.assertEqual(self.client.get("/api/checklists/summary").json()["total_value"], 4)
        self.client.put(self.url("hidden"), json={"is_public": True}, headers=self.headers)
        self.assertEqual(self.client.get("/api/checklists/summary").json()["total_value"], 8)
        for name in ("visible", "hidden"):
            self.client.put(self.url(name), json={"is_public": False}, headers=self.headers)
        result = self.client.get("/api/checklists/summary").json()
        self.assertEqual(result["total_value"], 0)
        self.assertEqual(result["total_cards"], 0)
        self.assertEqual(result["unique_cards"], 0)
        self.assertEqual(result["total_lists"], 0)
        self.assertEqual(result["missing_value"], 0)

    def test_guest_summary_does_not_include_unavailable_official_collections(self):
        self.db.add_all([
            Set(id="digital_en", tcg_set_id="digital", name="Digital", lang="en", is_digital=True),
            Setting(key="tcgdex_digital_sets_enabled", value="false"),
        ])
        self.db.get(Binder, self.ids["collection"]).catalogue_set_id = "digital_en"
        self.db.commit()
        result = self.client.get("/api/checklists/summary").json()
        self.assertEqual(result["collections_value"], 0)
        self.assertEqual(result["collections_count"], 0)
        self.assertEqual(result["total_value"], 4)

    def test_guest_summary_excludes_private_unpriced_copies_and_honors_selected_price_metric(self):
        private_card = Card(id="unpriced_en", name="Private Unpriced", lang="en")
        private_variant = CardVariant(card=private_card, name="Normal", normalized_name="normal")
        private_binder = self.db.get(Binder, self.ids["hidden"])
        private_binder.checklist_entries.append(
            ChecklistEntry(variant=private_variant, required_quantity=3, owned_quantity=3),
        )
        self.db.get(Card, "existing_en").price_avg7 = 9
        self.db.commit()
        guest = self.client.get("/api/checklists/summary?price_field=price_avg7").json()
        self.assertEqual(guest["total_value"], 9)
        self.assertEqual(guest["total_cards"], 1)
        self.assertEqual(guest["unpriced_owned_quantity"], 0)
        admin = self.client.get("/api/checklists/summary?price_field=price_avg7", headers=self.headers).json()
        self.assertEqual(admin["total_value"], 36)
        self.assertEqual(admin["unpriced_owned_quantity"], 3)

    def test_unique_counter_deduplicates_across_lists_without_leaking_private_or_other_users_cards(self):
        hidden = self.db.get(Binder, self.ids["hidden"])
        deck = self.db.get(Binder, self.ids["deck"])
        other_binder = self.db.get(Binder, self.ids["other"])
        private_card = Card(id="private_en", name="Private Card", lang="en")
        private_variant = CardVariant(card=private_card, name="Normal", normalized_name="normal")
        hidden.checklist_entries.append(ChecklistEntry(variant=private_variant, required_quantity=2, owned_quantity=2))
        deck.checklist_entries.append(ChecklistEntry(variant=private_variant, required_quantity=1, owned_quantity=1))
        other_card = Card(id="other_user_en", name="Other user's Card", lang="en")
        other_variant = CardVariant(card=other_card, name="Normal", normalized_name="normal")
        other_binder.checklist_entries.append(ChecklistEntry(variant=other_variant, required_quantity=9, owned_quantity=9))
        self.db.commit()
        guest = self.client.get("/api/checklists/summary").json()
        admin = self.client.get("/api/checklists/summary", headers=self.headers).json()
        self.assertEqual((guest["unique_cards"], guest["total_cards"]), (1, 1))
        self.assertEqual((admin["unique_cards"], admin["total_cards"]), (2, 7))
        self.client.put(self.url("hidden"), json={"is_public": True}, headers=self.headers)
        shared = self.client.get("/api/checklists/summary").json()
        self.assertEqual((shared["unique_cards"], shared["total_cards"]), (2, 4))
        for name in ("visible", "hidden"):
            self.client.put(self.url(name), json={"is_public": False}, headers=self.headers)
        empty = self.client.get("/api/checklists/summary").json()
        self.assertEqual((empty["unique_cards"], empty["total_cards"]), (0, 0))

    def test_editing_a_name_preserves_visibility_and_deck_editing_still_works(self):
        for name in ("visible", "hidden", "deck"):
            with self.subTest(name=name):
                response = self.client.put(self.url(name), json={"name": "Renamed " + name}, headers=self.headers)
                self.assertEqual(response.status_code, 200)
                self.assertEqual(response.json()["is_public"], name != "hidden")

    def test_guests_cannot_mutate_lists_entries_or_visibility(self):
        binder_url = self.url("visible")
        entry_id = self.db.get(Binder, self.ids["visible"]).checklist_entries[0].id
        for method, path, payload in [
            ("POST", "/api/checklists/lists", {"name": "Guest Binder"}),
            ("PUT", binder_url, {"is_public": False}),
            ("DELETE", binder_url, None),
            ("POST", binder_url + "/cards", {"card_ids": ["existing_en"]}),
            ("PUT", f"{binder_url}/entries/{entry_id}", {"owned_quantity": 2}),
            ("DELETE", f"{binder_url}/entries/{entry_id}", None),
            ("POST", "/api/checklists/collections/example_en", None),
        ]:
            with self.subTest(method=method, path=path):
                response = self.client.request(method, path, json=payload)
                self.assertEqual(response.status_code, 401)
        self.db.expire_all()
        self.assertEqual(self.db.query(Binder).count(), 6)
        self.assertTrue(self.db.get(Binder, self.ids["visible"]).is_public)
        self.assertEqual(self.db.get(ChecklistEntry, entry_id).owned_quantity, 1)

    def test_other_owners_and_decks_cannot_be_published_by_this_toggle(self):
        response = self.client.put(self.url("other"), json={"is_public": True}, headers=self.headers)
        self.assertEqual(response.status_code, 404)
        response = self.client.put(self.url("deck"), json={"is_public": True}, headers=self.headers)
        self.assertEqual(response.status_code, 422)

    def test_restart_reuses_existing_database_without_schema_or_data_changes(self):
        def database_state():
            with self.engine.connect() as connection:
                schema = connection.exec_driver_sql("SELECT type, name, sql FROM sqlite_master ORDER BY type, name").fetchall()
                version = connection.exec_driver_sql("PRAGMA user_version").scalar_one()
                rows = {table: connection.exec_driver_sql(f"SELECT * FROM {table} ORDER BY id").fetchall()
                        for table in ("users", "binders", "cards", "card_variants", "checklist_entries")}
                return schema, version, rows

        before = database_state()
        self.client.get("/api/checklists/lists")
        self.client.get(self.url("visible"))
        self.client.get("/api/checklists/summary")
        self.db.close()
        self.engine.dispose()
        initialize_schema(self.engine, Base.metadata)
        self.assertEqual(database_state(), before)
        self.assertEqual(self.client.get(self.url("visible")).status_code, 200)
        self.assertEqual(self.client.get(self.url("hidden")).status_code, 404)


if __name__ == "__main__":
    unittest.main()
