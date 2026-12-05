"""Use PokeVault paths for new installs while reopening existing databases."""

from pathlib import Path

from sqlalchemy.engine import make_url


def existing_database_url(database_url):
    """Resolve the old filename only when the requested PokeVault DB is absent.

    Reusing the original file keeps WAL, pending restores, uploads, passwords,
    and queue state together. Do not rename or copy a live SQLite database.
    Explicit custom filenames and existing PokeVault databases take precedence.
    """
    url = make_url(database_url)
    if url.get_backend_name() != 'sqlite' or not url.database or url.database == ':memory:':
        return database_url
    target = Path(url.database)
    if target.name != 'pokevault.sqlite3' or target.exists():
        return database_url
    legacy = target.with_name('pokecollector.sqlite3')
    if legacy.is_file() or legacy.with_suffix('.pending-restore.sqlite3').is_file():
        return url.set(database=legacy.as_posix()).render_as_string(hide_password=False)
    return database_url
