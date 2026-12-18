# Database safety and schema evolution

The current deployment is SQLite through SQLAlchemy; see
[database.py](../../build/backend/database.py),
[sqlite_database.py](../../build/backend/services/sqlite_database.py), and
[database_path.py](../../build/backend/services/database_path.py).
The current engine rejects non-SQLite URLs; older PostgreSQL helpers are not a
supported migration command for this deployment.

## Never commit runtime storage

Do not commit [db/](../../db/), [data/](../../data/), [backups/](../../backups/), database
files, dumps, locks, auth keys, uploads or SQLite WAL/SHM/journal sidecars.
Ignoring them does not remove existing index entries. List concrete candidates
and obtain approval before `git rm --cached`; never delete files to fix tracking.
Do not read, print, or copy live credentials into prompts, tests, or examples.

## Schema changes belong in source-controlled migrations

- Use reviewed migration code/SQL and tests, not committed database snapshots.
- No initialized Alembic/migrations directory was found, despite Alembic being a
  dependency. Do not invent or run `alembic upgrade head` as if it were configured.
- Existing SQLite initialization (`SCHEMA_VERSION = 3`) creates a fresh schema,
  performs explicit transactional migrations (v1 → v2 adding `shops` and
  `shop_offers` tables/indexes; v2 → v3 adding `shops.is_favorite DEFAULT 0`),
  and validates the resulting schema without modifying or resetting existing
  tables. Legacy PostgreSQL migration helpers also exist in `database.py`; do
  not run them against live storage.
- If a feature needs schema evolution, propose and implement an explicit,
  versioned migration workflow with tests on disposable databases. Document
  compatibility, backup/restore and rollback before any authorized application.
- Preserve existing data; do not reset volumes or silently initialize a new empty
  DB when an existing schema is incompatible.

## Paths and tests

Compose mounts `DB_FOLDER` into `/app/db`. Local backend defaults are under
`build/backend/data/db/`; override with a separate disposable path during tests.
The filename resolver can reopen an existing legacy `pokecollector.sqlite3`
instead of creating `pokevault.sqlite3`. Never rename/copy a live SQLite file
or remove its sidecars/locks to force a repair.

Use temporary test databases as described in [testing.md](testing.md). Bundled
catalogue JSON under [static/](../../build/backend/static/) and the three explicitly
allowlisted legacy JSON fixtures under [backend/data/](../../build/backend/data/)
are source assets, not permission to commit runtime storage there.
