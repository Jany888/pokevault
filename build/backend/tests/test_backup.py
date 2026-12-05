import sqlite3
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

try:
    from fastapi import HTTPException

    from api import backup as backup_api
    from models import Base, Setting
    from services.sqlite_database import create_sqlite_engine, initialize_schema, pending_restore_path, validate_snapshot

    DEPS_AVAILABLE = True
except ModuleNotFoundError:
    DEPS_AVAILABLE = False


class ChunkedUpload:
    def __init__(self, payload: bytes, filename: str = "backup.sqlite3", chunk_size: int = 65536):
        self.filename = filename
        self._payload = payload
        self._position = 0
        self._chunk_size = chunk_size
        self.requested_sizes = []

    async def read(self, size: int = -1) -> bytes:
        self.requested_sizes.append(size)
        if self._position >= len(self._payload):
            return b""
        chunk_size = self._chunk_size if size < 0 else min(size, self._chunk_size)
        chunk = self._payload[self._position:self._position + chunk_size]
        self._position += len(chunk)
        return chunk


class InterruptedUpload(ChunkedUpload):
    async def read(self, size: int = -1) -> bytes:
        if self._position:
            raise OSError("upload interrupted")
        return await super().read(size)


@unittest.skipUnless(DEPS_AVAILABLE, "FastAPI dependencies are not installed")
class BackupCommandTests(unittest.TestCase):
    def setUp(self):
        self.admin = SimpleNamespace(role="admin")
        self.temp_dir = tempfile.TemporaryDirectory()
        path = Path(self.temp_dir.name) / "db" / "app.sqlite3"
        self.engine = create_sqlite_engine(f"sqlite:///{path.as_posix()}")
        initialize_schema(self.engine, Base.metadata)
        with self.engine.begin() as connection:
            connection.execute(Setting.__table__.insert().values(key="backup_marker", value="committed"))

    def tearDown(self):
        self.engine.dispose()
        self.temp_dir.cleanup()

    def test_full_backup_is_a_valid_complete_sqlite_database(self):
        with patch.object(backup_api, "BACKUP_DIR", self.temp_dir.name), \
             patch.object(backup_api, "engine", self.engine):
            response = backup_api.download_backup(include="full", current_user=self.admin)
        self.assertTrue(response.filename.endswith(".sqlite3"))
        self.assertEqual(response.headers["Cache-Control"], "no-store")
        validate_snapshot(response.path, Base.metadata)
        with closing(sqlite3.connect(response.path)) as connection:
            self.assertEqual(connection.execute("SELECT value FROM settings WHERE key='backup_marker'").fetchone()[0], "committed")
            tables = {row[0] for row in connection.execute("SELECT name FROM sqlite_master WHERE type='table'")}
            self.assertTrue({"cards", "sets", "card_variants", "checklist_entries", "binders", "users", "settings"}.issubset(tables))

    def test_partial_table_backup_is_explicitly_rejected(self):
        with self.assertRaises(HTTPException) as raised:
            backup_api.download_backup(include="collection", current_user=self.admin)
        self.assertEqual(raised.exception.status_code, 400)

    def test_non_admin_cannot_download_database(self):
        with self.assertRaises(HTTPException) as raised:
            backup_api.download_backup(include="full", current_user=SimpleNamespace(role="user"))
        self.assertEqual(raised.exception.status_code, 403)


