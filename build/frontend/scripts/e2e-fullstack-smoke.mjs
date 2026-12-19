/**
 * Optional disposable-SQLite full-stack API smoke test (zero touch to live data/ or db/).
 * Seeds a temporary SQLite database under build/tmp/e2e-fullstack-db/, exercises real
 * FastAPI routes (public pricing & tool toggles, public scanner status, proxy search &
 * decklist resolution, public shops), and deletes the temporary folder on exit.
 */

import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const scriptDir = dirname(fileURLToPath(import.meta.url))
const root = resolve(scriptDir, '../../..')
const backendDir = resolve(root, 'build/backend')
const tempDir = resolve(root, 'build/tmp/e2e-fullstack-db')

const pythonCandidates = [
  resolve(backendDir, '.venv/Scripts/python.exe'),
  resolve(backendDir, '.venv/bin/python'),
  process.env.PYTHON || 'python',
]
const pythonBin = pythonCandidates.find(candidate => candidate === 'python' || existsSync(candidate))

mkdirSync(tempDir, { recursive: true })

const pySmoke = `
import os, sys, types
try:
    import fcntl
except ModuleNotFoundError:
    sys.modules['fcntl'] = types.SimpleNamespace(LOCK_EX=2, LOCK_UN=8, flock=lambda *a, **kw: None)

from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.orm import sessionmaker

from database import get_db
from models import Base, Card, CardVariant, Set, Setting, Shop, User
from services.sqlite_database import create_sqlite_engine
from api.settings import router as settings_router
from api.proxies import router as proxies_router
from api.shops import router as shops_router

db_path = os.path.join(sys.argv[1], 'smoke.db')
engine = create_sqlite_engine(f'sqlite:///{db_path}')
Base.metadata.create_all(engine)
SessionLocal = sessionmaker(bind=engine)

with SessionLocal() as db:
    db.add(User(username='smoke_admin', hashed_password='not-a-real-password-hash', role='admin'))
    db.add(Setting(key='card_display_languages', value='en'))
    db.add(Set(id='sv3_en', tcg_set_id='sv3', name='Obsidian Flames', abbreviation='OBF', series='Scarlet & Violet', release_date='2023-08-11', printed_total=197, lang='en'))
    db.add(Card(id='sv3-25_en', tcg_card_id='sv3-25', name='Pikachu', set_id='sv3', number='025', rarity='Common', lang='en', is_custom=False, is_digital=False))
    db.add(CardVariant(card_id='sv3-25_en', name='Normal', normalized_name='normal', is_custom=False))
    db.add(Shop(name='SmokeShop', slug='smokeshop', provider='cardmarket', url='https://www.cardmarket.com/en/Pokemon/Users/SmokeShop/Offers', seller_username='SmokeShop', icon='store', is_public=True, is_hidden=False))
    db.add(Shop(name='PrivateShop', slug='privateshop', provider='cardmarket', url='https://www.cardmarket.com/en/Pokemon/Users/PrivateShop/Offers', seller_username='PrivateShop', icon='store', is_public=False, is_hidden=False))
    db.commit()

app = FastAPI()
def override_db():
    session = SessionLocal()
    try:
        yield session
    finally:
        session.close()
app.dependency_overrides[get_db] = override_db
app.include_router(settings_router, prefix='/api/settings')
app.include_router(proxies_router, prefix='/api/proxies')
app.include_router(shops_router, prefix='/api/shops')

client = TestClient(app)

r1 = client.get('/api/settings/public-pricing')
assert r1.status_code == 200, r1.text
data1 = r1.json()
for key in ('public_shops_enabled', 'public_proxies_enabled', 'public_scanner_enabled', 'public_binder_planner_enabled', 'public_trade_calculator_enabled'):
    assert data1.get(key) == 'true', f'Missing or disabled {key}: {data1}'

r2 = client.get('/api/settings/public-scanner')
assert r2.status_code == 200, r2.text
assert r2.json().get('enabled') is True

r3 = client.get('/api/proxies/search', params={'q': 'Pikachu'})
assert r3.status_code == 200, r3.text
assert any(c['id'] == 'sv3-25_en' for c in r3.json().get('cards', [])), r3.json()

r4 = client.post('/api/proxies/resolve-decklist', json={'text': '2 Pikachu OBF 025'})
assert r4.status_code == 200, r4.text
matched = r4.json().get('matched', [])
assert len(matched) == 1 and matched[0]['card_id'] == 'sv3-25_en' and matched[0]['copies'] == 2, r4.json()

r5 = client.get('/api/shops')
assert r5.status_code == 200, r5.text
shop_names = [s['name'] for s in r5.json().get('shops', [])]
assert 'SmokeShop' in shop_names and 'PrivateShop' not in shop_names, shop_names

engine.dispose()
print('Full-stack disposable-SQLite smoke passed (5/5 real FastAPI endpoint checks).')
`

try {
  execFileSync(pythonBin, ['-c', pySmoke, tempDir], {
    cwd: backendDir,
    stdio: 'inherit',
  })
} finally {
  rmSync(tempDir, { recursive: true, force: true })
}
