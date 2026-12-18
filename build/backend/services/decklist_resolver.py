"""Fast, read-only PTCGL / Limitless text decklist parser and public-catalogue matcher for proxy generation."""

import re
import unicodedata
from sqlalchemy import func, or_

from models import Card, CardVariant, Set
from services import shopping_cart as cart
from services.card_image_overrides import annotate_image_overrides
from services.catalogue_ordering import order_cards_by_release
from services.checklists import confirmed_variant_definitions

MAX_DECKLIST_LINES = 200
MAX_DECKLIST_CHARS = 20_000

# Common official PTCGL / PTCGO set abbreviations mapped to candidate TCGdex IDs and canonical English set names.
# In addition to this fallback table, Set.abbreviation is always matched dynamically from the database.
PTCGL_SET_CODE_INFO: dict[str, tuple[tuple[str, ...], tuple[str, ...]]] = {
    # Scarlet & Violet era
    'SVI': (('sv01', 'sv1'), ('Scarlet & Violet', 'Scarlet & Violet Base Set')),
    'PAL': (('sv02', 'sv2'), ('Paldea Evolved',)),
    'OBF': (('sv03', 'sv3'), ('Obsidian Flames',)),
    'MEW': (('sv03.5', 'sv3.5'), ('151', 'Scarlet & Violet 151', 'Scarlet & Violet—151')),
    'PAR': (('sv04', 'sv4'), ('Paradox Rift',)),
    'PAF': (('sv04.5', 'sv4.5'), ('Paldean Fates',)),
    'TEF': (('sv05', 'sv5'), ('Temporal Forces',)),
    'TWM': (('sv06', 'sv6'), ('Twilight Masquerade',)),
    'SFA': (('sv06.5', 'sv6.5'), ('Shrouded Fable',)),
    'SCR': (('sv07', 'sv7'), ('Stellar Crown',)),
    'SSP': (('sv08', 'sv8'), ('Surging Sparks',)),
    'PRE': (('sv08.5', 'sv8.5'), ('Prismatic Evolutions',)),
    'JTG': (('sv09', 'sv9'), ('Journey Together',)),
    'DRI': (('sv10', 'sv10'), ('Destined Rivals',)),
    'BLK': (('sv10.5b',), ('Black Bolt',)),
    'WHT': (('sv10.5w',), ('White Flare',)),
    'SVP': (('svp',), ('SVP Black Star Promos', 'Scarlet & Violet Black Star Promos', 'SV Black Star Promos')),
    'SVE': (('sve',), ('Scarlet & Violet Energies', 'SVE', 'Basic Energy')),
    # Mega Evolution era
    'MEG': (('me01', 'me1'), ('Mega Evolution',)),
    # Sword & Shield era
    'SSH': (('swsh1',), ('Sword & Shield',)),
    'RCL': (('swsh2',), ('Rebel Clash',)),
    'DAA': (('swsh3',), ('Darkness Ablaze',)),
    'CPA': (('swsh3.5',), ("Champion's Path",)),
    'VIV': (('swsh4',), ('Vivid Voltage',)),
    'SHF': (('swsh4.5',), ('Shining Fates',)),
    'BST': (('swsh5',), ('Battle Styles',)),
    'CRE': (('swsh6',), ('Chilling Reign',)),
    'EVS': (('swsh7',), ('Evolving Skies',)),
    'CEL': (('cel25',), ('Celebrations',)),
    'FST': (('swsh8',), ('Fusion Strike',)),
    'BRS': (('swsh9',), ('Brilliant Stars',)),
    'ASR': (('swsh10',), ('Astral Radiance',)),
    'PGO': (('swsh10.5',), ('Pokémon GO', 'Pokemon GO')),
    'LOR': (('swsh11',), ('Lost Origin',)),
    'SIT': (('swsh12',), ('Silver Tempest',)),
    'CRZ': (('swsh12.5',), ('Crown Zenith',)),
    'SWSHP': (('swshp',), ('SWSH Black Star Promos',)),
    # Sun & Moon era
    'SUM': (('sm1',), ('Sun & Moon',)),
    'GRI': (('sm2',), ('Guardians Rising',)),
    'BUS': (('sm3',), ('Burning Shadows',)),
    'SLG': (('sm3.5',), ('Shining Legends',)),
    'CIN': (('sm4',), ('Crimson Invasion',)),
    'UPR': (('sm5',), ('Ultra Prism',)),
    'FLI': (('sm6',), ('Forbidden Light',)),
    'CES': (('sm7',), ('Celestial Storm',)),
    'DRM': (('sm7.5',), ('Dragon Majesty',)),
    'LOT': (('sm8',), ('Lost Thunder',)),
    'TEU': (('sm9',), ('Team Up',)),
    'DET': (('det1',), ('Detective Pikachu',)),
    'UNB': (('sm10',), ('Unbroken Bonds',)),
    'UNM': (('sm11',), ('Unified Minds',)),
    'HIF': (('sm115',), ('Hidden Fates',)),
    'CEC': (('sm12',), ('Cosmic Eclipse',)),
    'SMP': (('smp',), ('SM Black Star Promos',)),
    # Classic / XY / Base
    'XY': (('xy1',), ('XY',)),
    'FLF': (('xy2',), ('Flashfire',)),
    'FFI': (('xy3',), ('Furious Fists',)),
    'PHF': (('xy4',), ('Phantom Forces',)),
    'PRC': (('xy5',), ('Primal Clash',)),
    'ROS': (('xy6',), ('Roaring Skies',)),
    'AOR': (('xy7',), ('Ancient Origins',)),
    'BKT': (('xy8',), ('BREAKthrough',)),
    'BKP': (('xy9',), ('BREAKpoint',)),
    'GEN': (('g1',), ('Generations',)),
    'FCO': (('xy10',), ('Fates Collide',)),
    'STS': (('xy11',), ('Steam Siege',)),
    'EVO': (('xy12',), ('Evolutions',)),
    'BS': (('base1',), ('Base Set',)),
    'JU': (('base2',), ('Jungle',)),
    'FO': (('base3',), ('Fossil',)),
    'TR': (('base5',), ('Team Rocket',)),
}

