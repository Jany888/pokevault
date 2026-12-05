import fcntl
import hashlib
import hmac
import logging
import os
import secrets
import tempfile
from datetime import datetime, timedelta

import bcrypt
from jose import JWTError, jwt
from sqlalchemy.orm import Session
from sqlalchemy import text

from models import User, UserSetting
from services.storage_permissions import ensure_directory

logger = logging.getLogger(__name__)


def _default_secret_file() -> str:
    return os.getenv(
        "JWT_SECRET_FILE",
        os.path.join(os.getenv("DATA_DIR", "/app/data"), "auth", "jwt_secret.key"),
    )


def resolve_jwt_secret() -> str:
    """Resolve the JWT signing key.

    An explicitly configured JWT_SECRET_KEY wins. It is rejected when blank, because
    docker-compose passes it through as `${JWT_SECRET_KEY:-}` (present but empty) and
    `os.getenv(key, fallback)` only uses the fallback when the variable is *absent*, not
    when it is empty. That made the effective HMAC key the empty string on stock Compose
    installs, so anyone could forge a valid admin token. When no key is configured, a
    strong one is generated and persisted to a file so it survives restarts; if the file
    cannot be written, an ephemeral key is used (unforgeable, but sessions reset on
    restart) rather than falling back to a predictable value.
    """
    configured = os.getenv("JWT_SECRET_KEY")
    if configured and configured.strip():
        return configured

    if configured is not None and not configured.strip():
        logger.warning(
            "JWT_SECRET_KEY is set but empty; ignoring it. Set a non-empty value, or "
            "leave it unset to use a generated, persisted key."
        )

    secret_file = _default_secret_file()
    secret_dir = os.path.dirname(secret_file) or "."
    tmp_path = None
    try:
        ensure_directory(secret_dir)

        # Multiple workers can start at the same time. Serialize the read/create path so
        # every worker uses the same key instead of racing through a shared fixed temp file.
        lock_path = f"{secret_file}.lock"
        lock_fd = os.open(lock_path, os.O_RDWR | os.O_CREAT, 0o600)
        try:
            fcntl.flock(lock_fd, fcntl.LOCK_EX)

            if os.path.exists(secret_file):
                with open(secret_file, "r", encoding="utf-8") as fh:
                    existing = fh.read().strip()
                if existing:
                    return existing

            new_secret = secrets.token_urlsafe(48)
            tmp_fd, tmp_path = tempfile.mkstemp(prefix=".jwt_secret.", dir=secret_dir)
            try:
                os.fchmod(tmp_fd, 0o600)
                with os.fdopen(tmp_fd, "w", encoding="utf-8") as fh:
                    tmp_fd = None
                    fh.write(new_secret)
                    fh.flush()
                    os.fsync(fh.fileno())
                os.replace(tmp_path, secret_file)
                tmp_path = None
            finally:
                if tmp_fd is not None:
                    os.close(tmp_fd)
                if tmp_path is not None:
                    try:
                        os.unlink(tmp_path)
                    except FileNotFoundError:
                        pass

            logger.info("Generated and persisted a JWT signing key at %s", secret_file)
            return new_secret
        finally:
            os.close(lock_fd)
    except OSError as exc:
        logger.warning(
            "Could not persist a JWT signing key (%s); using an ephemeral one. Set "
            "JWT_SECRET_KEY to a fixed value so sessions survive restarts.",
            exc,
        )
        return secrets.token_urlsafe(48)


SECRET_KEY = resolve_jwt_secret()
ALGORITHM = "HS256"
ACCESS_TOKEN_EXPIRE_MINUTES = 60 * 24 * 7  # 7 days


def secret_fingerprint(namespace: str, material: str) -> str:
    """Create a stable, non-reversible identifier using the resolved server secret."""
    scoped = f"{namespace}\0{material}".encode()
    return hmac.new(SECRET_KEY.encode(), scoped, hashlib.sha256).hexdigest()


def hash_password(password: str) -> str:
    return bcrypt.hashpw(password.encode("utf-8"), bcrypt.gensalt()).decode("utf-8")


