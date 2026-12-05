"""Static National Pokédex catalogue and collection aggregation helpers."""

from __future__ import annotations

import json
from functools import lru_cache
from pathlib import Path

from sqlalchemy import distinct, func, or_
from sqlalchemy.orm import Session

from models import Card
from services.card_visibility import visible_card_filter
from services.checklist_ownership import owned_card_quantities
from services.card_image_overrides import annotate_image_overrides
from services.pokedex_preferences import card_matches_entry, load_preferences, preferred_cards, serialize_preferred_card
from services.card_categories import is_pokemon_category

MAX_DEX_ID = 1025
REGION_RANGES = {
    1: (1, 151), 2: (152, 251), 3: (252, 386), 4: (387, 493),
    5: (494, 649), 6: (650, 721), 7: (722, 809), 8: (810, 905),
    9: (906, 1025),
}


def _catalogue_path() -> Path:
    # /app/data is a persistent runtime mount. Ship immutable catalogues outside
    # it so an empty host data directory cannot hide files from the image.
    return Path(__file__).resolve().parent.parent / "static" / "pokedex.json"


@lru_cache(maxsize=1)
def load_pokedex() -> tuple[dict, ...]:
    return tuple(json.loads(_catalogue_path().read_text(encoding="utf-8")))


@lru_cache(maxsize=1)
def pokedex_by_id() -> dict[int, dict]:
    return {int(entry["dex_id"]): entry for entry in load_pokedex()}


def normalize_dex_ids(value) -> list[int]:
    if not isinstance(value, list):
        return []
    result = []
    for raw in value:
        try:
            dex_id = int(raw)
        except (TypeError, ValueError):
            continue
        if 1 <= dex_id <= MAX_DEX_ID and dex_id not in result:
            result.append(dex_id)
    return result


def normalize_entry_ids(value) -> list[str]:
    from services.pokedex_forms import get_entry

    if not isinstance(value, list):
        return []
    result = []
    for raw in value:
        key = str(raw)
        if get_entry(key) and key not in result:
            result.append(key)
    return result


def _matches_search(entry: dict, search: str | None) -> bool:
    if not search or not search.strip():
        return True
    needle = search.strip().casefold()
    normalized_number = needle.lstrip("#").casefold()
    candidates = {
        str(entry["dex_id"]), f"{int(entry['dex_id']):03d}",
        str(entry.get("entry_id", "")).casefold(),
        str(entry.get("display_number", "")).lstrip("#").casefold(),
    }
    return (
        normalized_number in candidates
        or needle in entry.get("name_en", "").casefold()
        or needle in entry.get("name_de", "").casefold()
    )


def card_dex_ids(*, name, dex_ids, stored_entry_ids=None, supertype=None) -> list[int]:
    if not is_pokemon_category(supertype, allow_missing=True):
        return []
    ids = normalize_dex_ids(dex_ids)
    if ids:
        return ids
    ids = normalize_dex_ids([key.split(":", 1)[0] for key in normalize_entry_ids(stored_entry_ids)])
    if ids:
        return ids
    # Brief imports may not yet have full metadata. Resolve only recognized
    # species names locally; reading the Pokédex never writes or fetches cards.
    from services.pokemon_api import infer_dex_ids_from_name
    return infer_dex_ids_from_name({"name": name, "category": supertype or "Pokemon"}) or []


def card_pokedex_entry_ids(
    *,
    name: str | None,
    dex_ids,
    stored_entry_ids,
    supertype: str | None,
    tcg_card_id: str | None,
) -> list[str]:
    from services.pokedex_forms import classify_pokedex_entries

    if not is_pokemon_category(supertype, allow_missing=True):
        return []
    stored = normalize_entry_ids(stored_entry_ids)
    if stored:
        return stored
    # An older parser stored [] for SP cards. Reapply current classification to
    # empty results while preserving explicit non-empty source mappings.
    return classify_pokedex_entries(
        name,
        card_dex_ids(name=name, dex_ids=dex_ids, stored_entry_ids=stored_entry_ids, supertype=supertype),
        tcg_card_id=tcg_card_id,
        is_pokemon=True,
    )


