import math
import re
from functools import lru_cache
from typing import Optional, Dict, Any, List
from services import tcgcollector
from services.card_gameplay import playable_fingerprint
from services.card_categories import is_pokemon_category
from services.pokedex import load_pokedex
from services.pokedex_forms import classify_pokedex_entries
from services.text_search import strip_diacritics
from services.tcgdex_languages import (
    DEFAULT_TCGDEX_SYNC_LANGUAGES,
    is_supported_tcgdex_language,
    normalize_tcgdex_language,
    normalize_tcgdex_sync_languages,
    strip_lang_suffix as _strip_lang_suffix,
)
from services.digital_sets import is_digital_set_data
_NAME_SUFFIX_TOKENS = {"ex", "gx", "v", "vmax", "vstar", "break", "legend", "g", "gl", "c", "4", "fb", "m"}
_MEGA_FORM_TOKENS = {"x", "y", "z"}
_SPECIES_PREFIXES = {"alolan", "galarian", "hisuian", "paldean", "alola", "galar", "hisui", "paldea", "dark", "light", "shining", "radiant", "primal", "ancient"}


def _safe_int(val) -> int:
    """Safely convert a value to int for sorting."""
    try:
        return int(val)
    except (TypeError, ValueError):
        return 0


def _sort_number(val) -> tuple:
    """Sort localId values like '1', '10', 'TG01' — numeric prefix first."""
    if val is None:
        return (9999, 9999, "")
    s = str(val)
    digits = ""
    prefix = ""
    for i, ch in enumerate(s):
        if ch.isdigit():
            digits = s[i:]
            prefix = s[:i]
            break
    else:
        prefix = s
        digits = ""
    return (0 if not prefix else 1, _safe_int(digits), prefix)


def extract_prices(card_data: Dict) -> Dict[str, Optional[float]]:
    """Extract Cardmarket EUR and TCGPlayer USD prices from TCGdex card data."""
    prices = {
        # Cardmarket non-holo
        "price_market": None,
        "price_low": None,
        "price_mid": None,
        "price_high": None,
        "price_trend": None,
        "price_avg1": None,
        "price_avg7": None,
        "price_avg30": None,
        # Cardmarket holo
        "price_market_holo": None,
        "price_low_holo": None,
        "price_trend_holo": None,
        "price_avg1_holo": None,
        "price_avg7_holo": None,
        "price_avg30_holo": None,
        # TCGPlayer normal
        "price_tcg_normal_low": None,
        "price_tcg_normal_mid": None,
        "price_tcg_normal_high": None,
        "price_tcg_normal_market": None,
        # TCGPlayer reverse holofoil
        "price_tcg_reverse_low": None,
        "price_tcg_reverse_mid": None,
        "price_tcg_reverse_market": None,
        # TCGPlayer holofoil
        "price_tcg_holo_low": None,
        "price_tcg_holo_mid": None,
        "price_tcg_holo_market": None,
    }

    pricing = card_data.get("pricing") or {}

    # Cardmarket
    cardmarket = pricing.get("cardmarket") or {}
    if cardmarket:
        avg = cardmarket.get("avg")
        prices["price_market"] = avg
        prices["price_low"] = cardmarket.get("low")
        prices["price_mid"] = avg
        prices["price_high"] = cardmarket.get("avg30")
        prices["price_trend"] = cardmarket.get("trend")
        prices["price_avg1"] = cardmarket.get("avg1")
        prices["price_avg7"] = cardmarket.get("avg7")
        prices["price_avg30"] = cardmarket.get("avg30")
        # Holo prices
        prices["price_market_holo"] = cardmarket.get("avg-holo")
        prices["price_low_holo"] = cardmarket.get("low-holo")
        prices["price_trend_holo"] = cardmarket.get("trend-holo")
        prices["price_avg1_holo"] = cardmarket.get("avg1-holo")
        prices["price_avg7_holo"] = cardmarket.get("avg7-holo")
        prices["price_avg30_holo"] = cardmarket.get("avg30-holo")

    # TCGPlayer
    tcgplayer = pricing.get("tcgplayer") or {}
    if tcgplayer:
        normal = tcgplayer.get("normal") or {}
        if normal:
            prices["price_tcg_normal_low"] = normal.get("lowPrice")
            prices["price_tcg_normal_mid"] = normal.get("midPrice")
            prices["price_tcg_normal_high"] = normal.get("highPrice")
            prices["price_tcg_normal_market"] = normal.get("marketPrice")
        reverse = tcgplayer.get("reverse-holofoil") or {}
        if reverse:
            prices["price_tcg_reverse_low"] = reverse.get("lowPrice")
            prices["price_tcg_reverse_mid"] = reverse.get("midPrice")
            prices["price_tcg_reverse_market"] = reverse.get("marketPrice")
        holo = tcgplayer.get("holofoil") or {}
        if holo:
            prices["price_tcg_holo_low"] = holo.get("lowPrice")
            prices["price_tcg_holo_mid"] = holo.get("midPrice")
            prices["price_tcg_holo_market"] = holo.get("marketPrice")

    return prices


