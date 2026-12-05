"""Catalogue ordering applied before pagination, without changing stored data."""

from functools import lru_cache

from sqlalchemy import String, and_, func, select

from models import Card, Set
from services.card_numbers import natural_card_number_key


@lru_cache(maxsize=4096)
def _number_key(value):
    return natural_card_number_key(value)


def _compare_numbers(left, right):
    left_key, right_key = _number_key(left), _number_key(right)
    return (left_key > right_key) - (left_key < right_key)


def card_number_order(db, *, descending=False):
    number = func.nullif(func.trim(Card.number), "")
    if db.get_bind().dialect.name == "sqlite":
        # Collations belong to the connection, not the database schema. Register
        # on this session's connection so both existing databases and test/tool
        # engines get the same natural ordering before LIMIT/OFFSET.
        db.connection().connection.driver_connection.create_collation("card_number", _compare_numbers)
        number = number.collate("card_number")
    return (number.desc() if descending else number.asc()).nulls_last()


def release_date_order(column, *, descending=True):
    date = func.nullif(func.trim(column), "")
    return (date.desc() if descending else date.asc()).nulls_last()


def order_cards_by_release(query, db, *, descending=True):
    # Retain TEXT affinity on the computed key. Without it SQLite can index
    # only the language in this materialized join and scan every set per card.
    set_id = func.coalesce(func.nullif(Set.tcg_set_id, ""), Set.id).cast(String)
    releases = select(
        set_id.label("set_id"), Set.lang.label("lang"),
        func.max(func.nullif(func.trim(Set.release_date), "")).label("release_date"),
    ).group_by(set_id, Set.lang).subquery()
    # Group localized set metadata first to avoid duplicating card results when
    # an existing catalogue contains multiple rows for the same set/language.
    return query.outerjoin(releases, and_(
        releases.c.set_id == Card.set_id, releases.c.lang == Card.lang,
    )).order_by(
        release_date_order(releases.c.release_date, descending=descending),
        Card.set_id.asc().nulls_last(), Card.lang.asc(), card_number_order(db, descending=descending), Card.id.asc(),
    )