def available_pokedex_printings(
    db: Session,
    user_id: int,
    *,
    language: str = "en",
    mode: str = "grouped",
) -> dict[str, set[str]]:
    """Return visible printing identities by grouped or exact Pokédex entry."""
    mode = "forms" if mode == "forms" else "grouped"
    rows = (
        db.query(
            Card.tcg_card_id, Card.id, Card.name, Card.dex_ids,
            Card.pokedex_entry_ids, Card.supertype,
        )
        .filter(
            Card.is_custom.is_(False),
            visible_card_filter(db, user_id, language),
        )
        .yield_per(1000)
    )
    available: dict[str, set[str]] = {}
    if mode == 'grouped':
        # Most imported cards already carry dex IDs. Aggregate identical ID
        # arrays/categories in SQLite instead of decoding every printing twice
        # in Python. Legacy cards without valid IDs retain the full resolver.
        rich = rows.with_entities(Card.dex_ids, Card.supertype,
            func.json_group_array(distinct(func.coalesce(func.nullif(Card.tcg_card_id, ''), Card.id)))).filter(
                func.json_type(Card.dex_ids) == 'array', func.json_array_length(Card.dex_ids) > 0
            ).group_by(Card.dex_ids, Card.supertype)
        invalid = set()
        for dex_ids, supertype, printing_ids in rich:
            if not is_pokemon_category(supertype, allow_missing=True):
                continue
            ids = normalize_dex_ids(dex_ids)
            if not ids:
                invalid.add(json.dumps(dex_ids, separators=(',', ':')))
                continue
            printings = json.loads(printing_ids)
            for dex_id in ids:
                available.setdefault(str(dex_id), set()).update(printings)
        if len(invalid) <= 500:
            missing = or_(func.json_type(Card.dex_ids).is_(None), func.json_type(Card.dex_ids) != 'array',
                          func.json_array_length(Card.dex_ids) == 0)
            if invalid:
                missing = or_(missing, func.json(Card.dex_ids).in_(invalid))
            rows = rows.filter(missing)
        else:
            available.clear()  # Malformed legacy imports use the original path.
    for tcg_card_id, card_id, name, dex_ids, stored_entry_ids, supertype in rows:
        keys = [str(value) for value in card_dex_ids(name=name, dex_ids=dex_ids, stored_entry_ids=stored_entry_ids, supertype=supertype)] if mode == "grouped" else card_pokedex_entry_ids(
            name=name,
            dex_ids=dex_ids,
            stored_entry_ids=stored_entry_ids,
            supertype=supertype,
            tcg_card_id=tcg_card_id,
        )
        for key in keys:
            available.setdefault(key, set()).add(tcg_card_id or card_id)
    return available


def _catalogue_for_mode(mode: str, available: dict[str, set[str]]) -> list[dict]:
    from services.pokedex_forms import base_entry, form_catalogue

    if mode == "grouped":
        return [dict(row) for row in load_pokedex()]
    catalogue = [base_entry(int(row["dex_id"])) for row in load_pokedex()]
    # Do not make completion impossible for game forms without physical cards.
    catalogue.extend(dict(row) for row in form_catalogue() if row["entry_id"] in available)
    return sorted(catalogue, key=lambda row: (int(row["dex_id"]), row.get("form", "base")))