def search_cards(
    name: Optional[str] = None,
    set_id: Optional[str] = None,
    type_filter: Optional[str] = None,
    rarity: Optional[str] = None,
    artist: Optional[str] = None,
    hp_min: Optional[int] = None,
    hp_max: Optional[int] = None,
    sort_by: Optional[str] = None,
    sort_order: Optional[str] = "asc",
    page: int = 1,
    page_size: int = 20,
    local_id: Optional[str] = None,
    lang: str = "en",
) -> Dict[str, Any]:
    """Search a Collector region or a particular set."""
    all_cards = (get_set_cards(set_id, lang).get("cards", []) if set_id else tcgcollector.search(name, lang))
    if name and set_id:
        all_cards = [card for card in all_cards if name.casefold() in card["name"].casefold()]
    if rarity:
        all_cards = [card for card in all_cards if (card.get("rarity") or "").casefold() == rarity.casefold()]
    if local_id:
        all_cards = [card for card in all_cards if card.get("localId") == local_id]
    if type_filter:
        all_cards = [card for card in all_cards if type_filter in (card.get("types") or [])]
    if artist:
        artist_lower = artist.lower()
        all_cards = [c for c in all_cards if artist_lower in (c.get("illustrator") or "").lower()]
    if hp_min is not None:
        all_cards = [c for c in all_cards if c.get("hp") is not None and _safe_int(c.get("hp")) >= hp_min]
    if hp_max is not None:
        all_cards = [c for c in all_cards if c.get("hp") is not None and _safe_int(c.get("hp")) <= hp_max]

    # Sorting
    if sort_by:
        reverse = (sort_order or "asc") == "desc"
        if sort_by == "name":
            all_cards.sort(key=lambda c: (c.get("name") or "").lower(), reverse=reverse)
        elif sort_by == "number":
            all_cards.sort(key=lambda c: _sort_number(c.get("localId")), reverse=reverse)
        elif sort_by == "rarity":
            all_cards.sort(key=lambda c: (c.get("rarity") or "").lower(), reverse=reverse)

    total_count = len(all_cards)
    start = (page - 1) * page_size
    end = start + page_size
    page_cards = all_cards[start:end]

    return {
        "data": [{**card, "number": card.get("localId")} for card in page_cards],
        "totalCount": total_count,
    }


def get_card(card_id: str, lang: str = "en") -> Optional[Dict]:
    return tcgcollector.card_detail(card_id, lang, prices=False)


def get_all_sets(languages: Optional[List[str]] = None, *, include_digital: bool = False) -> List[Dict]:
    """Return one row per Collector set in the configured regions."""
    normalized_csv = normalize_tcgdex_sync_languages(languages or DEFAULT_TCGDEX_SYNC_LANGUAGES)
    requested_languages = normalized_csv.split(",") if normalized_csv else list(DEFAULT_TCGDEX_SYNC_LANGUAGES)

    if not set(requested_languages).intersection(tcgcollector.REGIONS):
        raise ValueError(tcgcollector.SYNC_LANGUAGE_HELP)
    return [entry for lang in requested_languages for entry in tcgcollector.sets_for(lang).values()]


def get_set_detail(set_id: str, lang: str = "en") -> Optional[Dict]:
    return tcgcollector.sets_for(lang).get(set_id) if set_id.startswith("tcgc") else None


def get_set_cards(set_id: str, lang: str = "en") -> Dict:
    return tcgcollector.set_cards(set_id, lang)


def strip_lang_suffix(card_db_id: str) -> tuple:
    """Return (tcg_card_id, lang) from a composite DB card ID like 'sv1-1_de'."""
    return _strip_lang_suffix(card_db_id)


