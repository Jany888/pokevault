#!/usr/bin/env python3
"""Export a sanitized, drop-in PokeVault catalogue SQLite archive for GitHub Releases.

Creates a brand-new SQLite database using PokeVault's canonical schema, copies
ONLY strictly allowlisted public catalogue tables (sets, official cards +
Pokédex mappings, official card variants, price history, catalogue image cache,
and optional FX metadata), strips every private/admin column, runs VACUUM,
verifies integrity + schema + zero-private-row invariants, and writes a gzipped
release asset (`pokevault-catalogue.db.gz`) plus `.sha256` checksum.

NEVER modifies the source database.
"""

from __future__ import annotations

import argparse
from contextlib import closing
import datetime as dt
import gzip
import hashlib
import json
from pathlib import Path
import shutil
import sqlite3
import sys
import tempfile

SCRIPT_DIR = Path(__file__).resolve().parent
BACKEND_DIR = SCRIPT_DIR.parent / "backend"
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from sqlalchemy import create_engine  # noqa: E402
from sqlalchemy.pool import NullPool  # noqa: E402

import models  # noqa: E402, F401 - register all SQLAlchemy tables on Base.metadata
from database import Base  # noqa: E402
from services.sqlite_database import SCHEMA_VERSION, initialize_schema, validate_snapshot  # noqa: E402

CATALOGUE_TABLES = frozenset({
    "sets",
    "cards",
    "card_variants",
    "price_history",
    "image_cache",
    "currency_rates",
    "currency_metadata",
})

ALLOWED_PUBLIC_SETTINGS_KEYS = frozenset({
    "tcgdex_sync_languages",
    "card_display_languages",
})

PRIVATE_CARD_NULL_COLUMNS = frozenset({
    "custom_owner_id",
    "custom_source_card_id",
    "custom_image_url",
})


def _sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _table_columns(conn: sqlite3.Connection, table_name: str) -> list[str]:
    return [row[1] for row in conn.execute(f'PRAGMA table_info("{table_name}")').fetchall()]


def _existing_tables(conn: sqlite3.Connection) -> set[str]:
    return {
        row[0]
        for row in conn.execute(
            "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'"
        ).fetchall()
    }


def _is_allowed_image_key(
    key: str,
    *,
    card_ids: set[str],
    set_ids: set[str],
    variant_keys: set[tuple[str, str]],
    card_hashes: set[str],
    include_corrected_art: bool,
) -> bool:
    if not key or not isinstance(key, str):
        return False
    parts = key.split(":")
    if len(parts) >= 3 and parts[0] == "card":
        return parts[1] in card_ids
    if len(parts) >= 3 and parts[0] == "set":
        return parts[1] in set_ids
    if len(parts) == 3 and parts[0] == "downloaded-variant-art":
        return (parts[1], parts[2]) in variant_keys
    if include_corrected_art and parts[0] == "uploaded-art" and len(parts) in {3, 4}:
        return parts[1] in card_hashes and (
            parts[-1] == "default" or (parts[1], parts[-1]) in variant_keys
        )
    return False


def _snapshot_source_readonly(source_path: Path, temp_copy: Path) -> None:
    """Take a consistent read-only SQLite snapshot so the source DB is never mutated."""
    uri = source_path.resolve().as_uri() + "?mode=ro"
    with closing(sqlite3.connect(uri, uri=True, timeout=30)) as src, closing(sqlite3.connect(temp_copy)) as dst:
        src.backup(dst)