@unittest.skipUnless(DEPS_AVAILABLE, "FastAPI dependencies are not installed")
class RestoreBackupTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.admin = SimpleNamespace(role="admin")
        self.temp_dir = tempfile.TemporaryDirectory()
        self.backup_dir = Path(self.temp_dir.name) / "backups"
        self.backup_dir.mkdir()
        path = Path(self.temp_dir.name) / "db" / "app.sqlite3"
        self.engine = create_sqlite_engine(f"sqlite:///{path.as_posix()}")
        initialize_schema(self.engine, Base.metadata)
        with self.engine.begin() as connection:
            connection.execute(Setting.__table__.insert().values(key="backup_marker", value="before"))
        with patch.object(backup_api, "BACKUP_DIR", str(self.backup_dir)), patch.object(backup_api, "engine", self.engine):
            response = backup_api.download_backup(include="full", current_user=self.admin)
        self.payload = Path(response.path).read_bytes()
        Path(response.path).unlink()

    def tearDown(self):
        self.engine.dispose()
        self.temp_dir.cleanup()

    def _patches(self):
        return (
            patch.object(backup_api, "BACKUP_DIR", str(self.backup_dir)),
            patch.object(backup_api, "engine", self.engine),
        )

    def _remaining_files(self):
        return list(self.backup_dir.iterdir())

    async def test_restore_is_streamed_and_staged_without_replacing_live_data(self):
        upload = ChunkedUpload(self.payload, filename="BACKUP.SQLITE3")
        with self.engine.begin() as connection:
            connection.execute(Setting.__table__.update().where(Setting.key == "backup_marker").values(value="current"))
        backup_dir, engine = self._patches()
        with backup_dir, engine:
            result = await backup_api.restore_backup(upload, current_user=self.admin)
        self.assertTrue(result["restart_required"])
        self.assertTrue(pending_restore_path(self.engine).is_file())
        with self.engine.connect() as connection:
            self.assertEqual(connection.execute(Setting.__table__.select().where(Setting.key == "backup_marker")).first().value, "current")
        self.assertGreater(len(upload.requested_sizes), 2)
        self.assertTrue(all(size == backup_api.RESTORE_CHUNK_SIZE for size in upload.requested_sizes))
        self.assertEqual(self._remaining_files(), [])

    async def test_invalid_sqlite_upload_is_rejected_and_removed(self):
        backup_dir, engine = self._patches()
        with backup_dir, engine, self.assertRaises(HTTPException) as raised:
            await backup_api.restore_backup(ChunkedUpload(b"broken"), current_user=self.admin)
        self.assertEqual(raised.exception.status_code, 400)
        self.assertFalse(pending_restore_path(self.engine).exists())
        self.assertEqual(self._remaining_files(), [])

    async def test_empty_restore_is_rejected(self):
        backup_dir, engine = self._patches()
        with backup_dir, engine, self.assertRaises(HTTPException) as raised:
            await backup_api.restore_backup(ChunkedUpload(b""), current_user=self.admin)
        self.assertEqual(raised.exception.status_code, 400)
        self.assertEqual(self._remaining_files(), [])

    async def test_postgresql_dumps_and_missing_filenames_are_rejected(self):
        for filename in [None, "backup.sql"]:
            with self.subTest(filename=filename), self.assertRaises(HTTPException) as raised:
                await backup_api.restore_backup(ChunkedUpload(b"SELECT 1;", filename=filename), current_user=self.admin)
            self.assertEqual(raised.exception.status_code, 400)
        self.assertEqual(self._remaining_files(), [])

    async def test_interrupted_upload_removes_partial_file(self):
        upload = InterruptedUpload(b"SELECT 1;", chunk_size=3)
        backup_dir, engine = self._patches()
        with backup_dir, engine, self.assertRaises(OSError):
            await backup_api.restore_backup(upload, current_user=self.admin)
        self.assertEqual(self._remaining_files(), [])

    async def test_oversized_upload_is_rejected_and_removed(self):
        backup_dir, engine = self._patches()
        with backup_dir, engine, patch.object(backup_api, "MAX_RESTORE_BYTES", 2), self.assertRaises(HTTPException) as raised:
            await backup_api.restore_backup(ChunkedUpload(b"too large"), current_user=self.admin)
        self.assertEqual(raised.exception.status_code, 413)
        self.assertEqual(self._remaining_files(), [])


if __name__ == "__main__":
    unittest.main()