def verify_password(plain_password: str, hashed_password: str) -> bool:
    try:
        return bcrypt.checkpw(plain_password.encode("utf-8"), hashed_password.encode("utf-8"))
    except (ValueError, TypeError, UnicodeError):
        return False


def create_access_token(data: dict, expires_delta: timedelta = None) -> str:
    to_encode = data.copy()
    expire = datetime.utcnow() + (expires_delta or timedelta(minutes=ACCESS_TOKEN_EXPIRE_MINUTES))
    to_encode.update({"exp": expire})
    return jwt.encode(to_encode, SECRET_KEY, algorithm=ALGORITHM)


def decode_token(token: str) -> dict:
    return jwt.decode(token, SECRET_KEY, algorithms=[ALGORITHM])


def admin_setup_required(db: Session) -> bool:
    # Disabled administrators also close public setup. It is never a reset route.
    return db.query(User.id).filter(User.role == "admin").first() is None


def _lock_admin_creation(db: Session):
    # Serialize the absence check and insert across threads/processes. SQLite
    # cannot lock a missing row with SELECT FOR UPDATE.
    connection = db.connection()
    if connection.dialect.name == "sqlite" and not connection.connection.driver_connection.in_transaction:
        connection.exec_driver_sql("BEGIN IMMEDIATE")


def _seed_admin_data(db: Session, admin: User):
    gemini_api_key = (os.getenv("GEMINI_API_KEY") or "").strip()
    if gemini_api_key and not db.query(UserSetting).filter_by(user_id=admin.id, key="gemini_api_key").first():
        db.add(UserSetting(user_id=admin.id, key="gemini_api_key", value=gemini_api_key))
    for table in ["collection", "wishlist", "binders", "product_purchases", "portfolio_snapshots"]:
        db.execute(text(f"UPDATE {table} SET user_id = :uid WHERE user_id IS NULL"), {"uid": admin.id})


class AdminSetupClosed(ValueError):
    pass


class AdminUsernameTaken(ValueError):
    pass


def create_initial_admin(db: Session, username: str, password: str) -> User:
    """Create the first administrator atomically; persist only the salted hash."""
    try:
        _lock_admin_creation(db)
        if not admin_setup_required(db):
            raise AdminSetupClosed("Administrator setup is already complete. Sign in.")
        if db.query(User.id).filter(User.username == username).first():
            raise AdminUsernameTaken("This username is already taken. Choose another username.")
        admin = User(username=username, hashed_password=hash_password(password), role="admin", is_active=True, must_change_password=False)
        db.add(admin)
        db.flush()
        db.query(User).filter(User.id != admin.id).update({User.is_active: False}, synchronize_session=False)
        _seed_admin_data(db, admin)
        db.commit()
        db.refresh(admin)
        logger.info("Initial administrator setup completed")
        return admin
    except Exception:
        db.rollback()
        raise


def bootstrap_admin(db: Session):
    """Preserve credentials; a fresh install without an env password uses web setup."""
    _lock_admin_creation(db)
    admin = db.query(User).filter(User.role == "admin").order_by(User.is_active.desc(), User.id).first()
    if admin:
        db.query(User).filter(User.id != admin.id).update({User.is_active: False}, synchronize_session=False)
        admin.is_active = True
        db.commit()
        return

    username = os.getenv("ADMIN_USERNAME") or "admin"
    password = os.getenv("ADMIN_PASSWORD")
    if not password or not password.strip():
        db.rollback()
        logger.info("Administrator setup required: open the app to choose your password")
        return

    admin = db.query(User).filter(User.username == username).first()
    if admin is None:
        admin = User(username=username)
    admin.hashed_password = hash_password(password)
    admin.role = "admin"
    admin.is_active = True
    db.add(admin)
    db.flush()
    db.query(User).filter(User.id != admin.id).update({User.is_active: False}, synchronize_session=False)
    _seed_admin_data(db, admin)
    db.commit()
    logger.info("Initial administrator created from environment configuration")
