"""Local OCR and a derived, fingerprinted catalogue index. No AI or main-schema changes."""
import difflib
import hashlib
import io
import json
import logging
import os
import re
import shutil
import sqlite3
import subprocess
import threading
import time
import unicodedata
from contextlib import closing
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.parse import quote
from fastapi import HTTPException
from sqlalchemy import event, inspect as inspect_model
from sqlalchemy.orm import Session, sessionmaker, selectinload
from models import Card, ImageCache, Setting

LANGUAGES = {'en': 'eng', 'ja': 'jpn', 'ko': 'kor', 'zh': 'chi_sim', 'zh-cn': 'chi_sim', 'zh-tw': 'chi_tra', 'id': 'ind', 'de': 'deu', 'fr': 'fra', 'es': 'spa', 'it': 'ita', 'pt': 'por'}
_pool = ThreadPoolExecutor(max_workers=1, thread_name_prefix='catalogue-ocr')
_states, _pending = {}, {}
_pending_full = set()
_lock = threading.Lock()
logger = logging.getLogger(__name__)

def index_path(engine, *, create=True):
    from services.card_image_files import for_database
    images = Path(for_database(engine).root)
    folder = (images.parent if images.name == 'card-images' else images) / 'ocr-index'
    if create: folder.mkdir(parents=True, exist_ok=True, mode=0o755)
    return folder / 'catalogue.sqlite3'

def connect(engine):
    connection = sqlite3.connect(index_path(engine), timeout=30)
    connection.execute('PRAGMA journal_mode=WAL')
    if connection.execute('PRAGMA user_version').fetchone()[0] == 1: return connection
    connection.executescript('''CREATE TABLE IF NOT EXISTS documents (fingerprint TEXT PRIMARY KEY, text TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS links (key TEXT PRIMARY KEY, card_id TEXT NOT NULL, card_hash TEXT NOT NULL, source_key TEXT NOT NULL, fingerprint TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS links_card ON links(card_id); CREATE INDEX IF NOT EXISTS links_hash ON links(card_hash);
      CREATE INDEX IF NOT EXISTS links_fingerprint ON links(fingerprint);
      CREATE VIRTUAL TABLE IF NOT EXISTS card_search USING fts5(card_id UNINDEXED, text); PRAGMA user_version=1;''')
    return connection

def text_tokens(text):
    value = unicodedata.normalize('NFKC', str(text)).casefold()
    value = re.sub(r'([a-z])([0-9])', r'\1 \2', value)
    tokens = re.findall(r'[^\W_]+', value, re.UNICODE)
    result = []
    for token in tokens:
        if token.isdecimal(): token = str(int(token))
        if len(token) > 1 and any('\u3040' <= char <= '\u9fff' for char in token): result.extend(token[index:index + 2] for index in range(len(token) - 1))
        if token not in {'pokemon', 'pokémon', 'hp', 'the', 'and', 'your', 'this', 'card', 'damage', 'energy'}: result.append(token)
    return result

def extract_text(data, language='en'):
    binary = shutil.which(os.getenv('TESSERACT_CMD', 'tesseract'))
    if not binary: raise RuntimeError('OCR engine is not installed. Rebuild the Docker image to install Tesseract.')
    from PIL import Image, ImageOps
    with Image.open(io.BytesIO(data)) as original:
        image = ImageOps.exif_transpose(original).convert('RGB')
        image.thumbnail((1800, 2400))
        factor = min(900 / image.width, 2400 / image.height)
        if factor > 1:
            image = image.resize((max(1, round(image.width * factor)), max(1, round(image.height * factor))))
        output = io.BytesIO(); ImageOps.autocontrast(image.convert('L')).save(output, format='PNG')
    languages = '+'.join(dict.fromkeys(LANGUAGES.get(code, 'eng') for code in language.split(',')))
    process = subprocess.run([binary, 'stdin', 'stdout', '-l', languages, '--psm', '11'], input=output.getvalue(), stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=45, check=False, env={**os.environ, 'OMP_THREAD_LIMIT': '1'})
    if process.returncode:
        logger.warning('OCR engine failed language=%s code=%s detail=%s', languages, process.returncode, process.stderr.decode('utf-8', errors='replace')[:1000])
        raise RuntimeError('OCR failed. Check that the selected language models are installed.')
    return process.stdout.decode('utf-8', errors='replace').strip()