def extract_dex_ids(card_data: Dict) -> list[int] | None:
    """Normalize TCGdex ``dexId`` into a unique list of positive integers."""
    raw = card_data.get("dexId")
    if raw is None:
        raw = card_data.get("dex_ids")
    if raw is None:
        return None
    if not isinstance(raw, list):
        raw = [raw]
    result: list[int] = []
    for value in raw:
        try:
            dex_id = int(value)
        except (TypeError, ValueError):
            continue
        if dex_id > 0 and dex_id not in result:
            result.append(dex_id)
    return result or None


def _normalized_species_name(value: str | None) -> str:
    normalized = strip_diacritics(value)
    normalized = normalized.replace("♀", " f ").replace("♂", " m ")
    normalized = re.sub(r"[^a-z0-9]+", " ", normalized)
    return " ".join(normalized.split())


@lru_cache(maxsize=1)
def _pokedex_name_index() -> dict[str, int]:
    result: dict[str, int] = {}
    for entry in load_pokedex():
        dex_id = int(entry["dex_id"])
        for key in ("name_en", "name_de"):
            name = _normalized_species_name(entry.get(key))
            if name:
                result.setdefault(name, dex_id)
    # Collector uses English form/promo titles in all regional catalogues.
    # These closed aliases resolve brief imports without guessing from arbitrary
    # name substrings (which would also match many Trainer cards).
    form_titles = {
        351: ("Sunny Form", "Rainy Form", "Snowy Form", "Sunny", "Rainy", "Snowy"),
        386: ("Normal Forme", "Attack Forme", "Defense Forme", "Speed Forme"),
        479: ("Heat", "Wash", "Frost", "Fan", "Mow"),
        483: ("Origin Forme",), 484: ("Origin Forme",),
        487: ("Origin Forme", "Altered Forme"), 492: ("Sky Forme", "Land Forme"),
        555: ("Zen Mode", "Standard Mode"),
        641: ("Therian Forme", "Incarnate Forme"), 642: ("Therian Forme", "Incarnate Forme"),
        645: ("Therian Forme", "Incarnate Forme"), 646: ("Black", "White"),
        648: ("Aria Forme", "Pirouette Forme"), 718: ("10% Forme", "50% Forme", "Complete Forme"),
        720: ("Unbound", "Confined"), 741: ("Baile Style", "Pom-Pom Style", "Pa'u Style", "Sensu Style"),
        745: ("Midday Form", "Midnight Form", "Dusk Form"), 746: ("Solo Form", "School Form"),
        774: ("Meteor Form", "Core Form"), 800: ("Dusk Mane", "Dawn Wings", "Ultra"),
        849: ("Amped Form", "Low Key Form"), 892: ("Single Strike", "Rapid Strike"),
        898: ("Ice Rider", "Shadow Rider"),
        905: ("Therian Forme", "Incarnate Forme"), 964: ("Zero Form", "Hero Form"),
        1017: ("Teal Mask", "Wellspring Mask", "Hearthflame Mask", "Cornerstone Mask"),
        1024: ("Terastal", "Stellar"),
    }
    catalogue = {int(row["dex_id"]): row for row in load_pokedex()}
    for dex_id, titles in form_titles.items():
        base = catalogue[dex_id]["name_en"]
        for title in titles:
            for name in (f"{title} {base}", f"{base} {title}"):
                result[_normalized_species_name(name)] = dex_id
    for dex_id, names in {
        25: ("Surfing Pikachu", "Flying Pikachu", "Captain Pikachu", "Poncho-wearing Pikachu", "Pretend Boss Pikachu", "Pikachu Libre",
             "Detective Pikachu", "Special Delivery Pikachu", "Pikachu on the Ball", "Pokémon RUN Pikachu"),
        6: ("Special Delivery Charizard",), 133: ("Eevee on the Ball",),
        137: ("Cool Porygon",), 143: ("Hungry Snorlax",),
        172: ("Spiky-eared Pichu",), 249: ("Shadow Lugia",),
        201: tuple(f"Unown [{letter}]" for letter in "ABCDEFGHIJKLMNOPQRSTUVWXYZ"),
        399: ("Special Delivery Bidoof",), 810: ("Grookey on the Ball",),
        813: ("Scorbunny on the Ball",), 816: ("Sobble on the Ball",),
    }.items():
        for name in names:
            result[_normalized_species_name(name)] = dex_id
    return result


