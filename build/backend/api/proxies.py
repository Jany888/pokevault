"""Public read-only proxy helper endpoints (no inventory or DB writes)."""

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from pydantic import BaseModel, ConfigDict, Field

from database import get_db
from services.decklist_resolver import MAX_DECKLIST_CHARS, resolve_decklist, search_proxy_cards
from services.request_limits import limiter

router = APIRouter()


class DecklistResolveBody(BaseModel):
    model_config = ConfigDict(extra='forbid')
    text: str = Field(..., min_length=1, max_length=MAX_DECKLIST_CHARS)
    language: str = Field('en', min_length=2, max_length=10)


@router.get('/search')
@limiter.limit('60/minute')
def search_cards_for_proxies(
    request: Request,
    response: Response,
    q: str = Query('', max_length=255),
    lang: str = Query('en', min_length=2, max_length=10),
    page: int = Query(1, ge=1),
    page_size: int = Query(48, ge=1, le=2000),
    db=Depends(get_db),
):
    response.headers['Cache-Control'] = 'no-store'
    return search_proxy_cards(db, q=q, lang=lang, page=page, page_size=page_size)


@router.post('/resolve-decklist')
@limiter.limit('30/minute')
def resolve_proxy_decklist(request: Request, body: DecklistResolveBody, response: Response, db=Depends(get_db)):
    response.headers['Cache-Control'] = 'no-store'
    try:
        return resolve_decklist(db, body.text, lang=body.language)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from None
