"""Administrator-controlled scanner switch, stored without a schema change."""

from fastapi import HTTPException

from models import Setting

KEY = "scanner_enabled"


def scanner_engine(db):
    row = db.get(Setting, 'scanner_engine')
    return 'image_hash' if getattr(row, 'value', None) == 'image_hash' else 'ai'


def is_enabled(db):
    row = db.get(Setting, KEY)
    return row is not None and row.value == "true"


def require_enabled(db):
    if not is_enabled(db):
        raise HTTPException(403, "The scanner is disabled. Choose a scanner in Settings → Scanner.")
