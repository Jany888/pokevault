"""Export official catalogue metadata to static JSON without private card data."""

import argparse
import json
from pathlib import Path

from sqlalchemy import and_

from database import SessionLocal
from models import Card, Set
from services.tcgcollector import REGIONS
from services.storage_permissions import ensure_directory


def export_region(db, lang):
    rows = db.query(Card.tcg_card_id, Card.name, Card.number, Card.images_small, Card.images_large,
                    Card.rarity, Set.tcg_set_id, Set.name, Set.abbreviation).join(
        Set, and_(Card.set_id == Set.tcg_set_id, Card.lang == Set.lang)
    ).filter(Card.lang == lang, Card.is_custom.is_(False), Card.tcg_card_id.startswith("tcgc"))
    return [{"id": card_id, "name": name, "localId": number, "rarity": rarity,
             "images_small": small, "images_large": large,
             "set": {"id": set_id, "name": set_name, "abbreviation": code}}
            for card_id, name, number, small, large, rarity, set_id, set_name, code in rows.order_by(Card.id)]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    output = parser.parse_args().output
    ensure_directory(output)
    with SessionLocal() as db:
        for lang in REGIONS:
            rows = export_region(db, lang)
            (output / f"{lang}.json").write_text(json.dumps(rows, ensure_ascii=False), encoding="utf-8")


if __name__ == "__main__":
    main()