def _species_name_candidates(card_name: str | None) -> list[str]:
    # Owner names are explicit possessives, not arbitrary name substrings.
    card_name = re.split(r"['’]s\s+", str(card_name or ""), flags=re.IGNORECASE)[-1]
    normalized = _normalized_species_name(card_name)
    if not normalized:
        return []

    candidates = [normalized]
    tokens = normalized.split()
    while tokens and tokens[0] in _SPECIES_PREFIXES:
        tokens = tokens[1:]
        candidates.append(" ".join(tokens))
    if len(tokens) >= 2 and tokens[-2:] == ["lv", "x"]:
        tokens = tokens[:-2]
        candidates.append(" ".join(tokens))
    if len(tokens) >= 2 and tokens[-2:] == ["v", "union"]:
        tokens = tokens[:-2]
        candidates.append(" ".join(tokens))
    had_mega_prefix = bool(tokens and tokens[0] in {"mega", "m"})
    if had_mega_prefix:
        tokens = tokens[1:]
        if tokens:
            candidates.append(" ".join(tokens))
    if tokens and tokens[-1] in _NAME_SUFFIX_TOKENS:
        tokens = tokens[:-1]
        if tokens:
            candidates.append(" ".join(tokens))
    if had_mega_prefix and tokens and tokens[-1] in _MEGA_FORM_TOKENS:
        tokens = tokens[:-1]
        if tokens:
            candidates.append(" ".join(tokens))

    result = []
    for candidate in candidates:
        if candidate and candidate not in result:
            result.append(candidate)
    return result


def infer_dex_ids_from_name(card_data: Dict) -> list[int] | None:
    """Infer base species when full TCGdex Pokémon details omit ``dexId``."""
    if not is_pokemon_category(card_data.get("category")):
        return None

    name_index = _pokedex_name_index()
    result = []
    for segment in re.split(r"\s*[&+/]\s*|\s+(?:and|und)\s+", str(card_data.get("name") or ""), flags=re.IGNORECASE):
        for candidate in _species_name_candidates(segment):
            dex_id = name_index.get(candidate)
            if dex_id:
                if dex_id not in result:
                    result.append(dex_id)
                break
    return result or None


def _product_id(value) -> int | None:
    if isinstance(value, bool) or value is None:
        return None
    if isinstance(value, dict):
        for key in ("idProduct", "productId", "product_id", "id"):
            if key in value:
                return _product_id(value.get(key))
        return None
    try:
        product_id = int(value)
    except (TypeError, ValueError):
        return None
    return product_id if product_id > 0 else None


def extract_cardmarket_products(card_data: Dict) -> list[dict] | None:
    """Return variant-aware Cardmarket product mappings from TCGdex data.

    TCGdex historically represented ``variants`` as a boolean object and now
    also exposes richer variant entries in its source data. This parser accepts
    both without treating Cardmarket price values as product identifiers.
    """
    products: list[dict] = []

    def add(product, variant=None, foil=None):
        product_id = _product_id(product)
        if not product_id:
            return
        row = {
            "variant": str(variant) if variant not in (None, "") else None,
            "foil": str(foil) if foil not in (None, "") else None,
            "product_id": product_id,
        }
        if row not in products:
            products.append(row)

    variants = card_data.get("variants")
    if isinstance(variants, list):
        for entry in variants:
            if not isinstance(entry, dict):
                continue
            third_party = entry.get("thirdParty") or entry.get("third_party") or {}
            add(
                third_party.get("cardmarket") if isinstance(third_party, dict) else None,
                entry.get("type") or entry.get("variant") or entry.get("name"),
                entry.get("foil") or entry.get("finish"),
            )
    elif isinstance(variants, dict):
        # Some database exports use variant-name keys with nested metadata.
        for variant_name, entry in variants.items():
            if not isinstance(entry, dict):
                continue
            third_party = entry.get("thirdParty") or entry.get("third_party") or {}
            add(
                third_party.get("cardmarket") if isinstance(third_party, dict) else None,
                entry.get("type") or variant_name,
                entry.get("foil") or entry.get("finish"),
            )

    third_party = card_data.get("thirdParty") or card_data.get("third_party") or {}
    if isinstance(third_party, dict):
        value = third_party.get("cardmarket")
        if isinstance(value, list):
            for entry in value:
                if isinstance(entry, dict):
                    add(entry, entry.get("type") or entry.get("variant"), entry.get("foil"))
                else:
                    add(entry)
        else:
            add(value)

    # Forward-compatible support if the public API adds the catalogue ID to
    # the pricing object alongside prices.
    pricing = card_data.get("pricing") or {}
    cardmarket = pricing.get("cardmarket") if isinstance(pricing, dict) else None
    if isinstance(cardmarket, dict):
        add(cardmarket.get("idProduct") or cardmarket.get("productId"))

    products.sort(key=lambda row: (row["product_id"], row.get("variant") or "", row.get("foil") or ""))
    return products or None


