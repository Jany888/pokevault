"""First-run setup is one-time, race-safe, and stores only salted password hashes."""

import json
import os
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch

from fastapi import Depends, FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.orm import sessionmaker

from api.auth import InitialAdminRequest, _queue_initial_catalogue, require_admin_api_access, router
from database import Base, get_db
from models import Binder, Setting, User, UserSetting
from services.auth import admin_setup_required, bootstrap_admin, hash_password, verify_password
from services.sqlite_database import create_sqlite_engine, initialize_schema

PASSWORD = "test-setup-passphrase-2026"


class InitialAdminSetupTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.engine = create_sqlite_engine(f"sqlite:///{(Path(self.directory.name) / 'test.sqlite3').as_posix()}")
        initialize_schema(self.engine, Base.metadata)
        self.sessions = sessionmaker(bind=self.engine)
        self.db = self.sessions()
        app = FastAPI(dependencies=[Depends(require_admin_api_access)])
        app.include_router(router, prefix="/api/auth")

        def test_db():
            with self.sessions() as db:
                yield db

        app.dependency_overrides[get_db] = test_db
        self.client = TestClient(app)
        self.background = patch("api.auth._queue_initial_catalogue")
        self.background.start()
        self.env = patch.dict(os.environ, {"ADMIN_USERNAME": "admin", "ADMIN_PASSWORD": "", "GEMINI_API_KEY": ""})
        self.env.start()

    def tearDown(self):
        self.env.stop()
        self.background.stop()
        self.client.close()
        self.db.close()
        self.engine.dispose()
        self.directory.cleanup()

    def setup_admin(self, username="admin", password=PASSWORD, **values):
        return self.client.post("/api/auth/setup", json={"username": username, "password": password, "confirm_password": password, **values})

    def test_empty_first_boot_waits_for_web_setup_and_does_not_generate_or_log_a_password(self):
        with self.assertLogs("services.auth", level="INFO") as logs:
            bootstrap_admin(self.db)
        self.assertEqual(self.db.query(User).count(), 0)
        response = self.client.get("/api/auth/mode")
        self.assertEqual(response.status_code, 200)
        self.assertTrue(response.json()["setup_required"])
        self.assertEqual(response.json()["setup_username"], "admin")
        self.assertEqual(response.headers["cache-control"], "no-store")
        self.assertFalse(any("Initial admin password:" in line for line in logs.output))
        self.assertEqual(self.client.put("/api/auth/me/password", json={}).status_code, 401)

    def test_setup_hashes_the_password_and_returns_a_valid_session_without_credentials(self):
        with self.assertLogs("services.auth", level="INFO") as logs:
            response = self.setup_admin(username="Misty")
        self.assertEqual(response.status_code, 201, response.text)
        self.assertNotIn(PASSWORD, response.text)
        self.assertNotIn("hashed_password", response.text)
        self.assertNotIn(PASSWORD, " ".join(logs.output))
        self.assertEqual(response.headers["cache-control"], "no-store")
        user = self.db.query(User).one()
        self.assertEqual(user.username, "Misty")
        self.assertTrue(user.hashed_password.startswith("$2b$"))
        self.assertNotEqual(user.hashed_password, PASSWORD)
        self.assertTrue(verify_password(PASSWORD, user.hashed_password))
        self.assertFalse(verify_password("wrong password", user.hashed_password))
        self.assertFalse(verify_password("x" * 200, user.hashed_password))
        self.assertFalse(user.must_change_password)
        self.assertFalse(self.client.get("/api/auth/mode").json()["setup_required"])
        headers = {"Authorization": "Bearer " + response.json()["access_token"]}
        self.assertEqual(self.client.get("/api/auth/me", headers=headers).json()["username"], "Misty")
        self.assertEqual(self.client.post("/api/auth/login", data={"username": "Misty", "password": PASSWORD}).status_code, 200)
        self.assertEqual(self.client.post("/api/auth/login", data={"username": "Misty", "password": "incorrect"}).status_code, 401)
        self.assertFalse(any(PASSWORD in row.value for row in self.db.query(Setting)))

    def test_setup_and_restart_cannot_reset_an_existing_administrator(self):
        self.assertEqual(self.setup_admin().status_code, 201)
        original = self.db.query(User).one()
        user_id, hashed = original.id, original.hashed_password
        self.db.add(Binder(name="Keep my binder", user_id=user_id, binder_type="binder"))
        self.db.commit()
        response = self.setup_admin(username="attacker", password="another-test-password")
        self.assertEqual(response.status_code, 409)
        with patch.dict(os.environ, {"ADMIN_PASSWORD": "different-env-password"}):
            bootstrap_admin(self.db)
        self.db.expire_all()
        self.assertEqual(self.db.query(User).count(), 1)
        self.assertEqual(self.db.get(User, user_id).hashed_password, hashed)
        self.assertEqual(self.db.query(Binder).one().name, "Keep my binder")
        with self.engine.connect() as connection:
            self.assertEqual(connection.exec_driver_sql("PRAGMA user_version").scalar_one(), 1)

    def test_disabled_administrator_also_closes_public_setup(self):
        self.db.add(User(username="original", hashed_password=hash_password(PASSWORD), role="admin", is_active=False))
        self.db.commit()
        self.assertFalse(admin_setup_required(self.db))
        self.assertEqual(self.setup_admin().status_code, 409)
        bootstrap_admin(self.db)
        self.assertTrue(self.db.query(User).one().is_active)
        self.assertTrue(verify_password(PASSWORD, self.db.query(User).one().hashed_password))

    def test_environment_provisioning_still_hashes_and_never_logs_the_password(self):
        with patch.dict(os.environ, {"ADMIN_PASSWORD": PASSWORD, "ADMIN_BOOTSTRAP_LOG": "true"}), self.assertLogs("services.auth", level="INFO") as logs:
            bootstrap_admin(self.db)
        self.assertFalse(admin_setup_required(self.db))
        self.assertTrue(verify_password(PASSWORD, self.db.query(User).one().hashed_password))
        self.assertNotIn(PASSWORD, " ".join(logs.output))
        self.assertEqual(self.setup_admin().status_code, 409)

    def test_two_simultaneous_setup_requests_create_exactly_one_admin(self):
        with ThreadPoolExecutor(max_workers=2) as workers:
            responses = list(workers.map(self.setup_admin, ["first", "second"]))
        self.assertEqual(sorted(response.status_code for response in responses), [201, 409])
        self.assertEqual(self.db.query(User).count(), 1)
        self.assertTrue(verify_password(PASSWORD, self.db.query(User).one().hashed_password))

    def test_validation_rejects_bad_passwords_without_echoing_any_submitted_secrets(self):
        bodies = [
            {"username": "admin", "password": "short", "confirm_password": "short"},
            {"username": "admin", "password": PASSWORD, "confirm_password": "different-passphrase"},
            {"username": "admin", "password": "x" * 73, "confirm_password": "x" * 73},
            {"username": "admin", "password": "\u754c" * 25, "confirm_password": "\u754c" * 25},
            {"username": "admin", "password": " " * 16, "confirm_password": " " * 16},
            {"username": "admin", "password": PASSWORD},
            {"username": "admin", "password": PASSWORD, "confirm_password": PASSWORD, "role": "admin"},
            {"username": "a", "password": PASSWORD, "confirm_password": PASSWORD},
            {"username": "\n\n", "password": PASSWORD, "confirm_password": PASSWORD},
            [PASSWORD],
        ]
        for body in bodies:
            with self.subTest(body_type=type(body).__name__):
                response = self.client.post("/api/auth/setup", json=body)
                self.assertEqual(response.status_code, 422, response.text)
                self.assertNotIn(PASSWORD, response.text)
                self.assertNotIn('"input"', response.text)
        broken = self.client.post("/api/auth/setup", content='{"password": "' + PASSWORD + '"', headers={"content-type": "application/json"})
        self.assertEqual(broken.status_code, 422)
        self.assertNotIn(PASSWORD, broken.text)
        self.assertEqual(self.db.query(User).count(), 0)
        request = InitialAdminRequest(username="admin", password=PASSWORD, confirm_password=PASSWORD)
        self.assertNotIn(PASSWORD, str(request))

    def test_unicode_password_and_fresh_random_salt(self):
        password = "\u754c" * 12
        self.assertEqual(self.setup_admin(password=password).status_code, 201)
        hashed = self.db.query(User).one().hashed_password
        self.assertTrue(verify_password(password, hashed))
        self.assertNotEqual(hash_password(password), hashed)

    def test_setup_never_takes_over_an_existing_username_or_changes_other_data(self):
        legacy = User(username="admin", hashed_password=hash_password("legacy-test-password"), role="trainer", is_active=True)
        self.db.add(legacy)
        self.db.commit()
        user_id, original = legacy.id, legacy.hashed_password
        self.assertEqual(self.setup_admin().status_code, 409)
        self.assertEqual(self.db.get(User, user_id).hashed_password, original)
        with patch.dict(os.environ, {"GEMINI_API_KEY": "first-start-key"}):
            self.assertEqual(self.setup_admin(username="new-admin").status_code, 201)
        self.db.expire_all()
        self.assertEqual(self.db.get(User, user_id).hashed_password, original)
        self.assertEqual(self.db.query(UserSetting).filter_by(key="gemini_api_key").one().value, "first-start-key")

    def test_scheduled_work_waits_for_setup_and_initial_catalogue_can_be_started_afterwards(self):
        from services.scheduler import _enqueue_sync
        with patch("database.SessionLocal", self.sessions), patch("services.sync_jobs.enqueue") as enqueue:
            self.assertEqual(_enqueue_sync("catalogue"), {"status": "setup_required"})
            enqueue.assert_not_called()
            self.assertEqual(self.setup_admin().status_code, 201)
            _enqueue_sync("catalogue")
            enqueue.assert_called_once()
        # Call the actual callback, independently of the API background-task mock.
        with patch("services.sync_jobs.enqueue") as enqueue:
            _queue_initial_catalogue(self.engine)
            self.assertTrue(enqueue.call_args.kwargs["automatic"])