def verify_release_sqlite(db_path: Path) -> dict:
    """Audit an exported SQLite release database for integrity, schema, and zero private rows."""
    validate_snapshot(db_path, Base.metadata)
    uri = db_path.resolve().as_uri() + "?mode=ro&immutable=1"
    with closing(sqlite3.connect(uri, uri=True)) as conn:
        if conn.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
            raise ValueError("Release database failed PRAGMA integrity_check")
        if conn.execute("PRAGMA foreign_key_check").fetchall():
            raise ValueError("Release database has foreign key violations")

        version = conn.execute("PRAGMA user_version").fetchone()[0]
        if version != SCHEMA_VERSION:
            raise ValueError(f"Expected PRAGMA user_version={SCHEMA_VERSION}, got {version}")

        tables = _existing_tables(conn)
        counts: dict[str, int] = {}
        non_empty_private: dict[str, int] = {}
        for table in sorted(tables):
            row_count = int(conn.execute(f'SELECT COUNT(*) FROM "{table}"').fetchone()[0])
            counts[table] = row_count
            if table in CATALOGUE_TABLES:
                continue
            if table == "settings":
                bad_keys = [
                    row[0]
                    for row in conn.execute("SELECT key FROM settings").fetchall()
                    if row[0] not in ALLOWED_PUBLIC_SETTINGS_KEYS
                ]
                if bad_keys:
                    raise ValueError(f"Forbidden settings keys found in release DB: {bad_keys}")
                continue
            if row_count > 0:
                non_empty_private[table] = row_count

        if non_empty_private:
            raise ValueError(f"Non-empty private tables found in release DB: {non_empty_private}")

        custom_cards = int(conn.execute("SELECT COUNT(*) FROM cards WHERE is_custom = 1").fetchone()[0])
        if custom_cards > 0:
            raise ValueError(f"Release DB contains {custom_cards} custom cards")

        leaked_card_cols = int(
            conn.execute(
                "SELECT COUNT(*) FROM cards WHERE custom_owner_id IS NOT NULL "
                "OR custom_source_card_id IS NOT NULL OR custom_image_url IS NOT NULL "
                "OR is_shared_template = 1"
            ).fetchone()[0]
        )
        if leaked_card_cols > 0:
            raise ValueError(f"Release DB has {leaked_card_cols} cards with private custom columns")

        custom_variants = int(
            conn.execute(
                "SELECT COUNT(*) FROM card_variants WHERE is_custom = 1 OR price_override IS NOT NULL"
            ).fetchone()[0]
        )
        if custom_variants > 0:
            raise ValueError(f"Release DB contains {custom_variants} custom or price-overridden variants")

        languages = sorted(
            {
                str(row[0]).strip().lower()
                for row in conn.execute("SELECT DISTINCT lang FROM sets WHERE lang IS NOT NULL AND lang != ''").fetchall()
            }
        )

    return {
        "schema_version": version,
        "languages": languages,
        "counts": {k: counts.get(k, 0) for k in sorted(CATALOGUE_TABLES)},
        "private_tables_verified_empty": len(tables - CATALOGUE_TABLES - {"settings"}),
    }