def parse_card_for_db(card_data: Dict, default_set_id: Optional[str] = None, lang: Optional[str] = None) -> Dict:
    """Parse TCGdex card data into database-ready format.

    ID scheme: "{tcgdex_id}_{lang}", e.g. "sv1-1_de"
    tcg_card_id: original TCGdex ID, e.g. "sv1-1"
    Custom cards are NOT handled here (they set their own IDs).

    Works with both brief card data (id/localId/name/image) returned by /cards
    and full card detail returned by /cards/{id}.

    lang: optional TCGdex language tag to store on the card record.
          Defaults to "en" if not provided or unsupported.
    """
    prices = extract_prices(card_data)
    set_data = card_data.get("set") or {}
    set_id = set_data.get("id") or default_set_id
    image = card_data.get("image", "")

    # hp may be int in TCGdex; DB stores String
    hp_raw = card_data.get("hp")
    hp = str(hp_raw) if hp_raw is not None else None

    card_lang = normalize_tcgdex_language(card_data.get("_lang") or lang or "en")
    if not is_supported_tcgdex_language(card_lang):
        card_lang = "en"
    tcgdex_id = card_data.get("id", "")
    db_id = f"{tcgdex_id}_{card_lang}"

    raw_variants = card_data.get("variants") or {}
    variants = raw_variants if isinstance(raw_variants, dict) else {}
    variant_types = {
        str(entry.get("type") or "").replace("_", "").replace("-", "").lower()
        for entry in raw_variants
        if isinstance(raw_variants, list) and isinstance(entry, dict)
    }
    pricing = card_data.get("pricing") or {}
    tcgplayer = pricing.get("tcgplayer") if isinstance(pricing, dict) else {}
    tcgplayer = tcgplayer if isinstance(tcgplayer, dict) else {}

    def available_variant(flag_name: str, list_name: str, price_name: str):
        """Union TCGdex variant flags with contradictory TCGplayer evidence."""
        flag = variants.get(flag_name) if variants else (list_name in variant_types or None)
        price_row = tcgplayer.get(price_name)
        def is_positive_price(value):
            if isinstance(value, bool):
                return False
            try:
                numeric_value = float(value)
            except (TypeError, ValueError):
                return False
            return math.isfinite(numeric_value) and numeric_value > 0

        positive_price = (
            any(is_positive_price(value) for value in price_row.values())
            if isinstance(price_row, dict)
            else False
        )
        if positive_price:
            return True
        return flag

    is_full_detail = "category" in card_data
    source_category = " ".join(str(card_data.get("category") or "").split()).rstrip(",").strip()
    pokemon_category = is_pokemon_category(source_category)
    dex_ids = extract_dex_ids(card_data)
    if dex_ids is None and is_full_detail:
        dex_ids = infer_dex_ids_from_name(card_data)
    cardmarket_products = extract_cardmarket_products(card_data)
    # NULL means a brief set-list row still needs enrichment. An empty list
    # means a full TCGdex card response was checked and no mapping exists.
    if is_full_detail and dex_ids is None:
        dex_ids = []
    pokedex_entry_ids = None
    if is_full_detail:
        pokedex_entry_ids = classify_pokedex_entries(
            card_data.get("name"),
            dex_ids,
            tcg_card_id=tcgdex_id,
            is_pokemon=pokemon_category,
        )
    if is_full_detail and cardmarket_products is None:
        cardmarket_products = []
    retreat_raw = card_data.get("retreat")
    try:
        retreat = int(retreat_raw) if retreat_raw is not None else None
    except (TypeError, ValueError):
        retreat = None

    subtypes = card_data.get("subtypes")
    if subtypes is None:
        subtypes = [
            value
            for value in (
                card_data.get("trainerType"),
                card_data.get("energyType"),
                card_data.get("stage"),
                card_data.get("suffix"),
            )
            if value
        ] or None
    if pokemon_category and source_category.casefold() not in {"pokemon", "pokémon"}:
        subtypes = list(subtypes or [])
        subtype = "SP" if source_category.casefold() in {"pokemon sp", "pokémon sp"} else source_category
        if subtype not in subtypes:
            subtypes.append(subtype)

    return {
        "id": db_id,
        "tcg_card_id": tcgdex_id,
        "name": card_data.get("name", ""),
        "set_id": set_id,
        "number": card_data.get("localId"),
        "rarity": card_data.get("rarity"),
        "types": card_data.get("types"),
        "supertype": "Pokemon" if pokemon_category else card_data.get("category"),
        "subtypes": subtypes,
        "hp": hp,
        "artist": card_data.get("illustrator"),
        "images_small": card_data.get("images_small") or (f"{image}/low.webp" if image else None),
        "images_large": card_data.get("images_large") or (f"{image}/high.webp" if image else None),
        "image_source_lang": None,
        "data_source_lang": None,
        "is_digital": is_digital_set_data(set_data),
        "lang": card_lang,
        "stage": card_data.get("stage"),
        "evolve_from": card_data.get("evolveFrom"),
        "suffix": card_data.get("suffix"),
        "trainer_type": card_data.get("trainerType"),
        "energy_type": card_data.get("energyType"),
        "card_effect": card_data.get("effect"),
        "regulation_mark": card_data.get("regulationMark"),
        "attacks": card_data.get("attacks"),
        "abilities": card_data.get("abilities"),
        "weaknesses": card_data.get("weaknesses"),
        "resistances": card_data.get("resistances"),
        "dex_ids": dex_ids,
        "pokedex_entry_ids": pokedex_entry_ids,
        "cardmarket_products": cardmarket_products,
        "retreat": retreat,
        "playable_fingerprint": playable_fingerprint(card_data),
        "variants_normal": available_variant("normal", "normal", "normal"),
        "variants_reverse": available_variant("reverse", "reverse", "reverse-holofoil"),
        "variants_holo": available_variant("holo", "holo", "holofoil"),
        "variants_first_edition": variants.get("firstEdition") if variants else ("firstedition" in variant_types or None),
        "variants_flags": {key: value for key, value in variants.items() if isinstance(value, bool)} if variants else None,
        "variants_detailed": card_data.get("variants_detailed") if isinstance(card_data.get("variants_detailed"), list) else raw_variants if isinstance(raw_variants, list) else None,
        "price_source_lang": None,
        **prices,
    }