# Kept for backwards compatibility with any caller importing PTCGL_SET_CODE_MAP
PTCGL_SET_CODE_MAP: dict[str, str] = {code: ids[0] for code, (ids, _names) in PTCGL_SET_CODE_INFO.items()}

_SECTION_HEADER_RE = re.compile(
    r'^(?:pok[eé]mon|trainer|trainers|energy|energies|total(?:\s+cards)?|deck|main\s*deck|sideboard)\s*(?::\s*\d*|\(\d+\))?$',
    re.IGNORECASE,
)
_LINE_QTY_RE = re.compile(r'^(?P<qty>\d{1,2})\s*[xX×]?\s+(?P<rest>.+)$')
# Matches trailing set code + card number, e.g.:
#   "Charmander OBF 026" | "Vulpix (OBF 028)" | "Iono PAL 185/193" | "Boss's Orders PAL 172 PH"
_SET_NUM_TAIL_RE = re.compile(
    r'^(?P<name>.+?)\s+\(?(?P<set>[A-Za-z][A-Za-z0-9.-]{1,10})\s+(?P<num>[A-Za-z]{0,4}\d+[A-Za-z]?)(?:/\d+)?\)?(?:\s+(?:PH|RH|H|F|REV|HOLO))?$',
    re.IGNORECASE,
)
_VARIANT_BRACKET_RE = re.compile(r'\s*\[(?P<variant>[^\]]{1,80})\]\s*$')
_ENERGY_BRACES_RE = re.compile(r'\{([A-Za-z])\}')
_ENERGY_SYMBOL_NAMES = {
    'g': 'Grass',
    'r': 'Fire',
    'w': 'Water',
    'l': 'Lightning',
    'p': 'Psychic',
    'f': 'Fighting',
    'd': 'Darkness',
    'm': 'Metal',
    'c': 'Colorless',
    'y': 'Fairy',
    'n': 'Dragon',
}


