"""Shared literal, accent-insensitive multiword matching for saved lists."""

import re

from sqlalchemy import and_, func

from services.text_search import accent_insensitive_contains


def text_fields_match(db, fields, query):
    terms = re.sub(r'(?<!\w)#(?=\d)', '', str(query or '')).split()
    if not terms:
        return None
    combined = func.coalesce(fields[0], '')
    for field in fields[1:]:
        combined = combined + ' ' + func.coalesce(field, '')
    return and_(*(accent_insensitive_contains(db, combined, term) for term in terms))


def list_search_filter(db, query):
    from sqlalchemy import or_
    from models import Binder, BinderCard, Card, CardVariant, ChecklistEntry, Set

    metadata = text_fields_match(db, [Binder.name, Binder.description, Binder.format], query)
    if metadata is None:
        return None
    fields = [Binder.name, Binder.description, Card.name, Card.number, Card.id, Card.set_id, Card.lang, Set.name, Set.abbreviation]
    matching_entry = (db.query(ChecklistEntry.id)
                      .join(CardVariant, ChecklistEntry.variant_id == CardVariant.id)
                      .join(Card, CardVariant.card_id == Card.id).outerjoin(Card.set_ref)
                      .filter(ChecklistEntry.binder_id == Binder.id,
                              text_fields_match(db, [*fields, CardVariant.name], query)).exists())
    matching_slab = (db.query(BinderCard.id).join(Card, BinderCard.card_id == Card.id)
                     .outerjoin(Card.set_ref)
                     .filter(BinderCard.binder_id == Binder.id, text_fields_match(db, fields, query)).exists())
    return or_(metadata, matching_entry, and_(Binder.binder_type == 'graded', matching_slab))
