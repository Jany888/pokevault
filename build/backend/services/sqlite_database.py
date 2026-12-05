import datetime
import os
import sqlite3
import tempfile
from contextlib import closing
from pathlib import Path

from sqlalchemy import create_engine, event, inspect
from sqlalchemy.engine import make_url
from sqlalchemy.orm import Session
from sqlalchemy.pool import NullPool
from services.storage_permissions import ensure_directory

SCHEMA_VERSION = 1
BUSY_TIMEOUT_SECONDS = 30


def create_sqlite_engine(database_url):
    url = make_url(database_url)
    if url.get_backend_name() != "sqlite":
        raise RuntimeError("This application uses SQLite. Set DATABASE_PATH or a sqlite DATABASE_URL. Existing PostgreSQL data is not converted or removed.")
    if url.database and url.database != ":memory:":
        ensure_directory(Path(url.database).resolve().parent)
    engine = create_engine(url, connect_args={"check_same_thread": False, "timeout": BUSY_TIMEOUT_SECONDS}, pool_pre_ping=True, hide_parameters=True)

    @event.listens_for(engine, "connect")
    def configure_connection(connection, connection_record):
        cursor = connection.cursor()
        try:
            cursor.execute("PRAGMA foreign_keys=ON")
            cursor.execute(f"PRAGMA busy_timeout={BUSY_TIMEOUT_SECONDS * 1000}")
            cursor.execute("PRAGMA journal_mode=WAL")
            cursor.execute("PRAGMA synchronous=NORMAL")
        finally:
            cursor.close()

    return engine


@event.listens_for(Session, "do_orm_execute")
def serialize_locked_reads(execute_state):
    if not execute_state.is_select or getattr(execute_state.statement, "_for_update_arg", None) is None:
        return
    connection = execute_state.session.connection()
    if connection.dialect.name == "sqlite" and not connection.connection.driver_connection.in_transaction:
        connection.exec_driver_sql("BEGIN IMMEDIATE")


def validate_schema(connection, metadata):
    version = connection.exec_driver_sql("PRAGMA user_version").scalar_one()
    if version != SCHEMA_VERSION:
        raise RuntimeError(f"Unsupported SQLite schema version {version}; expected {SCHEMA_VERSION}. No automatic migrations are performed. The database has not been reset.")
    inspector = inspect(connection)
    tables = set(inspector.get_table_names())
    missing = []
    for table in metadata.tables.values():
        if table.name not in tables:
            missing.append(table.name)
            continue
        columns = {column["name"] for column in inspector.get_columns(table.name)}
        missing.extend(f"{table.name}.{column.name}" for column in table.columns if column.name not in columns)
    if missing:
        raise RuntimeError(f"Incompatible SQLite schema; missing tables or columns: {', '.join(missing)}. No automatic migrations are performed.")


def initialize_schema(engine, metadata):
    with engine.begin() as connection:
        connection.exec_driver_sql("BEGIN IMMEDIATE")
        if not inspect(connection).get_table_names():
            metadata.create_all(connection)
            connection.exec_driver_sql(f"PRAGMA user_version={SCHEMA_VERSION}")
        validate_schema(connection, metadata)
        from services.sqlite_performance import ensure_indexes
        ensure_indexes(connection, metadata)


def create_snapshot(engine, destination):
    destination = Path(destination)
    ensure_directory(destination.parent)
    descriptor, temporary_name = tempfile.mkstemp(prefix=".snapshot-", suffix=".sqlite3", dir=destination.parent)
    os.close(descriptor)
    temporary = Path(temporary_name)
    try:
        with closing(engine.raw_connection()) as source, closing(sqlite3.connect(temporary)) as target:
            source.driver_connection.backup(target)
        os.chmod(temporary, 0o600)
        os.replace(temporary, destination)
    finally:
        temporary.unlink(missing_ok=True)
    return destination


def validate_snapshot(path, metadata):
    # Uploads/snapshots are closed, standalone files. Immutable read-only mode
    # prevents SQLite from creating WAL/SHM files beside a validated backup.
    uri = Path(path).resolve().as_uri() + "?mode=ro&immutable=1"
    snapshot_engine = create_engine("sqlite://", creator=lambda: sqlite3.connect(uri, uri=True), poolclass=NullPool)
    try:
        with snapshot_engine.connect() as connection:
            if connection.exec_driver_sql("PRAGMA integrity_check").fetchall() != [("ok",)]:
                raise ValueError("SQLite backup failed its integrity check")
            if connection.exec_driver_sql("PRAGMA foreign_key_check").first() is not None:
                raise ValueError("SQLite backup contains broken foreign-key references")
            validate_schema(connection, metadata)
    finally:
        snapshot_engine.dispose()


def pending_restore_path(engine):
    if not engine.url.database or engine.url.database == ":memory:":
        raise ValueError("Restore requires a file-backed SQLite database")
    return Path(engine.url.database).resolve().with_suffix(".pending-restore.sqlite3")


def stage_restore(engine, source_path, metadata):
    validate_snapshot(source_path, metadata)
    destination = pending_restore_path(engine)
    descriptor, temporary_name = tempfile.mkstemp(prefix=".restore-", suffix=".sqlite3", dir=destination.parent)
    os.close(descriptor)
    temporary = Path(temporary_name)
    uri = Path(source_path).resolve().as_uri() + "?mode=ro&immutable=1"
    try:
        with closing(sqlite3.connect(uri, uri=True)) as source, closing(sqlite3.connect(temporary)) as target:
            source.backup(target)
        os.chmod(temporary, 0o600)
        os.replace(temporary, destination)
    finally:
        temporary.unlink(missing_ok=True)
    return destination


def apply_pending_restore(engine, metadata, backup_directory):
    pending = pending_restore_path(engine)
    if not pending.exists():
        return False
    validate_snapshot(pending, metadata)
    database_path = Path(engine.url.database)
    if database_path.exists() and database_path.stat().st_size:
        timestamp = datetime.datetime.now(datetime.timezone.utc).strftime("%Y%m%d_%H%M%S_%f")
        create_snapshot(engine, Path(backup_directory) / f"pre_restore_{timestamp}.sqlite3")
    uri = pending.as_uri() + "?mode=ro&immutable=1"
    with closing(sqlite3.connect(uri, uri=True)) as source, closing(engine.raw_connection()) as target:
        source.backup(target.driver_connection)
    with engine.connect() as connection:
        validate_schema(connection, metadata)
    pending.unlink()
    return True