def _norm_text(value: str | None) -> str:
    text = unicodedata.normalize('NFKD', value or '')
    text = ''.join(ch for ch in text if not unicodedata.combining(ch))
    text = re.sub(r"['’`]", '', text)
    text = re.sub(r'[^a-zA-Z0-9]+', ' ', text).strip().lower()
    return text


def _norm_number(value: str | None) -> str:
    raw = str(value or '').split('/')[0].strip().lstrip('#').upper()
    if raw.isdigit():
        return str(int(raw))
    m = re.fullmatch(r'([A-Z]+)(0*)(\d+[A-Z]?)', raw)
    if m:
        return f'{m.group(1)}{int(m.group(3)) if m.group(3).isdigit() else m.group(3)}'
    return raw


def _number_variants(value: str | None) -> set[str]:
    """Generate likely DB string representations of a collector number (e.g. '025' -> {'25', '025', '0025'})."""
    if not value:
        return set()
    raw = str(value).split('/')[0].strip().lstrip('#')
    norm = _norm_number(raw)
    out = {raw, norm}
    if norm.isdigit():
        n = int(norm)
        out.add(str(n))
        out.add(f'{n:02d}')
        out.add(f'{n:03d}')
    return {v for v in out if v}


def _expand_energy_name(name: str) -> str:
    def repl(match):
        return _ENERGY_SYMBOL_NAMES.get(match.group(1).lower(), match.group(1))
    return _ENERGY_BRACES_RE.sub(repl, name).strip()


def _names_compatible(card_name: str | None, wanted_name: str | None) -> bool:
    """Return True if a catalogue card's name matches the requested decklist card name."""
    c_norm = _norm_text(card_name)
    w_norm = _norm_text(wanted_name)
    if not c_norm or not w_norm:
        return False
    if c_norm == w_norm:
        return True
    # Handle "Basic Fire Energy" <-> "Fire Energy" and "Boss's Orders" <-> "Boss's Orders (Ghetsis)"
    if w_norm.startswith('basic ') and c_norm == w_norm[6:]:
        return True
    if c_norm.startswith('basic ') and w_norm == c_norm[6:]:
        return True
    c_tokens = c_norm.split()
    w_tokens = w_norm.split()
    if len(w_tokens) >= 2 and c_norm.startswith(w_norm + ' '):
        return True
    if len(c_tokens) >= 2 and w_norm.startswith(c_norm + ' '):
        return True
    return False


def _numeric_distance(num_a: str | None, num_b: str | None) -> int:
    a = _norm_number(num_a)
    b = _norm_number(num_b)
    if a.isdigit() and b.isdigit():
        return abs(int(a) - int(b))
    return 0 if a == b else 10_000


def parse_decklist_lines(raw_text: str) -> list[dict]:
    """Parse PTCGL / Limitless text lines into structured card requests."""
    if not raw_text:
        return []
    if len(raw_text) > MAX_DECKLIST_CHARS:
        raise ValueError(f'Decklist exceeds maximum length of {MAX_DECKLIST_CHARS} characters')

    parsed = []
    for line_no, raw_line in enumerate(raw_text.splitlines(), start=1):
        line = raw_line.strip()
        if not line or line.startswith('#') or line.startswith('//') or line.startswith('*'):
            continue
        if _SECTION_HEADER_RE.match(line):
            continue
        if len(parsed) >= MAX_DECKLIST_LINES:
            raise ValueError(f'Decklist supports up to {MAX_DECKLIST_LINES} card lines at once')

        qty_match = _LINE_QTY_RE.match(line)
        if not qty_match:
            parsed.append({
                'line': line_no,
                'raw': line,
                'quantity': 1,
                'name': _expand_energy_name(line),
                'set_code': None,
                'number': None,
                'valid_syntax': False,
            })
            continue

        qty = max(1, min(99, int(qty_match.group('qty'))))
        rest = qty_match.group('rest').strip()
        requested_variant = None
        var_match = _VARIANT_BRACKET_RE.search(rest)
        if var_match:
            requested_variant = var_match.group('variant').strip() or None
            rest = rest[:var_match.start()].strip()
        tail_match = _SET_NUM_TAIL_RE.match(rest)
        if tail_match:
            name = _expand_energy_name(tail_match.group('name').strip())
            set_code = tail_match.group('set').strip().upper()
            number = tail_match.group('num').strip()
        else:
            name = _expand_energy_name(rest)
            set_code = None
            number = None

        parsed.append({
            'line': line_no,
            'raw': line,
            'quantity': qty,
            'name': name,
            'set_code': set_code,
            'number': number,
            'variant': requested_variant,
            'valid_syntax': True,
        })
    return parsed


