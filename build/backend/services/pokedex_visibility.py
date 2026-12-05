"""Publish the administrator's Pokédex without granting editing permissions."""

from fastapi import HTTPException

from models import Setting
from services.card_visibility import get_configured_display_languages, configured_display_languages
from services.tcgdex_languages import is_supported_tcgdex_language, normalize_tcgdex_language

KEY = 'pokedex_is_public'


def is_public(db):
    setting = db.get(Setting, KEY)
    return setting is not None and setting.value == 'true'


def reader(db, current_user, requested_language):
    from api.auth import get_admin
    from services.display_language import get_tcgdex_display_language
    owner = current_user or get_admin(db)
    if current_user is not None:
        language = normalize_tcgdex_language(requested_language or get_tcgdex_display_language(db, owner.id))
        displayed = configured_display_languages(db)
        if displayed is not None and language != 'all' and language not in displayed:
            raise HTTPException(404, 'Pokedex language is hidden')
        return owner, language if language == 'all' or is_supported_tcgdex_language(language) else 'en'
    if not is_public(db):
        raise HTTPException(404, 'This Pokédex has not been published')
    languages = list(get_configured_display_languages(db))
    language = normalize_tcgdex_language(requested_language or ('en' if 'en' in languages else languages[0] if languages else 'en'))
    if language not in languages:
        raise HTTPException(404, 'Pokédex language is unavailable')
    return owner, language
