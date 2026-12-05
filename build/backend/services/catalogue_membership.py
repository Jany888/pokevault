"""Set membership for original cards reused by Collector's reprint lists."""

import json
import re
import unicodedata

from sqlalchemy import and_, or_

from models import Card, CardVariant, Setting


def wc_deck_key(name):
    """WC Deck 2010 (Happy Luck: player) and its collection share one key."""
    value = ' '.join(unicodedata.normalize('NFKC', name or '').casefold().split())
    match = re.fullmatch(r'wc deck (\d{4}) \(([^:()]+)(?::[^()]*)?\)', value)
    return (match[1], match[2].strip()) if match else None


def prize_pack_name(name):
    value = ' '.join((name or '').casefold().split())
    return value.startswith('play!') and 'prize pack' in value


def collection_variant_matches(set_row, name, *, primary_set_id=None, custom=False):
    if custom:
        return True
    if prize_pack_name(set_row.name):
        return prize_pack_name(name)
    deck = wc_deck_key(set_row.name)
    variant = wc_deck_key(name)
    if deck and primary_set_id == (set_row.tcg_set_id or set_row.id):
        return True  # A distinct WC-native card ID, rather than an old shared ID.
    return deck == variant if deck else variant is None and not prize_pack_name(name)


def collection_variant_filter(set_row):
    """SQL equivalent for enrollment; custom variants are handled separately."""
    play = CardVariant.name.startswith('Play!', autoescape=True)
    if prize_pack_name(set_row.name):
        return play
    deck = wc_deck_key(set_row.name)
    if deck:
        head = f'wc deck {deck[0]} ({deck[1]}'
        return or_(Card.set_id == (set_row.tcg_set_id or set_row.id), CardVariant.normalized_name == head + ')',
                   CardVariant.normalized_name.startswith(head + ':', autoescape=True))
    return and_(~CardVariant.normalized_name.startswith('wc deck ', autoescape=True), ~play)


def set_card_filter(db, set_row):
    """Include original printings and IDs recorded in this set's sync manifest."""
    manifest = db.get(Setting, f"sync_manifest:{set_row.id}")
    try:
        values = json.loads(manifest.value) if manifest else []
    except (ValueError, TypeError):
        values = []
    ids = [value for value in values if isinstance(value, str)] if isinstance(values, list) else []
    return and_(Card.lang == set_row.lang, or_(
        Card.set_id == (set_row.tcg_set_id or set_row.id), Card.id.in_(ids),
    ))
