import tempfile
import threading
import unittest
import sqlite3
from contextlib import closing
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

try:
    from sqlalchemy import Column, ForeignKey, Integer, String, inspect, text
    from sqlalchemy.exc import IntegrityError
    from sqlalchemy.orm import declarative_base, sessionmaker
    from services.sqlite_database import SCHEMA_VERSION, apply_pending_restore, create_snapshot, create_sqlite_engine, initialize_schema, pending_restore_path, stage_restore, validate_snapshot
    DEPS_AVAILABLE = True
except ModuleNotFoundError:
    DEPS_AVAILABLE = False


@unittest.skipUnless(DEPS_AVAILABLE, "SQLAlchemy is not installed")
class SQLiteDatabaseTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.path = Path(self.directory.name) / "db" / "app.sqlite3"
        self.engine = create_sqlite_engine(f"sqlite:///{self.path.as_posix()}")
        self.base = declarative_base()

        class Job(self.base):
            __tablename__ = "jobs"
            id = Column(Integer, primary_key=True)
            status = Column(String, nullable=False)

        class Entry(self.base):
            __tablename__ = "entries"
            id = Column(Integer, primary_key=True)
            job_id = Column(Integer, ForeignKey("jobs.id"), nullable=False)

        self.job = Job
        self.entry = Entry
        initialize_schema(self.engine, self.base.metadata)
        self.sessions = sessionmaker(bind=self.engine)

    def tearDown(self):
        self.engine.dispose()
        self.directory.cleanup()

    def test_file_database_persists_across_engine_recreation(self):
        with self.sessions.begin() as db:
            db.add(self.job(id=1, status="pending"))
        self.engine.dispose()
        replacement = create_sqlite_engine(f"sqlite:///{self.path.as_posix()}")
        try:
            initialize_schema(replacement, self.base.metadata)
            with replacement.connect() as connection:
                self.assertEqual(connection.execute(text("SELECT status FROM jobs")).scalar_one(), "pending")
                self.assertEqual(connection.exec_driver_sql("PRAGMA journal_mode").scalar_one(), "wal")
                self.assertEqual(connection.exec_driver_sql("PRAGMA foreign_keys").scalar_one(), 1)
            self.assertEqual(set(inspect(replacement).get_table_names()), {"jobs", "entries"})
        finally:
            replacement.dispose()

    def test_foreign_keys_are_enforced(self):
        with self.assertRaises(IntegrityError), self.sessions.begin() as db:
            db.add(self.entry(job_id=999))

    def test_incompatible_schema_is_not_silently_modified(self):
        with self.engine.begin() as connection:
            connection.exec_driver_sql("DROP TABLE entries")
        with self.assertRaisesRegex(RuntimeError, "missing tables or columns: entries"):
            initialize_schema(self.engine, self.base.metadata)
        self.assertNotIn("entries", inspect(self.engine).get_table_names())

    def test_unknown_schema_version_is_not_migrated(self):
        with self.engine.begin() as connection:
            connection.exec_driver_sql("PRAGMA user_version=999")
        with self.assertRaisesRegex(RuntimeError, "Unsupported SQLite schema version 999"):
            initialize_schema(self.engine, self.base.metadata)

    def test_competing_locked_claims_only_claim_a_job_once(self):
        with self.sessions.begin() as db:
            db.add(self.job(id=1, status="pending"))
        barrier = threading.Barrier(2)

        def claim():
            barrier.wait(timeout=10)
            with self.sessions.begin() as db:
                job = db.query(self.job).filter_by(status="pending").with_for_update(skip_locked=True).first()
                if job is None:
                    return None
                job.status = "processing"
                return job.id

        with ThreadPoolExecutor(max_workers=2) as executor:
            futures = [executor.submit(claim) for unused in range(2)]
            self.assertEqual(sorted(result for future in futures if (result := future.result(timeout=10)) is not None), [1])

    def test_postgresql_url_is_rejected_without_conversion(self):
        with self.assertRaisesRegex(RuntimeError, "Existing PostgreSQL data is not converted or removed"):
            create_sqlite_engine("postgresql://localhost/old")

    def test_snapshot_includes_committed_wal_data(self):
        with self.sessions.begin() as db:
            db.add(self.job(id=1, status="snapshot"))
        backup = Path(self.directory.name) / "backup.sqlite3"
        create_snapshot(self.engine, backup)
        validate_snapshot(backup, self.base.metadata)
        with closing(sqlite3.connect(backup)) as connection:
            self.assertEqual(connection.execute("SELECT status FROM jobs").fetchone()[0], "snapshot")

    def test_restore_is_staged_until_startup_and_preserves_a_safety_snapshot(self):
        with self.sessions.begin() as db:
            db.add(self.job(id=1, status="original"))
        backup = Path(self.directory.name) / "backup.sqlite3"
        create_snapshot(self.engine, backup)
        with self.sessions.begin() as db:
            db.query(self.job).filter_by(id=1).update({"status": "current"})
        stage_restore(self.engine, backup, self.base.metadata)
        with self.sessions() as db:
            self.assertEqual(db.get(self.job, 1).status, "current")
        self.engine.dispose()
        backups = Path(self.directory.name) / "backups"
        self.assertTrue(apply_pending_restore(self.engine, self.base.metadata, backups))
        with self.sessions() as db:
            self.assertEqual(db.get(self.job, 1).status, "original")
        self.assertFalse(pending_restore_path(self.engine).exists())
        safety_backup = next(backups.glob("pre_restore_*.sqlite3"))
        with closing(sqlite3.connect(safety_backup)) as connection:
            self.assertEqual(connection.execute("SELECT status FROM jobs").fetchone()[0], "current")

    def test_invalid_restore_does_not_replace_an_existing_pending_restore(self):
        backup = Path(self.directory.name) / "backup.sqlite3"
        create_snapshot(self.engine, backup)
        stage_restore(self.engine, backup, self.base.metadata)
        staged_bytes = pending_restore_path(self.engine).read_bytes()
        incompatible = Path(self.directory.name) / "incompatible.sqlite3"
        with closing(sqlite3.connect(incompatible)) as connection:
            connection.execute("CREATE TABLE unrelated (id INTEGER)")
        with self.assertRaisesRegex(RuntimeError, "Unsupported SQLite schema"):
            stage_restore(self.engine, incompatible, self.base.metadata)
        self.assertEqual(pending_restore_path(self.engine).read_bytes(), staged_bytes)

    def test_v1_schema_upgrades_cleanly_to_current(self):
        with self.sessions.begin() as db:
            db.add(self.job(id=1, status="keep-me"))
        with self.engine.begin() as connection:
            connection.exec_driver_sql("PRAGMA user_version=1")
        initialize_schema(self.engine, self.base.metadata)
        with self.engine.connect() as connection:
            self.assertEqual(connection.exec_driver_sql("PRAGMA user_version").scalar_one(), SCHEMA_VERSION)
            self.assertEqual(connection.execute(text("SELECT status FROM jobs WHERE id=1")).scalar_one(), "keep-me")


if __name__ == "__main__":
    unittest.main()
