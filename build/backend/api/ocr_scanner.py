from typing import Literal
from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field
from database import get_db
from api.auth import get_current_user
from models import Setting
from services.scanner_availability import is_enabled, scanner_engine
from services import ocr_scanner as ocr

router = APIRouter()

class ScannerMode(BaseModel):
    engine: Literal['ai', 'ocr']
    language: Literal['auto', 'en', 'ja', 'ko', 'zh', 'zh-cn', 'zh-tw', 'id', 'de', 'fr', 'es', 'it', 'pt'] = 'auto'
    minimum_match: int = Field(60, ge=60, le=95)

def mode(db):
    return {'engine': scanner_engine(db), 'enabled': is_enabled(db),
            'language': (db.get(Setting, 'ocr_language') or Setting(value='auto')).value,
            'minimum_match': int((db.get(Setting, 'ocr_minimum_match') or Setting(value='60')).value)}

@router.get('/scanner/mode')
def get_mode(db=Depends(get_db), user=Depends(get_current_user)):
    return mode(db)

@router.put('/scanner/mode')
def save_mode(body: ScannerMode, db=Depends(get_db), user=Depends(get_current_user)):
    for key, value in {'scanner_engine': body.engine, 'scanner_enabled': 'true', 'ocr_language': body.language, 'ocr_minimum_match': str(body.minimum_match)}.items():
        row = db.get(Setting, key)
        if row: row.value = value
        else: db.add(Setting(key=key, value=value))
    db.commit()
    from services.scheduler import configure_scanner
    configure_scanner(True)
    return mode(db)

@router.get('/scanner/ocr/status')
def get_status(db=Depends(get_db), user=Depends(get_current_user)):
    return ocr.status(db.get_bind())

@router.post('/scanner/ocr/index')
def build_index(db=Depends(get_db), user=Depends(get_current_user)):
    return ocr.start(db.get_bind())

@router.delete('/scanner/ocr/index')
def cancel_index(db=Depends(get_db), user=Depends(get_current_user)):
    return ocr.cancel(db.get_bind())