def export_release_database(
    source_db: Path,
    output_path: Path,
    *,
    gzip_output: bool = True,
    include_images: bool = True,
    include_corrected_art: bool = False,
    include_currencies: bool = True,
    card_images_dir: Path | None = None,
    write_checksum: bool = True,
    manifest_path: Path | None = None,
) -> dict:
    """Create a sanitized release SQLite archive from ``source_db`` and verify it."""
    source_db = Path(source_db).resolve()
    output_path = Path(output_path).resolve()
    if not source_db.exists() or not source_db.is_file():
        raise FileNotFoundError(f"Source SQLite database not found: {source_db}")

    output_path.parent.mkdir(parents=True, exist_ok=True)

    with tempfile.TemporaryDirectory(prefix="pokevault-release-db-") as tmp_dir_raw:
        tmp_dir = Path(tmp_dir_raw)
        source_snapshot = tmp_dir / "source-readonly.sqlite3"
        target_db = tmp_dir / "pokevault-catalogue.sqlite3"

        _snapshot_source_readonly(source_db, source_snapshot)

        # Initialize target DB with PokeVault's exact canonical schema + indexes.
        target_engine = create_engine(
            f"sqlite:///{target_db.as_posix()}",
            poolclass=NullPool,
            connect_args={"timeout": 30},
        )
        try:
            initialize_schema(target_engine, Base.metadata)
        finally:
            target_engine.dispose()

        with closing(sqlite3.connect(source_snapshot)) as src, closing(sqlite3.connect(target_db)) as dst:
            dst.execute("PRAGMA foreign_keys=OFF")
            dst.execute("PRAGMA journal_mode=DELETE")
            dst.execute("PRAGMA synchronous=OFF")

            src_tables = _existing_tables(src)

            def copy_rows(table_name: str, transform_row=None, where_sql: str = "") -> int:
                if table_name not in src_tables:
                    return 0
                dst_cols = _table_columns(dst, table_name)
                src_cols = set(_table_columns(src, table_name))
                shared_cols = [col for col in dst_cols if col in src_cols]
                if not shared_cols:
                    return 0
                col_list = ",".join(f'"{c}"' for c in shared_cols)
                placeholders = ",".join("?" for _ in shared_cols)
                insert_sql = f'INSERT INTO "{table_name}" ({col_list}) VALUES ({placeholders})'
                cursor = src.execute(f'SELECT {col_list} FROM "{table_name}" {where_sql}')
                written = 0
                while batch := cursor.fetchmany(500):
                    out_rows = []
                    for raw in batch:
                        row = dict(zip(shared_cols, raw))
                        if transform_row is not None:
                            row = transform_row(row)
                            if row is None:
                                continue
                        out_rows.append(tuple(row[col] for col in shared_cols))
                    if out_rows:
                        dst.executemany(insert_sql, out_rows)
                        written += len(out_rows)
                return written

            # 1. Official Sets
            set_ids: set[str] = set()
            languages_seen: set[str] = set()

            def _clean_set(row: dict) -> dict:
                set_ids.add(row["id"])
                if row.get("lang"):
                    languages_seen.add(str(row["lang"]).strip().lower())
                if "is_new" in row:
                    row["is_new"] = 0
                return row

            copy_rows("sets", transform_row=_clean_set)

            # 2. Official Cards (strictly non-custom; null all private custom fields)
            card_ids: set[str] = set()

            def _clean_card(row: dict) -> dict | None:
                if row.get("is_custom"):
                    return None
                row["is_custom"] = 0
                if "is_shared_template" in row:
                    row["is_shared_template"] = 0
                for col in PRIVATE_CARD_NULL_COLUMNS:
                    if col in row:
                        row[col] = None
                card_ids.add(row["id"])
                return row

            copy_rows("cards", transform_row=_clean_card, where_sql="WHERE COALESCE(is_custom, 0) = 0")
            card_hashes = {hashlib.sha256(cid.encode()).hexdigest() for cid in card_ids}

            # 3. Official Card Variants (strictly non-custom; null personal price overrides)
            variant_keys: set[tuple[str, str]] = set()

            def _clean_variant(row: dict) -> dict | None:
                if row.get("is_custom") or row.get("card_id") not in card_ids:
                    return None
                row["is_custom"] = 0
                if "price_override" in row:
                    row["price_override"] = None
                cid_hash = hashlib.sha256(str(row["card_id"]).encode()).hexdigest()
                if row.get("id") is not None:
                    variant_keys.add((cid_hash, str(row["id"])))
                return row

            copy_rows("card_variants", transform_row=_clean_variant, where_sql="WHERE COALESCE(is_custom, 0) = 0")

            # 4. Public Price History (only for kept official cards)
            copy_rows(
                "price_history",
                transform_row=lambda row: row if row.get("card_id") in card_ids else None,
            )

            # 5. Catalogue Image Cache (strictly allowlisted image keys)
            inserted_image_keys: set[str] = set()
            if include_images:
                def _clean_image(row: dict) -> dict | None:
                    key = row.get("image_key")
                    if not _is_allowed_image_key(
                        key,
                        card_ids=card_ids,
                        set_ids=set_ids,
                        variant_keys=variant_keys,
                        card_hashes=card_hashes,
                        include_corrected_art=include_corrected_art,
                    ):
                        return None
                    inserted_image_keys.add(key)
                    return row

                copy_rows("image_cache", transform_row=_clean_image)

                # Optionally ingest cached catalogue image files from disk cache directory
                if card_images_dir is not None:
                    disk_dir = Path(card_images_dir).resolve()
                    if disk_dir.exists() and disk_dir.is_dir():
                        from services.card_image_files import CardImageFileStore

                        store = CardImageFileStore(disk_dir)
                        for info in store.manifests():
                            key = info.get("key")
                            if key in inserted_image_keys:
                                continue
                            if not _is_allowed_image_key(
                                key,
                                card_ids=card_ids,
                                set_ids=set_ids,
                                variant_keys=variant_keys,
                                card_hashes=card_hashes,
                                include_corrected_art=include_corrected_art,
                            ):
                                continue
                            cached = store.read(key)
                            if cached is None:
                                continue
                            blob, content_type = cached
                            dst.execute(
                                'INSERT INTO "image_cache" (image_key, data, content_type, cached_at) VALUES (?, ?, ?, ?)',
                                (key, blob, content_type, info.get("updated_at")),
                            )
                            inserted_image_keys.add(key)

            # 6. Public currency metadata / rates (zero private info)
            if include_currencies:
                copy_rows("currency_rates")
                copy_rows("currency_metadata")

            # 7. Seed ONLY safe catalogue language settings (derived from exported sets)
            if languages_seen:
                lang_csv = ",".join(sorted(languages_seen))
                dst.execute(
                    'INSERT INTO "settings" (key, value) VALUES (?, ?)',
                    ("tcgdex_sync_languages", lang_csv),
                )
                dst.execute(
                    'INSERT INTO "settings" (key, value) VALUES (?, ?)',
                    ("card_display_languages", lang_csv),
                )

            dst.commit()
            dst.execute("PRAGMA foreign_keys=ON")
            dst.execute("VACUUM")
            dst.commit()

        # Run full integrity, schema, and privacy audit BEFORE publishing output file.
        audit = verify_release_sqlite(target_db)
        raw_bytes = target_db.stat().st_size
        raw_sha256 = _sha256_file(target_db)

        # Write final output atomically
        staged_output = output_path.with_name(output_path.name + ".tmp")
        try:
            if gzip_output:
                with target_db.open("rb") as src_f, gzip.open(staged_output, "wb", compresslevel=6) as gz_f:
                    shutil.copyfileobj(src_f, gz_f, length=1024 * 1024)
            else:
                shutil.copy2(target_db, staged_output)
            staged_output.replace(output_path)
        finally:
            staged_output.unlink(missing_ok=True)

        final_bytes = output_path.stat().st_size
        final_sha256 = _sha256_file(output_path)

        checksum_file = None
        if write_checksum:
            checksum_file = output_path.with_name(output_path.name + ".sha256")
            checksum_file.write_text(f"{final_sha256}  {output_path.name}\n", encoding="utf-8")

        report = {
            "created_at": dt.datetime.now(dt.timezone.utc).isoformat(),
            "output_file": output_path.name,
            "gzip": gzip_output,
            "raw_bytes": raw_bytes,
            "raw_sha256": raw_sha256,
            "output_bytes": final_bytes,
            "output_sha256": final_sha256,
            "checksum_file": checksum_file.name if checksum_file else None,
            "include_images": include_images,
            "include_corrected_art": include_corrected_art,
            **audit,
        }
        if manifest_path is not None:
            manifest_out = Path(manifest_path).resolve()
            manifest_out.parent.mkdir(parents=True, exist_ok=True)
            manifest_out.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")

        return report


