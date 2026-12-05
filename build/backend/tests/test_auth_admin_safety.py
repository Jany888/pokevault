import unittest
import datetime
import os
from unittest.mock import patch

try:
    from fastapi import HTTPException, Response
    from starlette.requests import Request
    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker

    from api.auth import UpdateUserRequest, change_username, delete_user, get_auth_mode, get_current_user, require_admin_api_access, update_user
    from api.guest import get_guest_collection
    from database import Base, default_database_url
    from models import Card, CollectionItem, Trade, TradeItem, User, UserSetting, Setting
    from services.auth import bootstrap_admin, create_access_token

    API_TEST_DEPS_AVAILABLE = True
except ModuleNotFoundError:
    API_TEST_DEPS_AVAILABLE = False


@unittest.skipUnless(API_TEST_DEPS_AVAILABLE, "Backend dependencies are not installed in this lightweight test environment")
class AuthAdminSafetyTests(unittest.TestCase):
    def setUp(self):
        engine = create_engine("sqlite:///:memory:")
        Base.metadata.create_all(engine)
        Session = sessionmaker(bind=engine)
        self.db = Session()
        self.admin = User(username="admin", hashed_password="x", role="admin", is_active=True)
        self.db.add(self.admin)
        self.db.commit()
        self.db.refresh(self.admin)

    def tearDown(self):
        self.db.close()

    def test_anonymous_access_is_never_an_administrator(self):
        with patch.dict(os.environ, {"USER_MODE": "single"}):
            with self.assertRaises(HTTPException) as exc:
                get_current_user(token=None, db=self.db)
        self.assertEqual(exc.exception.status_code, 401)

    def test_only_the_administrator_token_is_accepted(self):
        trainer = User(username="guest", hashed_password="x", role="trainer", is_active=True)
        self.db.add(trainer)
        self.db.commit()
        token = create_access_token({"sub": str(trainer.id), "role": "trainer"})
        with self.assertRaises(HTTPException) as exc:
            get_current_user(token=token, db=self.db)
        self.assertEqual(exc.exception.status_code, 401)
        admin_token = create_access_token({"sub": str(self.admin.id), "role": "admin"})
        self.assertEqual(get_current_user(token=admin_token, db=self.db).id, self.admin.id)

    def test_renaming_the_account_changes_login_and_survives_restart(self):
        from fastapi.security import OAuth2PasswordRequestForm
        from api.auth import login
        from services.auth import hash_password
        password = "Trainer-login-test-2026"
        self.admin.hashed_password = hash_password(password)
        self.db.commit()
        user_id, saved_hash = self.admin.id, self.admin.hashed_password
        token = create_access_token({"sub": str(user_id), "role": "admin"})
        change_username({"username": "  new-trainer  "}, current_user=self.admin, db=self.db)
        request = Request({"type": "http", "method": "POST", "path": "/api/auth/login", "headers": []})

        def sign_in(username):
            return login(request=request, form_data=OAuth2PasswordRequestForm(username=username, password=password), db=self.db)

        self.assertEqual(sign_in("new-trainer").user["id"], user_id)
        with self.assertRaises(HTTPException) as exc:
            sign_in("admin")
        self.assertEqual(exc.exception.status_code, 401)
        self.assertEqual(get_current_user(token=token, db=self.db).username, "new-trainer")
        with patch.dict(os.environ, {"ADMIN_USERNAME": "admin", "ADMIN_PASSWORD": "different-environment-password"}):
            bootstrap_admin(self.db)
        self.db.expire_all()
        self.assertEqual(sign_in("new-trainer").user["username"], "new-trainer")
        self.assertEqual(self.db.get(User, user_id).hashed_password, saved_hash)
        self.assertEqual(self.db.query(User).count(), 1)

    def test_login_mode_is_always_locked_on(self):
        with patch.dict(os.environ, {"USER_MODE": "single"}):
            self.assertEqual(get_auth_mode(self.db), {
                "multi_user": True,
                "locked": True,
                "single_admin": True,
                "guest_collection": True,
                "setup_required": False,
            })

    def test_guest_api_cannot_reach_management_or_write_endpoints(self):
        for method, path in [
            ("GET", "/api/settings/"),
            ("POST", "/api/checklists/cards/card_en/image/restore-original"),
            ("GET", "/api/collection/"),
            ("POST", "/api/collection/"),
            ("DELETE", "/api/collection/1"),
            ("PUT", "/api/settings/"),
            ("POST", "/api/guest/collection"),
            ("POST", "/api/checklists/lists"),
            ("PUT", "/api/checklists/lists/1"),
            ("DELETE", "/api/checklists/lists/1"),
            ("POST", "/api/checklists/lists/1/cards"),
            ("POST", "/api/checklists/collections/example_en"),
            ("PUT", "/api/checklists/lists/1/entries/1"),
            ("GET", "/api/settings/fetch-log"),
            ("GET", "/api/settings/fetch-log/download"),
            ("DELETE", "/api/settings/fetch-log"),
        ]:
            request = Request({"type": "http", "method": method, "path": path, "headers": []})
            with self.subTest(method=method, path=path):
                with self.assertRaises(HTTPException) as exc:
                    require_admin_api_access(request=request, token=None, db=self.db)
                self.assertEqual(exc.exception.status_code, 401)

    def test_guest_collection_excludes_private_inventory_fields(self):
        self.db.add(Setting(key="pricing_provider", value="legacy"))
        card = Card(id="guest-card", name="Pikachu", lang="en", price_trend=5)
        self.db.add(card)
        self.db.add(CollectionItem(
            user_id=self.admin.id, card_id=card.id, quantity=2, purchase_price=777,
            condition="NM", variant="Normal", lang="en",
        ))
        self.db.commit()
        response = Response()
        result = get_guest_collection(response=response, db=self.db)
        self.assertEqual(result["total_cards"], 2)
        self.assertEqual(result["total_value"], 10)
        self.assertEqual(result["items"][0]["card"]["name"], "Pikachu")
        self.assertNotIn("purchase_price", result["items"][0])
        self.assertNotIn("user_id", result["items"][0])
        self.assertNotIn("custom_owner_id", result["items"][0]["card"])
        self.assertEqual(response.headers["Cache-Control"], "no-store")

    def test_interface_language_is_always_english(self):
        from api.settings import _coerce_setting_value, _get_user_settings
        self.db.add(UserSetting(user_id=self.admin.id, key="language", value="de"))
        self.db.commit()
        self.assertEqual(_coerce_setting_value("language", "fr"), "en")
        self.assertEqual(_get_user_settings(self.db, self.admin.id)["language"], "en")

    def test_catalogue_defaults_to_english_and_supported_source_languages_can_be_saved(self):
        from api.settings import get_settings, update_settings
        from services.card_visibility import get_configured_sync_languages
        self.assertEqual(get_configured_sync_languages(self.db), ["en"])
        self.assertEqual(get_settings(db=self.db, current_user=self.admin)["tcgdex_sync_languages"], "en")
        result = update_settings({"tcgdex_sync_languages": "en,ja,ko,zh-cn,zh-tw,id"}, db=self.db, current_user=self.admin)
        # TCG Collector sync supports Simplified Chinese, not Traditional Chinese.
        self.assertEqual(result["tcgdex_sync_languages"], "en,ja,ko,id,zh-cn")
        self.assertEqual(result["language"], "en")

    def test_download_and_display_languages_are_separate_global_admin_settings(self):
        from api.settings import get_settings, update_settings
        result = update_settings({'tcgdex_sync_languages': 'en,ja,zh-cn', 'card_display_languages': 'en,ja'}, db=self.db, current_user=self.admin)
        self.assertEqual(result['tcgdex_sync_languages'], 'en,ja,zh-cn')
        self.assertEqual(result['card_display_languages'], 'en,ja')
        result = update_settings({'card_display_languages': 'en,ja,zh-cn'}, db=self.db, current_user=self.admin)
        self.assertEqual(result['tcgdex_sync_languages'], 'en,ja,zh-cn')
        self.assertEqual(result['card_display_languages'], 'en,ja,zh-cn')
        with self.assertRaises(HTTPException):
            update_settings({'card_display_languages': ''}, db=self.db, current_user=self.admin)
        self.db.rollback()
        self.assertEqual(get_settings(db=self.db, current_user=self.admin)['card_display_languages'], 'en,ja,zh-cn')

    def test_fetch_log_admin_api_is_uncached_and_not_debug_mode_dependent(self):
        from api.settings import delete_fetch_log, download_fetch_log, get_fetch_log
        response = Response()
        record = {"id": "example", "status": 403, "url": "https://api.tcgdex.net/v2/en/cards/example"}
        with patch("api.settings.read_fetch_failures", return_value={"events": [record], "persistent": True}):
            result = get_fetch_log(response=response, limit=100, status=403, current_user=self.admin)
            download = download_fetch_log(current_user=self.admin)
        self.assertEqual(result["events"], [record])
        self.assertEqual(response.headers["Cache-Control"], "no-store")
        self.assertEqual(download.headers["Cache-Control"], "no-store")
        self.assertIn(b'"status": 403', download.body)
        with patch("api.settings.clear_fetch_failures") as clear:
            self.assertEqual(delete_fetch_log(current_user=self.admin), {"deleted": True})
            clear.assert_called_once()

    def test_card_fetch_reports_upstream_403_with_diagnostic_id(self):
        import httpx
        from api.cards import get_card
        request = httpx.Request("GET", "https://api.tcgdex.net/v2/en/cards/blocked")
        upstream = httpx.Response(403, request=request)
        error = httpx.HTTPStatusError("Forbidden", request=request, response=upstream)
        with patch("api.cards.pokemon_api.get_card", side_effect=error), patch("api.cards.record_fetch_failure", return_value="diagnostic-403"), patch("api.cards.get_configured_sync_languages", return_value=["en"]):
            with self.assertRaises(HTTPException) as exc:
                get_card("blocked_en", lang="en", db=self.db, current_user=self.admin)
        self.assertEqual(exc.exception.status_code, 502)
        self.assertEqual(exc.exception.detail["upstream_status"], 403)
        self.assertEqual(exc.exception.detail["diagnostic_id"], "diagnostic-403")

    def test_recovery_commands_can_derive_the_internal_database_url(self):
        from pathlib import Path
        from sqlalchemy.engine import make_url
        path = Path("data/db/recovery.sqlite3").resolve()
        with patch.dict(os.environ, {"DATABASE_PATH": str(path)}):
            parsed = make_url(default_database_url())
        self.assertEqual(parsed.get_backend_name(), "sqlite")
        self.assertEqual(parsed.database, path.as_posix())

    def test_cannot_deactivate_only_active_admin(self):
        with self.assertRaises(HTTPException) as exc:
            update_user(
                self.admin.id,
                UpdateUserRequest(is_active=False),
                current_user=self.admin,
                db=self.db,
            )

        self.assertEqual(exc.exception.status_code, 400)
        self.assertEqual(exc.exception.detail, "At least one active admin account is required")
        self.db.refresh(self.admin)
        self.assertTrue(self.admin.is_active)

    def test_cannot_demote_only_active_admin(self):
        with self.assertRaises(HTTPException) as exc:
            update_user(
                self.admin.id,
                UpdateUserRequest(role="trainer"),
                current_user=self.admin,
                db=self.db,
            )

        self.assertEqual(exc.exception.status_code, 400)
        self.db.refresh(self.admin)
        self.assertEqual(self.admin.role, "admin")

    def test_can_deactivate_admin_when_another_active_admin_remains(self):
        second_admin = User(username="misty", hashed_password="x", role="admin", is_active=True)
        self.db.add(second_admin)
        self.db.commit()
        self.db.refresh(second_admin)

        result = update_user(
            second_admin.id,
            UpdateUserRequest(is_active=False),
            current_user=self.admin,
            db=self.db,
        )

        self.assertFalse(result["is_active"])
        self.db.refresh(second_admin)
        self.assertFalse(second_admin.is_active)
        self.db.refresh(self.admin)
        self.assertTrue(self.admin.is_active)

    def test_can_demote_admin_when_another_active_admin_remains(self):
        second_admin = User(username="misty", hashed_password="x", role="admin", is_active=True)
        self.db.add(second_admin)
        self.db.commit()
        self.db.refresh(second_admin)

        result = update_user(
            second_admin.id,
            UpdateUserRequest(role="trainer"),
            current_user=self.admin,
            db=self.db,
        )

        self.assertEqual(result["role"], "trainer")
        self.db.refresh(second_admin)
        self.assertEqual(second_admin.role, "trainer")
        self.db.refresh(self.admin)
        self.assertEqual(self.admin.role, "admin")
        self.assertTrue(self.admin.is_active)

    def test_can_update_only_active_admin_without_removing_admin_access(self):
        result = update_user(
            self.admin.id,
            UpdateUserRequest(username="owner"),
            current_user=self.admin,
            db=self.db,
        )

        self.assertEqual(result["username"], "owner")
        self.db.refresh(self.admin)
        self.assertEqual(self.admin.username, "owner")
        self.assertEqual(self.admin.role, "admin")
        self.assertTrue(self.admin.is_active)

    def test_public_profile_url_tracks_self_service_trainer_name_change(self):
        self.admin.username = "Owner"
        self.admin.public_handle = "owner"
        self.admin.is_profile_public = True
        self.db.commit()

        result = change_username({"username": "Owner Name"}, current_user=self.admin, db=self.db)

        self.assertEqual(result["username"], "Owner Name")
        self.db.refresh(self.admin)
        self.assertEqual(self.admin.public_handle, "owner-name")

    def test_admin_user_edit_keeps_public_profile_url_in_sync(self):
        trainer = User(
            username="Misty",
            hashed_password="x",
            role="trainer",
            is_active=True,
            public_handle="misty",
            is_profile_public=True,
        )
        self.db.add(trainer)
        self.db.commit()

        update_user(
            trainer.id,
            UpdateUserRequest(username="Misty Waterflower"),
            current_user=self.admin,
            db=self.db,
        )

        self.db.refresh(trainer)
        self.assertEqual(trainer.public_handle, "misty-waterflower")

    def test_invalid_public_trainer_name_change_is_rejected(self):
        self.admin.username = "Owner"
        self.admin.public_handle = "owner"
        self.admin.is_profile_public = True
        self.db.commit()

        with self.assertRaises(HTTPException) as exc:
            change_username({"username": "🔥🔥"}, current_user=self.admin, db=self.db)

        self.assertEqual(exc.exception.status_code, 422)
        self.db.refresh(self.admin)
        self.assertEqual(self.admin.username, "Owner")
        self.assertEqual(self.admin.public_handle, "owner")

    def test_delete_user_removes_trade_history_and_owned_manual_cards(self):
        trainer = User(username="brock", hashed_password="x", role="trainer", is_active=True)
        self.db.add(trainer)
        self.db.commit()
        self.db.refresh(trainer)
        card = Card(
            id="custom-brock-card",
            name="Brock's card",
            is_custom=True,
            custom_owner_id=trainer.id,
            lang="en",
        )
        trade = Trade(
            user_id=trainer.id,
            partner_name="Misty",
            trade_date=datetime.date(2026, 8, 10),
        )
        self.db.add_all([card, trade])
        self.db.flush()
        card_id = card.id
        self.db.add(TradeItem(
            trade_id=trade.id,
            user_id=trainer.id,
            direction="incoming",
            card_id=card.id,
            quantity=1,
            value_per_card=5,
            value_total=5,
            card_name=card.name,
        ))
        self.db.commit()

        with patch("services.scan_trace.revoke_user_traces"):
            result = delete_user(trainer.id, current_user=self.admin, db=self.db)

        self.assertEqual(result, {"message": "User deleted"})
        self.assertIsNone(self.db.query(User).filter(User.id == trainer.id).first())
        self.assertEqual(self.db.query(Trade).filter(Trade.user_id == trainer.id).count(), 0)
        self.assertEqual(self.db.query(TradeItem).filter(TradeItem.user_id == trainer.id).count(), 0)
        self.assertIsNone(self.db.query(Card).filter(Card.id == card_id).first())


