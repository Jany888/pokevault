"""Additive catalogue indexes; no table, identifier, or data changes."""

import logging
from sqlalchemy.schema import CreateIndex

logger = logging.getLogger(__name__)

INDEX_NAMES = frozenset({
    "ix_sets_source_language", "ix_cards_language_set",
    "ix_cards_language_source", "ix_cards_english_counterpart",
})


def missing_indexes(connection, metadata):
    existing = {row[0] for row in connection.exec_driver_sql("SELECT name FROM sqlite_master WHERE type='index'")}
    return sorted((index for table in metadata.tables.values() for index in table.indexes
                   if index.name in INDEX_NAMES and index.name not in existing), key=lambda index: index.name)


def ensure_indexes(connection, metadata):
    missing = missing_indexes(connection, metadata)
    for index in missing:
        connection.execute(CreateIndex(index, if_not_exists=True))
    if missing:
        # Bound ANALYZE work on older SQLite versions too.
        connection.exec_driver_sql("PRAGMA analysis_limit=1000")
        connection.exec_driver_sql("PRAGMA optimize=0x10002")
        logger.info('Added SQLite catalogue performance indexes: %s', ', '.join(index.name for index in missing))
    return [index.name for index in missing]