def verify_archive(archive_path: Path) -> dict:
    """Verify an existing `.db.gz` or `.sqlite3` release archive."""
    archive_path = Path(archive_path).resolve()
    if not archive_path.exists():
        raise FileNotFoundError(f"Release archive not found: {archive_path}")
    if archive_path.suffix == ".gz":
        with tempfile.TemporaryDirectory(prefix="pokevault-verify-db-") as tmp_dir:
            extracted = Path(tmp_dir) / "extracted.sqlite3"
            with gzip.open(archive_path, "rb") as gz_f, extracted.open("wb") as out_f:
                shutil.copyfileobj(gz_f, out_f, length=1024 * 1024)
            audit = verify_release_sqlite(extracted)
            return {
                "archive_file": archive_path.name,
                "archive_bytes": archive_path.stat().st_size,
                "archive_sha256": _sha256_file(archive_path),
                "extracted_bytes": extracted.stat().st_size,
                **audit,
            }
    audit = verify_release_sqlite(archive_path)
    return {
        "archive_file": archive_path.name,
        "archive_bytes": archive_path.stat().st_size,
        "archive_sha256": _sha256_file(archive_path),
        **audit,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Build or verify a sanitized, privacy-safe PokeVault catalogue SQLite release archive.",
    )
    parser.add_argument(
        "--input",
        "-i",
        type=Path,
        help="Path to the source PokeVault SQLite database (opened read-only).",
    )
    parser.add_argument(
        "--output",
        "-o",
        type=Path,
        default=Path("pokevault-catalogue.db.gz"),
        help="Destination path for the sanitized release archive (default: pokevault-catalogue.db.gz).",
    )
    parser.add_argument(
        "--no-gzip",
        action="store_true",
        help="Write an uncompressed SQLite database instead of .gz.",
    )
    parser.add_argument(
        "--no-images",
        action="store_true",
        help="Exclude image_cache rows from the release database.",
    )
    parser.add_argument(
        "--include-corrected-art",
        action="store_true",
        help="Also include admin-uploaded official variant artwork corrections (uploaded-art:*).",
    )
    parser.add_argument(
        "--card-images-dir",
        type=Path,
        default=None,
        help="Optional path to a card-images/ disk cache folder to embed allowlisted catalogue images.",
    )
    parser.add_argument(
        "--skip-currencies",
        action="store_true",
        help="Exclude currency_rates and currency_metadata tables.",
    )
    parser.add_argument(
        "--no-checksum",
        action="store_true",
        help="Skip writing the companion .sha256 file.",
    )
    parser.add_argument(
        "--manifest",
        type=Path,
        default=None,
        help="Optional path to write a JSON summary manifest for release notes.",
    )
    parser.add_argument(
        "--verify-only",
        type=Path,
        default=None,
        help="Verify an existing .db.gz or .sqlite3 release archive without exporting.",
    )

    args = parser.parse_args(argv)
    if args.verify_only is not None:
        report = verify_archive(args.verify_only)
        print(json.dumps(report, indent=2))
        return 0

    if args.input is None:
        parser.error("--input <source.sqlite3> is required unless --verify-only is used.")

    report = export_release_database(
        args.input,
        args.output,
        gzip_output=not args.no_gzip,
        include_images=not args.no_images,
        include_corrected_art=args.include_corrected_art,
        include_currencies=not args.skip_currencies,
        card_images_dir=args.card_images_dir,
        write_checksum=not args.no_checksum,
        manifest_path=args.manifest,
    )
    print(json.dumps(report, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
