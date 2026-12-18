"""Administrator-controlled scanner switch, stored without a schema change."""

from fastapi import HTTPException

from models import Setting

KEY = "scanner_enabled"
PUBLIC_KEY = "public_scanner_enabled"


def scanner_engine(db):
    row = db.get(Setting, 'scanner_engine')
    return 'image_hash' if getattr(row, 'value', None) == 'image_hash' else 'ai'


def is_enabled(db):
    row = db.get(Setting, KEY)
    return row is not None and row.value == "true"


def is_public_enabled(db) -> bool:
    """Public guest scanner uses local Image Hash only (enabled by default unless disabled by admin)."""
    row = db.get(Setting, PUBLIC_KEY)
    if row is None:
        return True
    return str(row.value).strip().lower() in {"true", "1", "yes", "on"}


def require_enabled(db):
    if not is_enabled(db):
        raise HTTPException(403, "The scanner is disabled. Choose a scanner in Settings → Scanner.")


def require_public_enabled(db):
    if not is_public_enabled(db):
        raise HTTPException(403, "The public card scanner is currently disabled by the administrator.")