def aggregate_pokedex(
    db: Session,
    user_id: int,
    *,
    language: str = "en",
    generation: int | None = None,
    region: str | None = None,
    status: str = "all",
    search: str | None = None,
    mode: str = "grouped",
    form_family: str = "all",
    _include_available_entry_ids: bool = False,
) -> dict:
    """Return grouped species or exact form entries with bulk ownership counts."""
    mode = "forms" if mode == "forms" else "grouped"
    available = available_pokedex_printings(
        db,
        user_id,
        language=language,
        mode=mode,
    )

    quantities = owned_card_quantities(db, user_id)
    owned_query = (
        db.query(
            Card.id, Card.name, Card.dex_ids,
            Card.pokedex_entry_ids, Card.supertype, Card.tcg_card_id,
        )
        .filter(
            Card.is_custom.is_(False),
            visible_card_filter(db, user_id, language),
        )
    )
    owned_ids = [card_id for card_id, quantity in quantities.items() if quantity > 0]
    # Ownership has already been aggregated. Fetch only those identities by
    # primary key instead of decoding every catalogue card a second time.
    owned_rows = (row for start in range(0, len(owned_ids), 800)
                  for row in owned_query.filter(Card.id.in_(owned_ids[start:start + 800])))
    owned: dict[str, int] = {}
    for card_id, name, dex_ids, stored_entry_ids, supertype, tcg_card_id in owned_rows:
        quantity = quantities.get(card_id, 0)
        if quantity <= 0:
            continue
        keys = [str(value) for value in card_dex_ids(name=name, dex_ids=dex_ids, stored_entry_ids=stored_entry_ids, supertype=supertype)] if mode == "grouped" else card_pokedex_entry_ids(
            name=name, dex_ids=dex_ids, stored_entry_ids=stored_entry_ids,
            supertype=supertype, tcg_card_id=tcg_card_id,
        )
        for key in keys:
            owned[key] = owned.get(key, 0) + max(int(quantity or 0), 0)

    preferences = load_preferences(db, user_id, language, mode) if language != "all" else {}
    chosen_cards = preferred_cards(db, user_id, language, preferences, with_variants=True)
    preference_payloads = {}
    # Inventory copy counts stay descriptive; only an explicit preferred-card
    # ownership mark completes this language/form goal.
    completed = set()
    for key, preference in preferences.items():
        card_id = preference.get("preferred_card_id")
        card = chosen_cards.get(card_id)
        if card and not card_matches_entry(card, key, mode):
            card = None
        if card_id:
            override = preference.get("owned")
            quantity = quantities.get(card_id, 0) if card else 0
            if card and isinstance(override, bool):
                quantity = 1 if override else 0
            if card and override is True:
                completed.add(key)
            owned[key] = quantity
            preference_payloads[key] = {
                "preferred_card_id": card_id,
                "preferred_card": card,
                "ownership_override": override if isinstance(override, bool) else None,
            }

    catalogue = _catalogue_for_mode(mode, available)
    scoped = [
        entry for entry in catalogue
        if (generation is None or int(entry["generation"]) == generation)
        and (region is None or entry["region"].casefold() == region.casefold())
        and (mode == "grouped" or form_family == "all" or entry.get("form_family") == form_family)
    ]
    scope_total = len(scoped)
    scope_owned = sum(1 for entry in scoped if str(entry.get("entry_id", entry["dex_id"])) in completed)

    entries = []
    for entry in scoped:
        key = str(entry.get("entry_id", entry["dex_id"]))
        owned_cards = owned.get(key, 0)
        is_owned = key in completed
        if status == "owned" and not is_owned:
            continue
        if status in {"missing", "missing_preferred"} and is_owned:
            continue
        if status == "missing_preferred" and not preference_payloads.get(key, {}).get("preferred_card"):
            continue
        if not _matches_search(entry, search):
            continue
        row = dict(entry)
        row.setdefault("entry_id", key)
        row.setdefault("form", "base")
        row.setdefault("form_family", "base")
        row.setdefault("display_number", f"#{int(entry['dex_id']):03d}")
        row.update(
            owned=is_owned,
            owned_cards=owned_cards,
            available_printings=len(available.get(key, set())),
            sprite_url=f"/api/pokedex/images/sprites/{key}.png",
            artwork_url=f"/api/pokedex/images/artwork/{key}.png",
            language=language,
            preferred_card_id=None,
            preferred_card=None,
            ownership_override=None,
        )
        row.update(preference_payloads.get(key, {}))
        entries.append(row)

    # Search and ownership filters run before pricing. Only preferred cards in
    # the response need full price serialization and image-override lookup.
    from services.catalogue_prices import pricing_for_session
    pricing_for_session(db).prepare([row['preferred_card'] for row in entries if row['preferred_card']])
    for row in entries:
        if row['preferred_card'] is not None:
            row['preferred_card'] = serialize_preferred_card(row['preferred_card'])
    annotate_image_overrides(db, [row['preferred_card'] for row in entries if row['preferred_card']])

    result = {
        "summary": {
            "generation": generation, "region": region, "mode": mode, "language": language,
            "form_family": form_family, "total": scope_total, "owned": scope_owned,
            "missing": scope_total - scope_owned, "visible": len(entries),
        },
        "entries": entries,
    }
    if _include_available_entry_ids:
        result["_available_entry_ids"] = set(available)
    return result


def species_detail(
    db: Session,
    user_id: int,
    entry_id: str | int,
    *,
    language: str = "en",
    mode: str | None = None,
) -> dict | None:
    from services.pokedex_forms import base_entry, forms_by_dex_id, get_entry

    entry = get_entry(entry_id)
    if not entry:
        return None
    key = entry["entry_id"]
    mode = mode if mode in {"grouped", "forms"} else (
        "grouped" if entry["form"] == "base" and ":" not in str(entry_id) else "forms"
    )
    aggregate = aggregate_pokedex(
        db,
        user_id,
        language=language,
        mode=mode,
        search=key,
        _include_available_entry_ids=True,
    )
    current = next((row for row in aggregate["entries"] if row["entry_id"] == key), None)
    if not current:
        current = {
            **entry, "owned": False, "owned_cards": 0, "available_printings": 0,
            "sprite_url": f"/api/pokedex/images/sprites/{key}.png",
            "artwork_url": f"/api/pokedex/images/artwork/{key}.png",
        }
    dex_id = int(entry["dex_id"])
    current["previous_entry_id"] = str(dex_id - 1) if dex_id > 1 else None
    current["next_entry_id"] = str(dex_id + 1) if dex_id < MAX_DEX_ID else None
    # Backward-compatible aliases for numeric clients.
    current["previous_dex_id"] = dex_id - 1 if dex_id > 1 else None
    current["next_dex_id"] = dex_id + 1 if dex_id < MAX_DEX_ID else None
    related = [base_entry(dex_id), *forms_by_dex_id().get(dex_id, ())]
    available_keys = aggregate["_available_entry_ids"]
    current["related_forms"] = [
        {
            "entry_id": row["entry_id"], "form": row["form"],
            "form_family": row["form_family"], "name_en": row["name_en"],
            "name_de": row["name_de"], "display_number": row["display_number"],
        }
        for row in related
        if row["form"] == "base" or row["entry_id"] in available_keys
    ]
    return current