def _build_set_index(db, norm_lang: str):
    """Load the small Set table once and index by abbreviation, tcg_set_id, id, and normalized name."""
    query = db.query(
        Set.id,
        Set.tcg_set_id,
        Set.name,
        Set.abbreviation,
        Set.release_date,
        Set.printed_total,
        Set.lang,
    )
    if norm_lang != 'all':
        query = query.filter(Set.lang == norm_lang)
    rows = query.all()

    set_meta_by_key: dict[tuple[str, str], dict] = {}
    set_meta_by_id: dict[str, dict] = {}
    by_abbr: dict[str, list[dict]] = {}
    by_tcg_id: dict[str, list[dict]] = {}
    by_norm_name: dict[str, list[dict]] = {}

    for row in rows:
        card_set_id = (row.tcg_set_id or row.id or '').strip()
        if not card_set_id:
            continue
        meta = {
            'id': row.id,
            'tcg_set_id': card_set_id,
            'name': row.name,
            'abbreviation': (row.abbreviation or '').strip().upper() or None,
            'release_date': str(row.release_date or ''),
            'printed_total': row.printed_total,
            'lang': (row.lang or 'en').strip().lower(),
        }
        set_meta_by_key[(card_set_id.lower(), meta['lang'])] = meta
        set_meta_by_id.setdefault(card_set_id.lower(), meta)
        if meta['abbreviation']:
            by_abbr.setdefault(meta['abbreviation'], []).append(meta)
        by_tcg_id.setdefault(card_set_id.lower(), []).append(meta)
        if row.id:
            by_tcg_id.setdefault(row.id.strip().lower(), []).append(meta)
        norm_name = _norm_text(row.name)
        if norm_name:
            by_norm_name.setdefault(norm_name, []).append(meta)

    def resolve_code(code: str) -> list[dict]:
        upper = (code or '').strip().upper()
        lower = upper.lower()
        if not upper:
            return []
        found: list[dict] = []
        seen: set[str] = set()

        def _add(metas: list[dict]):
            for m in metas:
                key = m['tcg_set_id'].lower()
                if key not in seen:
                    seen.add(key)
                    found.append(m)

        # 1. Exact DB abbreviation match (works automatically for TCGCollector & TCGdex sets)
        _add(by_abbr.get(upper, []))
        # 2. Direct tcg_set_id / Set.id match
        _add(by_tcg_id.get(lower, []))
        # 3. Canonical PTCGL mapping (candidate IDs + canonical English set names)
        info = PTCGL_SET_CODE_INFO.get(upper)
        if info:
            cand_ids, cand_names = info
            for cid in cand_ids:
                _add(by_tcg_id.get(cid.lower(), []))
            for cname in cand_names:
                _add(by_norm_name.get(_norm_text(cname), []))
        return found

    return resolve_code, set_meta_by_key, set_meta_by_id


