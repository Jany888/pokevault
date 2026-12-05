import unittest
from unittest.mock import patch

from fastapi import Depends, FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from api.auth import require_admin_api_access
from api.cards import router as cards_router
from api.checklists import router as checklists_router
from database import Base, get_db
from models import Binder, Card, ChecklistEntry, Set, Setting, User
from services.auth import create_access_token
from services.checklists import add_cards, freeze_official_variants


class CatalogueOrderingTests(unittest.TestCase):
    def setUp(self):
        enrichment = patch("api.cards._schedule_search_page_metadata_enrichment")
        enrichment.start()
        self.addCleanup(enrichment.stop)
        self.engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
        Base.metadata.create_all(self.engine)
        self.db = sessionmaker(bind=self.engine)()
        self.user = User(username="admin", hashed_password="unchanged", role="admin", is_active=True)
        self.db.add_all([
            self.user,
            Setting(key="tcgdex_sync_languages", value="en,ja"),
            Set(id="new_en", tcg_set_id="new", name="Release Z New", release_date="2026-10-01", abbreviation="TST", lang="en"),
            Set(id="old_en", tcg_set_id="old", name="Release A Old", release_date="2000-01-01", abbreviation="TST", lang="en"),
            Set(id="undated_en", tcg_set_id="undated", name="Release Undated", lang="en"),
            Set(id="blank_en", tcg_set_id="blank", name="Release Blank", release_date=" ", lang="en"),
        ])
        self.new_cards = []
        for index, number in enumerate(["10", "2", "001", "74a", "074", "TG10", "TG2", None]):
            card = Card(id=f"new-{index}_en", set_id="new", name=f"Match {index}", number=number, lang="en",
                        is_custom=False, variants_normal=True, variants_holo=True, price_trend=4)
            freeze_official_variants(card)
            self.db.add(card)
            self.new_cards.append(card)
        self.db.add_all([
            Card(id="old-card_en", set_id="old", name="Match A", number="001", lang="en", is_custom=False),
            Card(id="undated-card_en", set_id="undated", name="Match B", number="1", lang="en", is_custom=False),
            Card(id="missing-set_en", set_id="zzz-missing", name="Match C", number="1", lang="en", is_custom=False),
        ])
        self.db.commit()
        self.headers = {"Authorization": "Bearer " + create_access_token({"sub": str(self.user.id), "role": "admin"})}
        app = FastAPI(dependencies=[Depends(require_admin_api_access)])
        app.include_router(checklists_router, prefix="/api/checklists")
        app.include_router(cards_router, prefix="/api/cards")
        app.dependency_overrides[get_db] = lambda: self.db
        self.client = TestClient(app)
        self.expected_numbers = ["001", "2", "10", "074", "74a", "TG2", "TG10", None]
        self.expected_ids = [self.new_cards[index].id for index in [2, 1, 0, 4, 3, 6, 5, 7]]
        self.release_ids = list(reversed(self.expected_ids[:-1])) + self.expected_ids[-1:]
        self.all_ids = self.release_ids + ["old-card_en", "undated-card_en", "missing-set_en"]

    def tearDown(self):
        self.client.close()
        self.db.close()
        self.engine.dispose()

    def get(self, path, **params):
        response = self.client.get(path, params=params, headers=self.headers)
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def test_collections_and_set_search_are_newest_first_with_unknown_dates_last(self):
        for q in ("", "Release"):
            with self.subTest(q=q):
                result = self.get("/api/checklists/collections", lang="en", q=q)
                self.assertEqual([item["id"] for item in result], ["new_en", "old_en", "blank_en", "undated_en"])

    def test_guest_collection_cards_use_numeric_order_and_keep_variants_adjacent(self):
        response = self.client.get("/api/checklists/collections/new_en")
        self.assertEqual(response.status_code, 200)
        entries = response.json()["entries"]
        self.assertEqual([entry["card"]["number"] for entry in entries], [number for number in self.expected_numbers for _ in range(2)])
        self.assertEqual(self.db.query(Binder).count(), 0)

    def test_admin_collection_initialization_uses_numeric_order(self):
        response = self.client.post("/api/checklists/collections/new_en", headers=self.headers)
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual([entry["card"]["number"] for entry in response.json()["entries"]],
                         [number for number in self.expected_numbers for _ in range(2)])

    def test_existing_collection_insertion_order_and_owned_quantities_are_preserved(self):
        binder = Binder(name="Existing", user_id=self.user.id, binder_type="collection", catalogue_set_id="new_en")
        self.db.add(binder)
        self.db.flush()
        add_cards(self.db, binder, self.user.id, [card.id for card in reversed(self.new_cards)], official_only=True)
        self.db.commit()
        first = self.db.query(ChecklistEntry).filter_by(binder_id=binder.id).order_by(ChecklistEntry.id).first()
        first.owned_quantity = 1
        self.db.commit()

        def state():
            return (
                self.db.execute(text("SELECT type, name, sql FROM sqlite_master ORDER BY type, name")).all(),
                self.db.execute(text("SELECT * FROM checklist_entries ORDER BY id")).all(),
                self.db.execute(text("SELECT * FROM binders ORDER BY id")).all(),
            )

        before = state()
        detail = self.get(f"/api/checklists/lists/{binder.id}")
        guest = self.client.get("/api/checklists/collections/new_en").json()
        self.assertEqual([entry["card"]["number"] for entry in detail["entries"]],
                         [number for number in self.expected_numbers for _ in range(2)])
        self.assertEqual([entry["card"]["id"] for entry in detail["entries"]], [entry["card"]["id"] for entry in guest["entries"]])
        self.assertEqual(sum(entry["owned_quantity"] for entry in detail["entries"]), 1)
        self.get("/api/checklists/catalogue", page=1, page_size=2)
        self.assertEqual(state(), before)

    def test_catalogue_orders_the_entire_result_before_pagination(self):
        for q in ("", "Match"):
            ids = []
            for page in range(1, 7):
                result = self.get("/api/checklists/catalogue", q=q, lang="en", page=page, page_size=2)
                self.assertEqual(result["total"], len(self.all_ids))
                ids.extend(card["id"] for card in result["cards"])
            self.assertEqual(ids, self.all_ids)

    def test_set_filtered_card_picker_uses_natural_number_order(self):
        result = self.get("/api/checklists/catalogue", set_id="new_en", lang="en", page=1, page_size=100, sort="number_asc")
        self.assertEqual([card["number"] for card in result["cards"]], self.expected_numbers)

    def test_legacy_card_search_also_defaults_to_release_order_before_pagination(self):
        ids = []
        for page in range(1, 5):
            result = self.get("/api/cards/search", q="Match", lang="en", page=page, page_size=3)
            self.assertEqual(result["total_count"], len(self.all_ids))
            ids.extend(card["id"] for card in result["data"])
        self.assertEqual(ids, self.all_ids)

    def test_code_number_search_orders_matching_releases_newest_first(self):
        result = self.get("/api/cards/search", q="TST 001", lang="en")
        self.assertEqual([card["id"] for card in result["data"]], [self.new_cards[2].id, "old-card_en"])

    def test_release_order_uses_the_printing_language_and_never_loses_undated_cards(self):
        self.db.add_all([
            Set(id="new_ja", tcg_set_id="new", name="Japanese Release", release_date="1995-01-01", lang="ja"),
            Card(id="new-card_ja", set_id="new", name="Match Japanese", number="001", lang="ja", is_custom=False),
        ])
        self.db.commit()
        expected = self.release_ids + ["old-card_en", "new-card_ja", "undated-card_en", "missing-set_en"]
        for path, key in (("/api/checklists/catalogue", "cards"), ("/api/cards/search", "data")):
            with self.subTest(path=path):
                result = self.get(path, q="Match", lang="all", page=1, page_size=100)
                self.assertEqual([card["id"] for card in result[key]], expected)

    def test_explicit_legacy_number_sort_is_natural_and_name_sort_remains_available(self):
        result = self.get("/api/cards/search", set_id="new_en", lang="en", sort_by="number")
        self.assertEqual([card["number"] for card in result["data"]], self.expected_numbers)
        result = self.get("/api/cards/search", set_id="new_en", lang="en", sort_by="name", sort_order="desc")
        self.assertEqual([card["name"] for card in result["data"]], sorted([card.name for card in self.new_cards], reverse=True))

    def test_oldest_first_is_applied_before_pagination_and_unknown_dates_stay_last(self):
        expected = ["old-card_en"] + self.expected_ids + ["undated-card_en", "missing-set_en"]
        for path, key, order in (("/api/checklists/catalogue", "cards", {"sort": "release_asc"}),
                                 ("/api/cards/search", "data", {"sort_by": "release_date", "sort_order": "asc"})):
            ids = []
            for page in range(1, 7):
                result = self.get(path, q="Match", lang="en", page=page, page_size=2, **order)
                ids.extend(card["id"] for card in result[key])
            self.assertEqual(ids, expected)
        sets = self.get("/api/checklists/collections", lang="en", sort="release_asc")
        self.assertEqual([item["id"] for item in sets], ["old_en", "new_en", "blank_en", "undated_en"])

    def test_cards_expose_their_own_languages_set_release_date(self):
        self.db.add_all([Set(id="new_ja", tcg_set_id="new", name="Japanese", release_date="2025-02-03", lang="ja"),
                         Card(id="japanese_ja", tcg_card_id="japanese", set_id="new", name="Match Japanese", number="200", lang="ja", is_custom=False)])
        self.db.commit()
        for path, key in (("/api/checklists/catalogue", "cards"), ("/api/cards/search", "data")):
            rows = self.get(path, lang="all", q="Match", page_size=100)[key]
            japanese = next(card for card in rows if card["id"] == "japanese_ja")
            english = next(card for card in rows if card["id"] == self.expected_ids[0])
            self.assertEqual(japanese["set_ref"]["release_date"], "2025-02-03")
            self.assertEqual(english["set_ref"]["release_date"], "2026-10-01")


if __name__ == "__main__":
    unittest.main()
