"""Uploaded catalogue artwork is variant-specific and portable in SQLite backups."""

import io
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi import Depends, FastAPI
from fastapi.testclient import TestClient
from PIL import Image
from sqlalchemy import inspect
from sqlalchemy.orm import sessionmaker

from api.auth import require_admin_api_access
from api.cards import router as cards_router
from api.checklists import router as checklists_router
from api.images import get_card_image, router as images_router
from database import Base, get_db
from models import Binder, Card, CardVariant, ChecklistEntry, ImageCache, Set, Setting, User
from services.auth import create_access_token
from services.card_image_overrides import annotate_image_overrides, get_override
from services.card_upsert import upsert_card
from services.checklists import freeze_official_variants
from services.collection_photos import MAX_UPLOAD_BYTES, normalize_photo
from services.sqlite_database import (
    apply_pending_restore, create_snapshot, create_sqlite_engine, initialize_schema, stage_restore,
)


def image_bytes(color):
    output = io.BytesIO()
    Image.new("RGB", (60, 84), color).save(output, format="PNG")
    return output.getvalue()


class CardImageOverrideTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.root = Path(self.directory.name)
        self.engine = create_sqlite_engine(f"sqlite:///{(self.root / 'existing.sqlite3').as_posix()}")
        initialize_schema(self.engine, Base.metadata)
        self.sessions = sessionmaker(bind=self.engine)
        self.db = self.sessions()
        owner = User(username="admin", hashed_password="existing-hash", role="admin", is_active=True)
        trainer = User(username="trainer", hashed_password="existing-hash", role="trainer", is_active=True)
        self.db.add_all([owner, trainer, Setting(key="tcgdex_sync_languages", value="en,ja")])
        self.db.flush()
        self.headers = {"Authorization": "Bearer " + create_access_token({"sub": str(owner.id), "role": "admin"})}
        self.trainer_headers = {"Authorization": "Bearer " + create_access_token({"sub": str(trainer.id), "role": "trainer"})}
        self.card = Card(id="card_en", tcg_card_id="card", name="Pikachu", lang="en", set_id="set", number="1",
                         images_small="https://example.test/original-small.webp", images_large="https://example.test/original-large.webp",
                         variants_normal=True, variants_reverse=True)
        self.db.add_all([self.card, Set(id="set_en", tcg_set_id="set", name="Set", lang="en"),
                         Card(id="card_ja", name="Pikachu", lang="ja", images_small="https://example.test/japanese.webp")])
        freeze_official_variants(self.card)
        self.db.flush()
        self.variants = {row.normalized_name: row.id for row in self.card.checklist_variants}
        binder = Binder(name="Existing Binder", user_id=owner.id, binder_type="binder", is_public=True)
        for variant in self.card.checklist_variants:
            binder.checklist_entries.append(ChecklistEntry(variant=variant, required_quantity=2, owned_quantity=1))
        self.db.add(binder)
        self.db.commit()
        self.list_id = binder.id
        self.png = image_bytes("red")
        self.jpeg = normalize_photo(self.png)[0]
        self.app = FastAPI(dependencies=[Depends(require_admin_api_access)])
        self.app.include_router(checklists_router, prefix="/api/checklists")
        self.app.include_router(images_router, prefix="/api/images")
        self.app.include_router(cards_router, prefix="/api/cards")

        def test_db():
            with self.sessions() as db:
                yield db

        self.app.dependency_overrides[get_db] = test_db
        self.client = TestClient(self.app)

    def tearDown(self):
        self.client.close()
        self.db.close()
        self.engine.dispose()
        self.directory.cleanup()

    def upload(self, variant=None, data=None, card_id="card_en", headers=None):
        return self.client.put(f"/api/checklists/cards/{card_id}/image",
                               params={"variant_key": variant} if variant else {},
                               files={"file": ("corrected.png", self.png if data is None else data, "image/png")},
                               headers=self.headers if headers is None else headers)

    def reset(self, variant=None):
        return self.client.delete("/api/checklists/cards/card_en/image",
                                  params={"variant_key": variant} if variant else {}, headers=self.headers)

    def options(self):
        response = self.client.get("/api/checklists/cards/card_en", headers=self.headers)
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def test_variant_upload_updates_all_lists_without_changing_other_variants_or_language(self):
        response = self.upload("reverse holo")
        self.assertEqual(response.status_code, 200, response.text)
        options = self.options()
        self.assertFalse(options["has_image_override"])
        variants = {row["key"]: row for row in options["variants"]}
        self.assertFalse(variants["normal"]["has_image_override"])
        self.assertIsNone(variants["normal"]["image_url"])
        reverse = variants["reverse holo"]
        self.assertTrue(reverse["has_image_override"])
        self.assertIn(f"variant_id={self.variants['reverse holo']}", reverse["image_url"])
        for url in [reverse["image_url"], reverse["image_url"].replace("/small?", "/large?")]:
            image = self.client.get(url)
            self.assertEqual(image.status_code, 200, image.text)
            self.assertEqual(image.content, self.jpeg)
            self.assertEqual(image.headers["content-type"], "image/jpeg")
            self.assertEqual(self.client.get(url, headers={"If-None-Match": image.headers["etag"]}).status_code, 304)
        for url in [f"/api/checklists/lists/{self.list_id}", "/api/checklists/collections/set_en"]:
            detail = self.client.get(url).json()
            entries = {row["variant_key"]: row for row in detail["entries"]}
            self.assertEqual(entries["reverse holo"]["image_url"], reverse["image_url"])
            self.assertIsNone(entries["normal"]["image_url"])
        rows = self.client.get(f"/api/checklists/lists/{self.list_id}").json()["entries"]
        self.assertTrue(all((row["required_quantity"], row["owned_quantity"]) == (2, 1) for row in rows))
        with patch("api.images._get_or_fetch", return_value=(b"original", "image/webp")):
            self.assertEqual(self.client.get("/api/images/card/card_en/small").content, b"original")
            self.assertEqual(self.client.get("/api/images/card/card_ja/small").content, b"original")
        self.assertEqual(self.client.get(reverse["image_url"].replace("card_en", "card_ja")).status_code, 404)

    def test_default_variant_precedence_replacement_revision_and_reset(self):
        self.assertEqual(self.upload().status_code, 200)
        default = self.options()
        self.assertTrue(default["has_image_override"])
        self.assertTrue(all(row["image_url"] == default["image_override_url"] for row in default["variants"]))
        self.assertEqual(self.upload("reverse holo", image_bytes("blue")).status_code, 200)
        previous = next(row for row in self.options()["variants"] if row["key"] == "reverse holo")["image_url"]
        self.assertEqual(self.upload("reverse holo", image_bytes("green")).status_code, 200)
        current = next(row for row in self.options()["variants"] if row["key"] == "reverse holo")["image_url"]
        self.assertNotEqual(previous, current)
        self.assertEqual(self.client.get(current).content, normalize_photo(image_bytes("green"))[0])
        self.assertEqual(self.reset().status_code, 200)
        self.assertEqual(self.client.get(current).content, normalize_photo(image_bytes("green"))[0])
        self.assertEqual(self.upload().status_code, 200)
        self.assertEqual(self.reset("reverse holo").status_code, 200)
        variants = self.options()["variants"]
        self.assertTrue(all(not row["has_image_override"] for row in variants))
        self.assertTrue(all(self.client.get(row["image_url"]).content == self.jpeg for row in variants))
        self.assertEqual(self.reset().status_code, 200)
        with patch("api.images._get_or_fetch", return_value=(b"original", "image/webp")):
            self.assertEqual(self.client.get("/api/images/card/card_en/small").content, b"original")

    def test_invalid_uploads_and_unknown_variants_leave_no_saved_artwork(self):
        for data in (b"", b"not an image"):
            self.assertEqual(self.upload(data=data).status_code, 422)
        self.assertEqual(self.upload(data=b"x" * (MAX_UPLOAD_BYTES + 1)).status_code, 413)
        self.assertEqual(self.upload("invented").status_code, 422)
        self.assertEqual(self.upload(card_id="absent_en").status_code, 404)
        self.assertEqual(self.db.query(ImageCache).count(), 0)

    def test_guests_and_trainers_cannot_upload_or_reset_artwork(self):
        for headers in ({}, self.trainer_headers):
            self.assertIn(self.upload(headers=headers).status_code, (401, 403))
            response = self.client.delete("/api/checklists/cards/card_en/image", headers=headers)
            self.assertIn(response.status_code, (401, 403))
        self.assertEqual(self.db.query(ImageCache).count(), 0)

    def test_custom_variant_rename_keeps_artwork_and_deletion_removes_it(self):
        created = self.client.post("/api/checklists/custom-variants", json={"card_id": "card_en", "name": "Stamped"}, headers=self.headers)
        self.assertEqual(created.status_code, 200, created.text)
        variant_id = created.json()["id"]
        self.assertEqual(self.upload("stamped").status_code, 200)
        renamed = self.client.put(f"/api/checklists/custom-variants/{variant_id}", json={"name": "Event Stamp"}, headers=self.headers)
        self.assertEqual(renamed.status_code, 200, renamed.text)
        self.assertTrue(renamed.json()["has_image_override"])
        self.assertEqual(self.client.get(renamed.json()["image_url"]).content, self.jpeg)
        deleted = self.client.delete(f"/api/checklists/custom-variants/{variant_id}", headers=self.headers)
        self.assertEqual(deleted.status_code, 200, deleted.text)
        self.db.expire_all()
        self.assertIsNone(get_override(self.db, "card_en", variant_id))

    def test_sync_preserves_uploaded_default_and_variant_images(self):
        self.assertEqual(self.upload().status_code, 200)
        self.assertEqual(self.upload("reverse holo", image_bytes("blue")).status_code, 200)
        before = self.options()
        self.db.expire_all()
        upsert_card(self.db, {"id": "card_en", "lang": "en", "images_small": "https://example.test/new.webp", "images_large": "https://example.test/new-large.webp"})
        self.db.commit()
        after = self.options()
        self.assertEqual(after["image_override_url"], before["image_override_url"])
        self.assertEqual(after["variants"], before["variants"])
        self.assertEqual(self.client.get(after["image_override_url"]).content, self.jpeg)
        detail = self.client.get("/api/cards/card_en", headers=self.headers)
        self.assertEqual(detail.status_code, 200, detail.text)
        self.assertEqual(detail.json()["image_override_url"], before["image_override_url"])
        self.assertEqual(detail.json()["images_small"], "https://example.test/new.webp")

    def test_list_covers_upload_replace_remove_and_preserve_cards_for_each_list_type(self):
        for kind in ('binder', 'deck', 'graded'):
            created = self.client.post('/api/checklists/lists', json={'name': kind + ' cover', 'type': kind}, headers=self.headers)
            self.assertEqual(created.status_code, 200, created.text)
            list_id = created.json()['id']
            endpoint = f'/api/checklists/lists/{list_id}/image'
            self.assertIsNone(created.json()['image_url'])
            first = self.client.put(endpoint, files={'file': ('cover.png', self.png, 'image/png')}, headers=self.headers)
            self.assertEqual(first.status_code, 200, first.text)
            before = self.client.get(f'/api/checklists/lists/{list_id}', headers=self.headers).json()
            first_url = before['list']['image_url']
            response = self.client.get(first_url, headers=self.headers)
            self.assertEqual(response.content, self.jpeg)
            self.assertEqual(response.headers['cache-control'], 'no-store')
            self.assertEqual(response.headers['content-type'], 'image/jpeg')
            self.assertEqual(self.client.get(first_url).status_code, 404)
            self.assertEqual(self.client.put(endpoint, files={'file': ('blue.png', image_bytes('blue'), 'image/png')}, headers=self.headers).status_code, 200)
            after = self.client.get(f'/api/checklists/lists/{list_id}', headers=self.headers).json()
            self.assertNotEqual(first_url, after['list']['image_url'])
            self.assertEqual(before['entries'], after['entries'])
            self.assertEqual(self.client.get(after['list']['image_url'], headers=self.headers).content, normalize_photo(image_bytes('blue'))[0])
            self.assertEqual(self.client.delete(endpoint, headers=self.headers).status_code, 200)
            self.assertEqual(self.client.get(endpoint, headers=self.headers).status_code, 404)
            self.assertIsNone(self.client.get(f'/api/checklists/lists/{list_id}', headers=self.headers).json()['list']['image_url'])

    def test_list_cover_guest_visibility_validation_and_deletion_cleanup(self):
        from services.list_covers import get_image
        endpoint = f'/api/checklists/lists/{self.list_id}/image'
        for headers in ({}, self.trainer_headers):
            self.assertEqual(self.client.put(endpoint, files={'file': ('cover.png', self.png, 'image/png')}, headers=headers).status_code, 401)
            self.assertEqual(self.client.delete(endpoint, headers=headers).status_code, 401)
        for data, status in ((b'', 422), (b'<svg>not a raster</svg>', 422), (b'x' * (MAX_UPLOAD_BYTES + 1), 413)):
            self.assertEqual(self.client.put(endpoint, files={'file': ('bad.png', data, 'image/png')}, headers=self.headers).status_code, status)
        self.assertEqual(self.client.put('/api/checklists/lists/999999/image', files={'file': ('cover.png', self.png, 'image/png')}, headers=self.headers).status_code, 404)
        self.assertEqual(self.client.put(endpoint, files={'file': ('cover.png', self.png, 'image/png')}, headers=self.headers).status_code, 200)
        public = self.client.get('/api/checklists/lists').json()[0]
        self.assertEqual(self.client.get(public['image_url']).status_code, 200)
        self.client.put(f'/api/checklists/lists/{self.list_id}', json={'is_public': False}, headers=self.headers)
        self.assertEqual(self.client.get(public['image_url']).status_code, 404)
        self.assertEqual(self.client.get(public['image_url'], headers=self.headers).status_code, 200)
        self.assertEqual(self.client.delete(f'/api/checklists/lists/{self.list_id}', headers=self.headers).status_code, 200)
        with self.sessions() as db:
            self.assertIsNone(get_image(db, self.list_id))

    def test_full_backup_restore_to_another_database_preserves_images_ids_and_schema(self):
        columns_before = {table: [row["name"] for row in inspect(self.engine).get_columns(table)] for table in inspect(self.engine).get_table_names()}
        self.assertEqual(self.upload().status_code, 200)
        self.assertEqual(self.upload("reverse holo", image_bytes("blue")).status_code, 200)
        original = self.options()
        cover_endpoint = f'/api/checklists/lists/{self.list_id}/image'
        self.assertEqual(self.client.put(cover_endpoint, files={'file': ('cover.png', self.png, 'image/png')}, headers=self.headers).status_code, 200)
        cover_url = self.client.get(f'/api/checklists/lists/{self.list_id}', headers=self.headers).json()['list']['image_url']
        snapshot = create_snapshot(self.engine, self.root / "export.sqlite3")
        target = create_sqlite_engine(f"sqlite:///{(self.root / 'moved.sqlite3').as_posix()}")
        try:
            initialize_schema(target, Base.metadata)
            stage_restore(target, snapshot, Base.metadata)
            self.assertTrue(apply_pending_restore(target, Base.metadata, self.root / "backups"))
            initialize_schema(target, Base.metadata)
            with sessionmaker(bind=target)() as db:
                from services.list_covers import get_image, metadata
                self.assertEqual(get_image(db, self.list_id).data, self.jpeg)
                self.assertEqual(metadata(db, self.list_id)['image_url'], cover_url)
                data = {"id": "card_en", "variants": [{"key": key, "variant_id": value} for key, value in self.variants.items()]}
                annotate_image_overrides(db, [data])
                self.assertEqual(data["image_override_url"], original["image_override_url"])
                self.assertEqual([row["image_url"] for row in data["variants"]], [row["image_url"] for row in original["variants"]])
                self.assertEqual(get_card_image("card_en", "large", db=db).body, self.jpeg)
                self.assertEqual(get_card_image("card_en", "small", db=db, variant_id=self.variants["reverse holo"]).body, normalize_photo(image_bytes("blue"))[0])
                self.assertEqual([(row.required_quantity, row.owned_quantity) for row in db.query(ChecklistEntry).all()], [(2, 1), (2, 1)])
            with target.connect() as connection:
                self.assertEqual(connection.exec_driver_sql("PRAGMA user_version").scalar_one(), 1)
            columns_after = {table: [row["name"] for row in inspect(target).get_columns(table)] for table in inspect(target).get_table_names()}
            self.assertEqual(columns_before, columns_after)
        finally:
            target.dispose()


if __name__ == "__main__":
    unittest.main()