def resolve_decklist(db, text: str, *, lang: str = 'en') -> dict:
    """Resolve parsed PTCGL/Limitless decklist lines against public catalogue cards using indexed queries."""
    entries = parse_decklist_lines(text)
    if not entries:
        return {'matched': [], 'unmatched': [], 'total_lines': 0, 'total_copies': 0}

    norm_lang = (lang or 'en').strip().lower()
    resolve_set_code, set_meta_by_key, set_meta_by_id = _build_set_index(db, norm_lang)

    # Resolve referenced set codes and collect targeted SQL filter values.
    resolved_sets_per_line: list[list[dict]] = []
    wanted_set_ids: set[str] = set()
    wanted_names_lower: set[str] = set()
    wanted_numbers: set[str] = set()
    fallback_prefixes: set[str] = set()

    for item in entries:
        set_matches = resolve_set_code(item['set_code']) if item['set_code'] else []
        resolved_sets_per_line.append(set_matches)
        for m in set_matches:
            wanted_set_ids.add(m['tcg_set_id'])
        if item['number']:
            wanted_numbers.update(_number_variants(item['number']))

        raw_name = (item['name'] or '').strip()
        if raw_name:
            lower_name = raw_name.lower()
            wanted_names_lower.add(lower_name)
            if lower_name.startswith('basic ') and lower_name.endswith(' energy'):
                wanted_names_lower.add(lower_name[6:])
            elif lower_name.endswith(' energy') and not lower_name.startswith('basic '):
                wanted_names_lower.add(f'basic {lower_name}')
            # Prefix token for apostrophe/accent/subtitle fallback (e.g. "Boss's Orders", "Pokémon Catcher")
            first_word = re.split(r"[\s'’`-]+", raw_name)[0]
            if len(first_word) >= 3 and (not raw_name.isascii() or "'" in raw_name or '’' in raw_name or not item['set_code']):
                fallback_prefixes.add(first_word.lower())

    def _base_card_query():
        q = cart.public_cards(db)
        if norm_lang != 'all':
            q = q.filter(Card.lang == norm_lang)
        return q

    # Targeted indexed fetch: never load the whole Card table into Python.
    cards_by_id: dict[str, Card] = {}

    if wanted_set_ids:
        set_q = _base_card_query().filter(Card.set_id.in_(wanted_set_ids))
        sub_filters = []
        if wanted_numbers:
            sub_filters.append(Card.number.in_(wanted_numbers))
        if wanted_names_lower:
            sub_filters.append(func.lower(Card.name).in_(wanted_names_lower))
        if sub_filters:
            set_q = set_q.filter(or_(*sub_filters))
        for card in set_q.all():
            cards_by_id[card.id] = card

    # Name-only lines and lines whose set_code did not resolve in the DB need an indexed name lookup.
    need_global_name_lookup = {
        (item['name'] or '').strip().lower()
        for item, set_matches in zip(entries, resolved_sets_per_line)
        if item['name'] and not set_matches
    }
    for n in list(need_global_name_lookup):
        if n.startswith('basic ') and n.endswith(' energy'):
            need_global_name_lookup.add(n[6:])
        elif n.endswith(' energy') and not n.startswith('basic '):
            need_global_name_lookup.add(f'basic {n}')

    if need_global_name_lookup:
        for card in _base_card_query().filter(func.lower(Card.name).in_(need_global_name_lookup)).all():
            cards_by_id[card.id] = card

    def _index_cards(cards: list[Card]):
        by_set_num: dict[tuple[str, str], list[Card]] = {}
        by_set_name: dict[tuple[str, str], list[Card]] = {}
        by_name_num: dict[tuple[str, str], list[Card]] = {}
        by_name: dict[str, list[Card]] = {}
        for card in cards:
            sid = (card.set_id or '').strip().lower()
            num = _norm_number(card.number)
            cname = _norm_text(card.name)
            if sid and num:
                by_set_num.setdefault((sid, num), []).append(card)
            if sid and cname:
                by_set_name.setdefault((sid, cname), []).append(card)
            if cname and num:
                by_name_num.setdefault((cname, num), []).append(card)
            if cname:
                by_name.setdefault(cname, []).append(card)
        return by_set_num, by_set_name, by_name_num, by_name

    by_set_num, by_set_name, by_name_num, by_name = _index_cards(list(cards_by_id.values()))

    def _meta_for_card(card: Card) -> dict | None:
        sid = (card.set_id or '').strip().lower()
        clang = (card.lang or 'en').strip().lower()
        return set_meta_by_key.get((sid, clang)) or set_meta_by_id.get(sid)

    def _pick_best_card(candidates: list[Card], name_key: str, target_num: str = '') -> Card:
        if len(candidates) == 1:
            return candidates[0]
        if name_key:
            exact = [c for c in candidates if _norm_text(c.name) == name_key]
            if exact:
                candidates = exact
        return sorted(
            candidates,
            key=lambda c: (
                -_numeric_distance(c.number, target_num) if target_num else 0,
                (_meta_for_card(c) or {}).get('release_date', ''),
                c.id,
            ),
            reverse=True,
        )[0]

    def _try_match(item: dict, set_matches: list[dict]) -> tuple[Card | None, str]:
        name_key = _norm_text(item['name'])
        num_key = _norm_number(item['number']) if item['number'] else ''
        set_code = (item['set_code'] or '').upper()

        if set_code and num_key:
            if set_matches:
                # 1a. Exact (set, number) with compatible card name
                for m in set_matches:
                    sid = m['tcg_set_id'].lower()
                    num_cands = [
                        c for c in by_set_num.get((sid, num_key), [])
                        if _names_compatible(c.name, item['name'])
                    ]
                    if num_cands:
                        return _pick_best_card(num_cands, name_key, num_key), 'set_number'
                # 1b. Same set, matching name (in case collector number was slightly off inside that set)
                for m in set_matches:
                    sid = m['tcg_set_id'].lower()
                    name_cands = by_set_name.get((sid, name_key), [])
                    if not name_cands:
                        # Check compatible names inside the same set among fetched candidates
                        name_cands = [
                            c for c in cards_by_id.values()
                            if (c.set_id or '').strip().lower() == sid and _names_compatible(c.name, item['name'])
                        ]
                    if name_cands:
                        return _pick_best_card(name_cands, name_key, num_key), 'set_name'
                # Set was resolved, but the card does NOT exist in that set:
                # never silently substitute a card from a completely different set!
                return None, 'not_in_set'

            # Set code was not recognized/synced in DB: only accept an exact (name + number) match.
            if name_key:
                cands = by_name_num.get((name_key, num_key), [])
                if cands:
                    return _pick_best_card(cands, name_key, num_key), 'name_number'
            return None, 'unknown_set'

        # No set code specified (plain name-only line like "2 Iono")
        if name_key and num_key:
            cands = by_name_num.get((name_key, num_key), [])
            if cands:
                return _pick_best_card(cands, name_key, num_key), 'name_number'
        if name_key:
            cands = by_name.get(name_key, [])
            if not cands and name_key.startswith('basic ') and name_key.endswith(' energy'):
                cands = by_name.get(name_key[6:], [])
            elif not cands and name_key.endswith(' energy'):
                cands = by_name.get(f'basic {name_key}', [])
            if cands:
                return _pick_best_card(cands, name_key), 'name_only'
        return None, 'not_found'

    # First pass against indexed SQL results
    line_results: list[tuple[Card | None, str]] = [
        _try_match(item, set_matches)
        for item, set_matches in zip(entries, resolved_sets_per_line)
    ]

    # Targeted fallback query ONLY for lines that missed (handles accents, curly apostrophes, or subtitle suffixes like "Boss's Orders (Ghetsis)")
    missed_indices = [
        idx for idx, (chosen, _reason) in enumerate(line_results)
        if chosen is None and entries[idx]['valid_syntax'] and entries[idx]['name']
    ]
    if missed_indices:
        added_any = False
        for idx in missed_indices:
            item = entries[idx]
            set_matches = resolved_sets_per_line[idx]
            tokens = [t for t in _norm_text(item['name']).split() if len(t) >= 3 and t not in {'the', 'basic', 'energy'}]
            if not tokens:
                continue
            q = _base_card_query().filter(Card.name.ilike(f'%{tokens[0]}%'))
            if set_matches:
                q = q.filter(Card.set_id.in_([m['tcg_set_id'] for m in set_matches]))
            elif item['number']:
                q = q.filter(Card.number.in_(_number_variants(item['number'])))
            for card in q.limit(50).all():
                if card.id not in cards_by_id:
                    cards_by_id[card.id] = card
                    added_any = True
        if added_any:
            by_set_num, by_set_name, by_name_num, by_name = _index_cards(list(cards_by_id.values()))
            for idx in missed_indices:
                line_results[idx] = _try_match(entries[idx], resolved_sets_per_line[idx])

    # Load CardVariant rows ONLY for the cards that actually matched!
    matched_card_ids = list({chosen.id for chosen, _ in line_results if chosen is not None})
    variants_by_card: dict[str, list[CardVariant]] = {}
    if matched_card_ids:
        for variant in (
            db.query(CardVariant)
            .filter(CardVariant.card_id.in_(matched_card_ids), CardVariant.is_custom.is_(False))
            .all()
        ):
            variants_by_card.setdefault(variant.card_id, []).append(variant)

    def _pick_variant(card: Card, requested_variant: str | None = None) -> tuple[str, str, int | None]:
        stored_variants = variants_by_card.get(card.id, [])
        options = _official_card_variants(card, stored_variants=stored_variants)

        if requested_variant:
            req_norm = _norm_text(requested_variant)
            req_lower = requested_variant.strip().lower()
            for opt in options:
                if (opt['key'] or '').lower() == req_lower or _norm_text(opt['name']) == req_norm:
                    return opt['key'], opt['name'], opt.get('variant_id')
            # Handle common short aliases like "reverse" <-> "reverse holo"
            for opt in options:
                opt_norm = _norm_text(opt['name'])
                if req_norm and (req_norm in opt_norm or opt_norm in req_norm):
                    return opt['key'], opt['name'], opt.get('variant_id')

        for preferred in ('normal', 'holo', 'reverse'):
            for opt in options:
                if (opt['key'] or '').lower() == preferred:
                    return opt['key'], opt['name'], opt.get('variant_id')
        if options:
            return options[0]['key'], options[0]['name'], options[0].get('variant_id')
        return 'normal', 'Normal', None

    merged: dict[tuple[str, str], dict] = {}
    matched_order: list[tuple[str, str]] = []
    unmatched: list[dict] = []

    for item, set_matches, (chosen, match_method) in zip(entries, resolved_sets_per_line, line_results):
        if chosen is None:
            if not item['valid_syntax']:
                reason = 'Could not parse line (expected e.g. "4 Charmander OBF 026")'
            elif match_method == 'not_in_set' and set_matches:
                set_label = set_matches[0]['name']
                reason = f'No "{item["name"]}" found in {set_label} ({item["set_code"]} {item["number"]})'
            elif match_method == 'unknown_set' and item['set_code']:
                reason = f'Set "{item["set_code"]}" not found in {norm_lang.upper()} catalogue (use Search to pick a printing)'
            else:
                reason = f'No matching card found in {norm_lang.upper()} public catalogue'
            unmatched.append({
                'line': item['line'],
                'raw': item['raw'],
                'quantity': item['quantity'],
                'name': item['name'],
                'set_code': item['set_code'],
                'number': item['number'],
                'reason': reason,
            })
            continue

        variant_key, variant_name, variant_id = _pick_variant(chosen, item.get('variant'))
        mkey = (chosen.id, variant_key)
        meta = _meta_for_card(chosen)
        if mkey in merged:
            merged[mkey]['copies'] = min(99, merged[mkey]['copies'] + item['quantity'])
        else:
            merged[mkey] = {
                'card_id': chosen.id,
                'variant_id': variant_id,
                'variant_key': variant_key,
                'variant': variant_name,
                'copies': item['quantity'],
                'match_method': match_method,
                'card': {
                    'id': chosen.id,
                    'name': chosen.name,
                    'number': chosen.number,
                    'set_id': chosen.set_id,
                    'set_ref': {
                        'id': meta['id'],
                        'tcg_set_id': meta['tcg_set_id'],
                        'name': meta['name'],
                        'abbreviation': meta['abbreviation'],
                        'printed_total': meta['printed_total'],
                    } if meta else None,
                    'rarity': chosen.rarity,
                    'lang': chosen.lang,
                    'images_small': chosen.images_small,
                    'images_large': chosen.images_large,
                },
            }
            matched_order.append(mkey)

    matched_list = [merged[k] for k in matched_order]
    if matched_list:
        annotate_image_overrides(db, matched_list)
    return {
        'matched': matched_list,
        'unmatched': unmatched,
        'total_lines': len(entries),
        'total_copies': sum(item['copies'] for item in matched_list),
    }


