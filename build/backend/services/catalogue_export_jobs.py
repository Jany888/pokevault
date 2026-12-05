"""Prepare catalogue files outside HTTP requests, with durable progress metadata."""
import datetime as dt
import json
import logging
import os
import re
import secrets
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from filelock import FileLock
from fastapi import HTTPException
from services.card_image_files import for_database
from services.catalogue_transfer import export_catalogue

_executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix='catalogue-export')
_active = set()
_lock = threading.Lock()
MAX_BYTES = 2 * 1024 ** 3

def root(engine):
    images = Path(for_database(engine).root)
    folder = (images.parent if images.name == 'card-images' else images) / 'catalogue-exports'
    folder.mkdir(parents=True, exist_ok=True, mode=0o755)
    return folder

def _write(path, value):
    with FileLock(str(path) + '.lock', timeout=10):
        temporary = path.with_suffix('.tmp')
        temporary.write_text(json.dumps(value), encoding='utf-8')
        os.replace(temporary, path)

def _read(path):
    with FileLock(str(path) + '.lock', timeout=10):
        return json.loads(path.read_text(encoding='utf-8'))

def cleanup(engine):
    for metadata in root(engine).glob('*.json'):
        if time.time() - metadata.stat().st_mtime <= 86400 or metadata.stem in _active: continue
        try:
            for suffix in ('.sqlite3', '.sqlite3-journal', '.tmp'):
                metadata.with_suffix(suffix).unlink(missing_ok=True)
            metadata.unlink(missing_ok=True)
            Path(str(metadata) + '.lock').unlink(missing_ok=True)
        except OSError: logging.getLogger(__name__).debug('Export cleanup deferred: file is in use')

def status(engine, job_id, user_id):
    if not re.fullmatch(r'[a-f0-9]{32}', job_id): raise HTTPException(404, 'Export not found')
    path = root(engine) / (job_id + '.json')
    try: result = _read(path)
    except (OSError, ValueError): raise HTTPException(404, 'Export not found') from None
    if result['owner_id'] != user_id: raise HTTPException(404, 'Export not found')
    if result['status'] in {'running', 'queued'} and job_id not in _active:
        try:
            if result.get('worker_pid') == os.getpid(): raise ProcessLookupError()
            os.kill(result.get('worker_pid', -1), 0)
        except (OSError, ValueError): result.update(status='failed', error='Export was interrupted. Start a new export.')
    return {key: value for key, value in result.items() if key not in {'owner_id', 'worker_pid'}}

def start(engine, user_id, include_uploads=False, include_images=True):
    folder = root(engine)
    cleanup(engine)
    for metadata in folder.glob('*.json'):
        try:
            previous = _read(metadata)
            if previous.get('owner_id') == user_id and previous.get('options') == [include_uploads, include_images] and previous.get('id') in _active:
                return status(engine, previous['id'], user_id)
        except (ValueError, OSError): pass
    job_id = secrets.token_hex(16)
    value = {'id': job_id, 'owner_id': user_id, 'worker_pid': os.getpid(), 'options': [include_uploads, include_images], 'status': 'queued', 'phase': 'Queued', 'percent': 0, 'current': 0, 'total': 0, 'created_at': dt.datetime.now(dt.timezone.utc).isoformat()}
    _write(folder / (job_id + '.json'), value)
    with _lock: _active.add(job_id)
    _executor.submit(_run, engine, folder, value, include_uploads, include_images)
    return {key: item for key, item in value.items() if key not in {'owner_id', 'worker_pid'}}

def _run(engine, folder, initial, include_uploads, include_images):
    value = dict(initial)
    path = folder / (value['id'] + '.sqlite3')
    metadata = folder / (value['id'] + '.json')
    last_write = 0
    phases = ['sets', 'cards', 'card_variants', 'price_history', 'image_cache']
    def progress(phase, current, total):
        nonlocal last_write
        percent = ((phases.index(phase) + (current / total if total else 1)) / len(phases) * 50) if phase in phases else 50 + (45 * current / total if total else 0)
        if time.monotonic() - last_write < .25 and phase == value['phase']: return
        value.update(status='running', phase=phase, percent=round(percent), current=current, total=total)
        _write(metadata, value); last_write = time.monotonic()
    try:
        counts = export_catalogue(engine, path, include_uploads, include_images, progress=progress)
        if path.stat().st_size > MAX_BYTES: raise ValueError('Catalogue exceeds 2 GiB. Export without cached artwork.')
        value.update(status='ready', phase='Ready to download', percent=100, bytes=path.stat().st_size, counts=counts)
    except Exception as error:
        path.unlink(missing_ok=True)
        logging.getLogger(__name__).exception('Background catalogue export failed')
        value.update(status='failed', error=str(error) if isinstance(error, ValueError) else 'Could not export the catalogue. Check the application logs.')
    finally:
        try:
            _write(metadata, value)
        finally:
            with _lock: _active.discard(value['id'])