def _sources(db, card, versions):
    from services.card_image_overrides import image_key as upload_key
    from services.variant_artwork_store import image_key as variant_key, record
    from services.catalogue_image_downloads import image_key
    base = [image_key(card.id, size, url) for size, url in [('large', card.images_large or card.images_small), ('small', card.images_small or card.images_large)] if url]
    yield 'default', [upload_key(card.id), *base]
    for variant in card.checklist_variants:
        if variant.is_custom: continue
        catalogue = record(db, variant.id).get('use_catalogue_image', False)
        yield str(variant.id), [upload_key(card.id, variant.id), *([] if catalogue else [upload_key(card.id), variant_key(card.id, variant.id)]), *base]

def _index_card(db, connection, card):
    from services.card_visibility import get_configured_sync_languages
    if card.is_custom or card.lang not in get_configured_sync_languages(db):
        present = connection.execute('SELECT 1 FROM links WHERE card_id=? UNION SELECT 1 FROM card_search WHERE card_id=? LIMIT 1', (card.id, card.id)).fetchone() is not None
        _remove_indexed_cards(connection, [card.id])
        return False, present
    from services.card_image_files import for_database
    from services.card_image_overrides import image_key as upload_key
    from services.variant_artwork_store import image_key as variant_key
    store = for_database(db)
    # Upload/variant keys must still exist in the DB; removed corrections must not
    # be resurrected from old files on disk.
    prefix = hashlib.sha256(card.id.encode()).hexdigest()
    # Exact indexed lookups avoid scanning the image cache for each catalogue card.
    artwork_keys = {upload_key(card.id)}
    for variant in card.checklist_variants:
        if not variant.is_custom:
            artwork_keys.update((upload_key(card.id, variant.id), variant_key(card.id, variant.id)))
    versions = {key for (key,) in db.query(ImageCache.image_key).filter(ImageCache.image_key.in_(artwork_keys))}
    old = connection.execute('SELECT key,source_key,fingerprint FROM links WHERE card_id=?', (card.id,)).fetchall()
    previous = {key: (source, fingerprint) for key, source, fingerprint in old}
    selected, texts, changed = [], [], False
    for variant, candidates in _sources(db, card, versions):
        cached, source, fingerprint, text = None, None, None, None
        for candidate in candidates:
            if candidate.startswith(('uploaded-art:', 'downloaded-variant-art:')) and candidate not in versions: continue
            try:
                manifest = Path(store.root) / 'entries' / (hashlib.sha256(candidate.encode()).hexdigest() + '.json')
                descriptor = json.loads(manifest.read_text(encoding='utf-8'))
                if descriptor.get('key') == candidate and store.has(candidate):
                    known = connection.execute('SELECT text FROM documents WHERE fingerprint=?', (descriptor.get('digest'),)).fetchone()
                    if known is not None:
                        cached, source, fingerprint, text = True, candidate, descriptor['digest'], known
                        break
            except (OSError, ValueError, TypeError): pass
            cached = store.read(candidate)
            if cached is None:
                row = db.query(ImageCache).filter(ImageCache.image_key == candidate).first()
                cached = (row.data, row.content_type) if row else None
            if cached: source = candidate; break
        if not cached: continue
        fingerprint = fingerprint or hashlib.sha256(cached[0]).hexdigest()
        key = card.id + ':' + variant
        text = text or connection.execute('SELECT text FROM documents WHERE fingerprint=?', (fingerprint,)).fetchone()
        if text is None:
            value = extract_text(cached[0], card.lang or 'en')
            connection.execute('INSERT OR REPLACE INTO documents VALUES (?,?)', (fingerprint, value)); text = (value,)
        texts.append(text[0]); selected.append((key, card.id, prefix, source, fingerprint))
        changed |= previous.get(key) != (source, fingerprint)
    changed |= len(selected) != len(old)
    if changed:
        connection.execute('DELETE FROM links WHERE card_id=?', (card.id,))
        connection.executemany('INSERT OR REPLACE INTO links VALUES (?,?,?,?,?)', selected)
        connection.execute('DELETE FROM card_search WHERE card_id=?', (card.id,))
        if selected:
            searchable = ' '.join(text_tokens(' '.join([card.name or '', card.number or '', *dict.fromkeys(texts)])))
            connection.execute('INSERT INTO card_search VALUES (?,?)', (card.id, searchable))
        for fingerprint in {row[2] for row in old}:
            if not connection.execute('SELECT 1 FROM links WHERE fingerprint=? LIMIT 1', (fingerprint,)).fetchone(): connection.execute('DELETE FROM documents WHERE fingerprint=?', (fingerprint,))
    connection.commit()
    return bool(selected), changed