def parse_set_for_db(set_data: Dict) -> Dict:
    """Parse TCGdex set data into database-ready format.

    Accepts both brief set data (from /sets list) and full set detail (from /sets/{id}).

    When set_data contains "_db_key" (from get_all_sets), the composite key is used as
    the DB primary key and the original TCGdex ID is stored in "tcg_set_id".
    """
    # Series name: prefer enriched _series_name, fall back to embedded serie object
    serie = set_data.get("serie") or {}
    series_name = (
        set_data.get("_series_name")
        or (serie.get("name") if isinstance(serie, dict) else None)
    )

    card_count = set_data.get("cardCount") or {}

    # Abbreviation: from full set detail only
    abbreviation_obj = set_data.get("abbreviation") or {}
    abbreviation = (
        abbreviation_obj.get("official")
        if isinstance(abbreviation_obj, dict)
        else None
    )

    original_id = set_data["id"]
    db_key = set_data.get("_db_key") or original_id  # composite key if available

    return {
        "id": db_key,
        "tcg_set_id": original_id,
        "name": set_data.get("name", ""),
        "series": series_name,
        "release_date": set_data.get("releaseDate"),
        "total": card_count.get("total", 0),
        "printed_total": card_count.get("official", 0),
        "images_symbol": f"{set_data.get('symbol')}.webp" if set_data.get("symbol") else None,
        "images_logo": set_data.get("images_logo") or (f"{set_data.get('logo')}.webp" if set_data.get("logo") else None),
        "abbreviation": abbreviation,
        "is_digital": is_digital_set_data(set_data),
    }
