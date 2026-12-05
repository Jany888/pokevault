import logging
import os
import sqlite3
import tempfile
from pathlib import Path

from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse
from starlette.background import BackgroundTask
from sqlalchemy.exc import SQLAlchemyError

from api.auth import get_current_user
from database import get_db
from services.catalogue_transfer import export_catalogue, import_catalogue

router = APIRouter()
logger = logging.getLogger(__name__)
MAX_BYTES = 2 * 1024 ** 3


def temporary_file():
    descriptor, name = tempfile.mkstemp(prefix='pokevault-catalogue-', suffix='.sqlite3')
    os.close(descriptor)
    return Path(name)


@router.post('/exports')
def start_export(include_uploads: bool = False, include_images: bool = True, db=Depends(get_db), admin=Depends(get_current_user)):
    from services.catalogue_export_jobs import start
    return start(db.get_bind(), admin.id, include_uploads, include_images)


@router.get('/exports/{job_id}')
def export_status(job_id: str, db=Depends(get_db), admin=Depends(get_current_user)):
    from services.catalogue_export_jobs import status
    return status(db.get_bind(), job_id, admin.id)


@router.get('/exports/{job_id}/download')
def prepared_download(job_id: str, db=Depends(get_db), admin=Depends(get_current_user)):
    from services.catalogue_export_jobs import status, root
    value = status(db.get_bind(), job_id, admin.id)
    path = root(db.get_bind()) / (job_id + '.sqlite3')
    if value['status'] != 'ready' or not path.is_file(): raise HTTPException(409, 'Export is not ready. Start or resume the export first.')
    return FileResponse(path, filename='pokevault-catalogue.sqlite3', media_type='application/vnd.sqlite3', headers={'Cache-Control': 'no-store'})


@router.get('/download')
def download(include_uploads: bool = False, include_images: bool = True, db=Depends(get_db), admin=Depends(get_current_user)):
    path = temporary_file()
    try:
        export_catalogue(db.get_bind(), path, include_uploads, include_images)
        if path.stat().st_size > MAX_BYTES:
            raise HTTPException(413, 'Catalogue exceeds 2 GiB. Export again without cached artwork.')
        return FileResponse(path, media_type='application/vnd.sqlite3', filename='pokevault-catalogue.sqlite3', headers={'Cache-Control': 'no-store'}, background=BackgroundTask(path.unlink, missing_ok=True))
    except HTTPException:
        path.unlink(missing_ok=True)
        raise
    except Exception:
        path.unlink(missing_ok=True)
        logger.exception('Catalogue export failed')
        raise HTTPException(500, 'Could not export the card catalogue') from None


@router.post('/import')
async def upload(file: UploadFile = File(...), enable_languages: bool = Query(True), db=Depends(get_db), admin=Depends(get_current_user)):
    path = temporary_file()
    try:
        size = 0
        with path.open('wb') as output:
            while chunk := await file.read(1024 * 1024):
                size += len(chunk)
                if size > MAX_BYTES:
                    raise HTTPException(413, 'Catalogue exceeds the 2 GiB upload limit')
                output.write(chunk)
        counts = await run_in_threadpool(import_catalogue, db, path, enable_languages)
        return {'imported': counts, 'message': 'Missing catalogue data imported. Existing cards and personal lists were preserved.'}
    except (ValueError, TypeError, KeyError, sqlite3.Error, SQLAlchemyError) as error:
        db.rollback()
        raise HTTPException(400, f'Invalid or incompatible catalogue: {error}') from None
    finally:
        path.unlink(missing_ok=True)