def _remove_indexed_cards(connection, card_ids):
    values = [(card_id,) for card_id in card_ids]
    if not values: return
    connection.executemany('DELETE FROM links WHERE card_id=?', values)
    connection.executemany('DELETE FROM card_search WHERE card_id=?', values)
    connection.execute('DELETE FROM documents WHERE fingerprint NOT IN (SELECT fingerprint FROM links)')
    connection.commit()

def status(engine):
    from services.card_visibility import get_configured_sync_languages
    state = dict(_states.get(id(engine), {'status': 'idle', 'current': 0, 'total': 0, 'changed': 0, 'failed': 0}))
    with sessionmaker(bind=engine)() as db:
        state['languages'] = get_configured_sync_languages(db)
        if index_path(engine, create=False).exists():
            with closing(connect(engine)) as connection:
                indexed = [row[0] for row in connection.execute('SELECT DISTINCT card_id FROM links')]
            state['indexed_cards'] = sum(db.query(Card.id).filter(Card.id.in_(indexed[start:start + 500]), Card.lang.in_(state['languages']), Card.is_custom.is_not(True)).count() for start in range(0, len(indexed), 500))
        else: state['indexed_cards'] = 0
    state['available'] = bool(shutil.which(os.getenv('TESSERACT_CMD', 'tesseract')))
    return state

def start(engine, card_ids=None):
    with _lock:
        if _states.get(id(engine), {}).get('status') == 'running':
            if card_ids is None: _pending_full.add(id(engine))
            elif card_ids: _pending.setdefault(id(engine), set()).update(card_ids)
            return dict(_states[id(engine)])
        _states[id(engine)] = {'status': 'running', 'current': 0, 'total': 0, 'changed': 0, 'failed': 0, 'cancel': False}
    _pool.submit(_run, engine, card_ids)
    return dict(_states[id(engine)])

def cancel(engine):
    if id(engine) in _states: _states[id(engine)]['cancel'] = True
    return status(engine)

def _run(engine, card_ids):
    from services.card_visibility import get_configured_sync_languages
    state = _states[id(engine)]
    try:
        if not shutil.which(os.getenv('TESSERACT_CMD', 'tesseract')): raise RuntimeError('OCR engine is not installed. Rebuild the Docker image.')
        with sessionmaker(bind=engine)() as db, closing(connect(engine)) as connection:
            query = db.query(Card.id).filter(Card.is_custom.is_not(True), Card.lang.in_(get_configured_sync_languages(db)))
            allowed = {row[0] for row in query}
            indexed = {row[0] for row in connection.execute('SELECT card_id FROM links UNION SELECT card_id FROM card_search')}
            _remove_indexed_cards(connection, indexed - allowed)
            if card_ids is not None: query = query.filter(Card.id.in_(card_ids))
            ids = [row[0] for row in query.order_by(Card.id)]
            state['total'] = len(ids)
            for start_at in range(0, len(ids), 100):
                cards = db.query(Card).options(selectinload(Card.checklist_variants)).filter(Card.id.in_(ids[start_at:start_at + 100])).all()
                for card in cards:
                    if state['cancel']: state['status'] = 'cancelled'; return
                    try:
                        _present, changed = _index_card(db, connection, card)
                        state['changed'] += int(changed)
                    except Exception:
                        connection.rollback(); state['failed'] += 1
                        logger.exception('OCR indexing failed card_id=%s', card.id)
                    state['current'] += 1
                db.expunge_all()
            state['status'] = 'complete'
    except Exception as error:
        state.update(status='failed', error=str(error)); logger.exception('OCR index job failed')
    finally:
        with _lock:
            pending = _pending.pop(id(engine), set())
            full = id(engine) in _pending_full
            _pending_full.discard(id(engine))
        if not state['cancel'] and (full or pending): start(engine, None if full else pending)