@unittest.skipUnless(API_TEST_DEPS_AVAILABLE, "Backend dependencies are not installed in this lightweight test environment")
class BootstrapAdminTests(unittest.TestCase):
    def setUp(self):
        engine = create_engine("sqlite:///:memory:")
        Base.metadata.create_all(engine)
        self.db = sessionmaker(bind=engine)()

    def tearDown(self):
        self.db.close()

    def test_existing_extra_accounts_are_disabled_without_deleting_data(self):
        admin = User(username="admin", hashed_password="x", role="admin", is_active=True)
        trainer = User(username="trainer", hashed_password="x", role="trainer", is_active=True)
        second_admin = User(username="second", hashed_password="x", role="admin", is_active=True)
        self.db.add_all([admin, trainer, second_admin])
        self.db.commit()
        bootstrap_admin(self.db)
        self.db.expire_all()
        self.assertEqual(self.db.query(User).count(), 3)
        self.assertEqual(self.db.query(User).filter(User.is_active == True).one().id, admin.id)

    def test_legacy_admin_username_is_recovered_without_creating_a_second_account(self):
        legacy = User(username="admin", hashed_password="x", role="trainer", is_active=True)
        self.db.add(legacy)
        self.db.commit()
        with patch.dict(os.environ, {"ADMIN_USERNAME": "admin", "ADMIN_PASSWORD": "new-test-password", "ADMIN_BOOTSTRAP_LOG": "false"}):
            bootstrap_admin(self.db)
        self.db.refresh(legacy)
        self.assertEqual(self.db.query(User).count(), 1)
        self.assertEqual(legacy.role, "admin")
        token = create_access_token({"sub": str(legacy.id), "role": "trainer"})
        with self.assertRaises(HTTPException):
            get_current_user(token=token, db=self.db)

    def test_first_start_imports_the_gemini_environment_key_once(self):
        env = {
            "ADMIN_USERNAME": "admin",
            "ADMIN_PASSWORD": "test-password",
            "ADMIN_BOOTSTRAP_LOG": "false",
            "GEMINI_API_KEY": "  first-start-key  ",
        }
        with patch.dict(os.environ, env):
            bootstrap_admin(self.db)
            bootstrap_admin(self.db)

        admin = self.db.query(User).filter(User.role == "admin").one()
        settings = self.db.query(UserSetting).filter(
            UserSetting.user_id == admin.id,
            UserSetting.key == "gemini_api_key",
        ).all()
        self.assertEqual(len(settings), 1)
        self.assertEqual(settings[0].value, "first-start-key")


if __name__ == "__main__":
    unittest.main()