def _official_card_variants(card: Card, stored_variants: list[CardVariant] | None = None) -> list[dict]:
    """Return confirmed official variants with stored variant_ids (matching checklists.variant_options)."""
    options: list[dict] = []
    variants = stored_variants if stored_variants is not None else (card.checklist_variants or [])
    by_key = {v.normalized_name: v for v in variants}

    if not card.official_variants_locked:
        for definition in confirmed_variant_definitions(card):
            key = definition['key']
            if key not in by_key:
                options.append({'key': key, 'variant_id': None, 'name': definition['name']})
    for variant in variants:
        if variant.is_custom:
            continue
        options.append({'key': variant.normalized_name, 'variant_id': variant.id, 'name': variant.name})
    if not options:
        options.append({'key': 'normal', 'variant_id': None, 'name': 'Normal'})
    return options


def search_proxy_cards(db, *, q: str = '', lang: str = 'en', page: int = 1, page_size: int = 48) -> dict:
    """Fast read-only public catalogue search for the Proxy Generator (skips pricing/availability)."""
    from sqlalchemy.orm import joinedload, selectinload

    norm_lang = (lang or 'en').strip().lower()
    query = cart.public_cards(db)
    if norm_lang != 'all':
        query = query.filter(Card.lang == norm_lang)

    tokens = [tok for tok in (q or '').strip().split() if tok][:6]
    if tokens:
        for tok in tokens:
            like_term = f'%{tok}%'
            query = query.filter(or_(
                Card.name.ilike(like_term),
                Card.number.ilike(like_term),
                Card.id.ilike(like_term),
            ))

    total = query.count()
    ordered = order_cards_by_release(query, db, descending=True)
    safe_page = max(1, int(page))
    safe_size = max(1, min(2000, int(page_size)))
    cards = (
        ordered
        .options(selectinload(Card.checklist_variants), joinedload(Card.set_ref))
        .offset((safe_page - 1) * safe_size)
        .limit(safe_size)
        .all()
    )

    payloads = []
    for card in cards:
        payloads.append({
            'id': card.id,
            'name': card.name,
            'number': card.number,
            'set_id': card.set_id,
            'set_ref': {
                'id': card.set_ref.id,
                'tcg_set_id': card.set_ref.tcg_set_id,
                'name': card.set_ref.name,
                'abbreviation': card.set_ref.abbreviation,
                'printed_total': card.set_ref.printed_total,
            } if card.set_ref else None,
            'rarity': card.rarity,
            'lang': card.lang,
            'images_small': card.images_small,
            'images_large': card.images_large,
            'variants': _official_card_variants(card),
        })
    annotate_image_overrides(db, payloads)
    return {'cards': payloads, 'total': total, 'page': safe_page, 'page_size': safe_size}