def mark_card_changed(db, card_id, *, immediate=False):
    if index_path(db.get_bind()).exists():
        db.info.setdefault('ocr_changed_cards', set()).add(card_id)
        if immediate: start(db.get_bind(), {card_id})

@event.listens_for(Session, 'after_commit')
def _after_commit(db):
    ids = db.info.pop('ocr_changed_cards', set())
    languages_changed = db.info.pop('ocr_languages_changed', False)
    if languages_changed and index_path(db.get_bind(), create=False).exists(): start(db.get_bind())
    elif ids: start(db.get_bind(), ids)

@event.listens_for(Session, 'before_flush')
def _before_flush(db, flush_context, instances):
    for row in [*db.new, *db.dirty, *db.deleted]:
        if isinstance(row, Setting) and row.key == 'tcgdex_sync_languages' and (row in db.new or row in db.deleted or inspect_model(row).attrs.value.history.has_changes()):
            db.info['ocr_languages_changed'] = True

@event.listens_for(Session, 'after_rollback')
def _after_rollback(db):
    db.info.pop('ocr_changed_cards', None)
    db.info.pop('ocr_languages_changed', None)

def recognize(db, user_id, data, language='en', minimum=60):
    from services.card_visibility import visible_card_filter, get_configured_sync_languages
    from services.scanner_cards import enrich_scan_matches
    if not index_path(db.get_bind()).exists(): raise HTTPException(409, 'Build the OCR catalogue index in Settings → Scanner first.')
    languages = get_configured_sync_languages(db)
    from services.tcgdex_languages import normalize_tcgdex_language
    language = normalize_tcgdex_language(language)
    if language != 'auto' and language not in languages: language = 'auto'
    ocr_language = ','.join(sorted(languages, key=lambda code: (code != 'en', code))) if language == 'auto' else language
    text = extract_text(data, ocr_language)
    tokens = set(text_tokens(text))
    if not tokens: return {'recognized': {'name': '', 'language': language, 'ocr_text': text}, 'matches': [], 'scanner_engine': 'ocr'}
    if not index_path(db.get_bind()).exists(): raise HTTPException(409, 'Build the OCR catalogue index in Settings → Scanner first.')
    query = ' OR '.join('"' + word[:80] + '"' for word in sorted(tokens, key=len, reverse=True)[:30])
    with closing(connect(db.get_bind())) as connection:
        candidates = connection.execute('SELECT card_id,text FROM card_search WHERE card_search MATCH ? ORDER BY rank LIMIT 150', (query,)).fetchall()
    ids = [row[0] for row in candidates]
    cards = {card.id: card for card in db.query(Card).filter(Card.id.in_(ids), Card.lang.in_(languages), visible_card_filter(db, user_id, 'all'))}
    scored = []
    lines = [line.casefold() for line in text.splitlines() if line.strip()][:12]
    for card_id, document in candidates:
        card = cards.get(card_id)
        if not card: continue
        indexed = set(document.split())
        overlap = 2 * len(tokens & indexed) / max(1, len(tokens) + len(indexed))
        name = max((difflib.SequenceMatcher(None, (card.name or '').casefold(), line).ratio() for line in lines), default=0)
        number = bool(set(text_tokens(card.number or '')) & tokens)
        score = round(100 * (.65 * overlap + .25 * name + .10 * number))
        if score >= minimum:
            artwork = '/api/images/card/' + quote(card_id, safe='')
            scored.append({'id': card_id, 'name': card.name, 'match_score': score, 'confidence': score / 100,
                           'image': artwork + '/small', 'image_hd': artwork + '/large'})
    scored.sort(key=lambda row: (-row['match_score'], row['id']))
    detected = cards[scored[0]['id']].lang if scored else 'unknown' if language == 'auto' else language
    return {'recognized': {'name': scored[0]['name'] if scored else '', 'language': detected, 'ocr_text': text}, 'matches': enrich_scan_matches(db, scored[:12]), 'scanner_engine': 'ocr'}
