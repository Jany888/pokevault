import datetime
import logging
import os
import sqlite3
import tempfile
from pathlib import Path

from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile, Response
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse
from sqlalchemy.exc import SQLAlchemyError

from api.auth import get_current_user
from database import engine
from database import get_db
from models import Base, User, ImageCache, Setting
from services.sqlite_database import create_snapshot, stage_restore
from services.storage_permissions import ensure_directory

router = APIRouter()
logger = logging.getLogger(__name__)

BACKUP_DIR = os.getenv("BACKUP_DIR", "/app/backups")
RESTORE_CHUNK_SIZE = 1024 * 1024
MAX_RESTORE_BYTES = 2 * 1024 * 1024 * 1024


@router.get("/download")
def download_backup(
    include: str = Query(
        default="full",
        description="Complete SQLite database snapshot",
    ),
    current_user: User = Depends(get_current_user),
):
    """Download a consistent snapshot, including committed WAL data."""
    if current_user.role != "admin":
        raise HTTPException(status_code=403, detail="Admin access required")
    if include not in {"full", "full,images"}:
        raise HTTPException(status_code=400, detail="SQLite backups include the complete database; partial-table backups are not supported")
    timestamp = datetime.datetime.now(datetime.timezone.utc).strftime("%Y%m%d_%H%M%S_%f")
    filename = f"pokemon_tcg_backup_{timestamp}.sqlite3"
    filepath = os.path.join(BACKUP_DIR, filename)
    try:
        create_snapshot(engine, filepath)
        logger.debug('Full SQLite backup created bytes=%s', Path(filepath).stat().st_size)
        return FileResponse(
            filepath,
            media_type="application/vnd.sqlite3",
            filename=filename,
            headers={"Cache-Control": "no-store"},
        )
    except (OSError, sqlite3.Error):
        logger.exception("SQLite backup failed")
        raise HTTPException(status_code=500, detail="Could not create SQLite backup") from None


@router.post("/restore")
async def restore_backup(
    file: UploadFile = File(...),
    current_user: User = Depends(get_current_user),
):
    """Validate and stage a database for restore before the next backend startup."""
    if current_user.role != "admin":
        raise HTTPException(status_code=403, detail="Admin access required")
    if not (file.filename or "").lower().endswith((".sqlite3", ".sqlite", ".db")):
        raise HTTPException(status_code=400, detail="Select a SQLite database backup (.sqlite3, .sqlite, or .db); PostgreSQL SQL dumps cannot be restored")

    restore_path: Path | None = None
    try:
        restore_dir = Path(BACKUP_DIR)
        ensure_directory(restore_dir)
        restore_fd, raw_restore_path = tempfile.mkstemp(
            prefix="restore_",
            suffix=".sqlite3",
            dir=restore_dir,
        )
        restore_path = Path(raw_restore_path)
        uploaded_bytes = 0
        with os.fdopen(restore_fd, "wb") as destination:
            while chunk := await file.read(RESTORE_CHUNK_SIZE):
                uploaded_bytes += len(chunk)
                if uploaded_bytes > MAX_RESTORE_BYTES:
                    raise HTTPException(status_code=413, detail="SQLite backup exceeds the 2 GiB upload limit")
                destination.write(chunk)
        if uploaded_bytes == 0:
            raise HTTPException(status_code=400, detail="Backup file is empty")

        await run_in_threadpool(stage_restore, engine, restore_path, Base.metadata)
        logger.debug('Full SQLite restore validated and staged bytes=%s restart_required=true', uploaded_bytes)
        return {"message": "Backup validated and staged. Restart the container to apply the restore.", "restart_required": True}
    except (ValueError, RuntimeError, sqlite3.DatabaseError, SQLAlchemyError) as exc:
        raise HTTPException(status_code=400, detail=f"Invalid or incompatible SQLite backup: {exc}") from None
    finally:
        if restore_path is not None:
            try:
                for suffix in ('', '-wal', '-shm'):
                    restore_path.with_name(restore_path.name + suffix).unlink(missing_ok=True)
            except OSError:
                logger.warning("Could not remove temporary restore file %s", restore_path, exc_info=True)


@router.post("/clear-image-cache")
def clear_image_cache(response: Response = None, current_user: User = Depends(get_current_user), db=Depends(get_db)):
    """Remove regenerable source images; preserve uploads and verified corrections."""
    if current_user.role != "admin":
        raise HTTPException(status_code=403, detail="Admin access required")
    from sqlalchemy import or_
    from services.pokedex_images import CACHE_ROOT
    from services.card_image_files import for_database
    deleted = db.query(ImageCache).filter(or_(*(ImageCache.image_key.startswith(prefix) for prefix in ('card:', 'set:', 'product:')))).delete(synchronize_session=False)
    from services.catalogue_image_downloads import CHECKPOINT_KEY
    db.query(Setting).filter(Setting.key == CHECKPOINT_KEY).delete(synchronize_session=False)
    disk_images = for_database(db).clear_regenerable()
    files = 0
    root = CACHE_ROOT.resolve()
    for kind in ('sprites', 'artwork'):
        for path in (root / kind).glob('*.png'):
            if path.resolve().is_relative_to(root) and path.is_file():
                path.unlink()
                files += 1
    db.commit()
    # Nginx's public artwork cache is regenerable too; never traverse symlinks
    # outside this dedicated directory or touch persistent user-data folders.
    proxy_directory = Path('/var/cache/nginx/images')
    proxy_root = proxy_directory.resolve()
    for cached in proxy_root.rglob('*') if proxy_root.is_dir() and proxy_root == proxy_directory.absolute() else []:
        if cached.is_file() and cached.resolve().is_relative_to(proxy_root):
            cached.unlink(missing_ok=True)
    if response is not None:
        response.headers['Clear-Site-Data'] = '"cache"'
        response.headers['Cache-Control'] = 'no-store'
    logger.debug('Image cache cleared database_images=%s card_files=%s pokedex_images=%s; durable artwork preserved', deleted, disk_images, files)
    return {"message": "Regenerable image cache cleared. Uploaded and verified variant images were kept.", 'deleted': deleted, 'card_image_files': disk_images, 'pokedex_images': files}
