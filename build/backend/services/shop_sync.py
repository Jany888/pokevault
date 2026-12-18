"""Cardmarket shop seeding, HTML offer parsing, card matching, and scheduled/manual sync."""

import datetime as dt
import hashlib
import logging
import re
from urllib.parse import parse_qs, urljoin, urlparse

from bs4 import BeautifulSoup
from sqlalchemy.orm import joinedload, selectinload

from models import Card, Set, Setting, Shop, ShopOffer
from services.cardmarket_http import create_client, parse_cardmarket_offers_url

logger = logging.getLogger(__name__)

DEFAULT_SHOPS_SEEDED_KEY = 'default_shops_seeded_v1'
DEFAULT_SHOPS = (
    {
        'name': 'SpaceCardsKE',
        'url': 'https://www.cardmarket.com/en/Pokemon/Users/SpaceCardsKE/Offers',
        'icon': 'store',
        'description': 'Cardmarket seller offers for SpaceCardsKE.',
    },
    {
        'name': 'Kartovo-net',
        'url': 'https://www.cardmarket.com/en/Pokemon/Users/Kartovo-net/Offers',
        'icon': 'store',
        'description': 'Cardmarket seller offers for Kartovo-net.',
    },
)

ALLOWED_SHOP_ICONS = frozenset({
    'store', 'shopping-bag', 'sparkles', 'tag', 'package', 'flame', 'zap', 'shield', 'gem', 'star',
})

_LANGUAGE_MAP = {
    'english': 'en',
    'german': 'de',
    'deutsch': 'de',
    'french': 'fr',
    'français': 'fr',
    'spanish': 'es',
    'español': 'es',
    'italian': 'it',
    'italiano': 'it',
    'portuguese': 'pt',
    'português': 'pt',
    'japanese': 'jp',
    'japanisch': 'jp',
    'korean': 'ko',
    'chinese': 'zh-tw',
    't-chinese': 'zh-tw',
    'traditional chinese': 'zh-tw',
    's-chinese': 'zh-cn',
    'simplified chinese': 'zh-cn',
    'dutch': 'nl',
    'polish': 'pl',
    'russian': 'ru',
}

_CONDITION_MAP = {
    'mint': 'MT',
    'mt': 'MT',
    'near mint': 'NM',
    'nm': 'NM',
    'excellent': 'EX',
    'ex': 'EX',
    'good': 'GD',
    'gd': 'GD',
    'light played': 'LP',
    'lp': 'LP',
    'played': 'PL',
    'pl': 'PL',
    'poor': 'PO',
    'po': 'PO',
}

_CARD_NUM_PAREN_RE = re.compile(r'\((?:[A-Za-z0-9.-]+\s+)?(?P<num>[A-Za-z]{0,4}\d{1,4}[A-Za-z]?)\)\s*$')
_CARD_NUM_SLASH_RE = re.compile(r'(?P<num>[A-Za-z]{0,4}\d{1,4}[A-Za-z]?)(?:/\d+)?$')
_PRODUCT_ID_IMG_RE = re.compile(r'/items/\d+/(?P<pid>\d+)(?:/|\.)')
_PRICE_RE = re.compile(r'(?P<amount>\d{1,3}(?:[.,]\d{3})*[.,]\d{2}|\d+(?:[.,]\d{1,2})?)')
_NON_ALNUM_RE = re.compile(r'[^a-z0-9]+')
_CATEGORY_LINK_RE = re.compile(r'^/[a-z]{2}/Pokemon/Users/[^/]+/Offers/(?P<slug>[A-Za-z0-9_-]+)$', re.IGNORECASE)


def slugify_shop(value: str) -> str:
    slug = _NON_ALNUM_RE.sub('-', (value or '').strip().lower()).strip('-')
    return slug or 'shop'


def unique_shop_slug(db, base_name: str, *, exclude_id: int | None = None) -> str:
    base = slugify_shop(base_name)
    candidate = base
    suffix = 2
    while True:
        query = db.query(Shop.id).filter(Shop.slug == candidate)
        if exclude_id is not None:
            query = query.filter(Shop.id != exclude_id)
        if query.first() is None:
            return candidate
        candidate = f'{base}-{suffix}'
        suffix += 1


def normalize_shop_icon(value: str | None) -> str | None:
    if value is None:
        return None
    cleaned = value.strip()
    if not cleaned:
        return None
    if cleaned in ALLOWED_SHOP_ICONS:
        return cleaned
    # Allow a short emoji/symbol (up to 8 chars, no HTML/brackets/whitespace)
    if len(cleaned) <= 8 and not any(ch in cleaned for ch in '<>"\'&/\\') and not any(ch.isspace() for ch in cleaned):
        return cleaned
    raise ValueError('Choose one of the built-in shop icons or a short emoji')


def ensure_default_shops(db) -> list[Shop]:
    """Idempotently seed the two initial Cardmarket shops once per database."""
    marker = db.get(Setting, DEFAULT_SHOPS_SEEDED_KEY)
    if marker is not None:
        return []
    created = []
    for entry in DEFAULT_SHOPS:
        parsed = parse_cardmarket_offers_url(entry['url'])
        existing = db.query(Shop).filter(Shop.url == parsed['canonical_url']).first()
        if existing is not None:
            continue
        shop = Shop(
            name=entry['name'],
            slug=unique_shop_slug(db, entry['name']),
            provider='cardmarket',
            url=parsed['canonical_url'],
            seller_username=parsed['seller_username'],
            icon=entry['icon'],
            description=entry['description'],
            is_hidden=False,
            is_public=False,
        )
        db.add(shop)
        db.flush()
        created.append(shop)
    db.add(Setting(key=DEFAULT_SHOPS_SEEDED_KEY, value='true'))
    db.commit()
    return created


def _normalize_text(value: str | None) -> str:
    return _NON_ALNUM_RE.sub(' ', (value or '').strip().lower()).strip()


def _normalize_card_number(value: str | None) -> str:
    raw = (value or '').strip().upper()
    if '/' in raw:
        raw = raw.split('/', 1)[0].strip()
    if raw.isdigit():
        return str(int(raw))
    match = re.match(r'^([A-Z]+)0*(\d+)([A-Z]*)$', raw)
    if match:
        return f'{match.group(1)}{int(match.group(2))}{match.group(3)}'
    return raw


def _parse_price(text: str | None) -> tuple[float | None, str]:
    if not text:
        return None, 'EUR'
    currency = 'USD' if '$' in text else 'GBP' if '£' in text else 'EUR'
    match = _PRICE_RE.search(text.replace('\xa0', ' '))
    if not match:
        return None, currency
    amount = match.group('amount')
    if ',' in amount and '.' in amount:
        if amount.rfind(',') > amount.rfind('.'):
            amount = amount.replace('.', '').replace(',', '.')
        else:
            amount = amount.replace(',', '')
    elif ',' in amount:
        amount = amount.replace(',', '.')
    try:
        return round(float(amount), 2), currency
    except ValueError:
        return None, currency


def _parse_int(text: str | None, default: int = 1) -> int:
    if not text:
        return default
    match = re.search(r'\d+', text)
    return int(match.group(0)) if match else default


def _parse_language(row) -> str | None:
    for node in row.select('[data-original-title], [title], [aria-label], .icon'):
        for attr in ('data-original-title', 'title', 'aria-label'):
            raw = (node.get(attr) or '').strip().lower()
            if raw in _LANGUAGE_MAP:
                return _LANGUAGE_MAP[raw]
    return None


def _parse_condition(row) -> str | None:
    badge = row.select_one('.article-condition .badge, .article-condition span, .product-attributes .badge')
    if badge:
        for candidate in (badge.get_text(' ', strip=True), badge.get('data-original-title'), badge.get('title')):
            key = (candidate or '').strip().lower()
            if key in _CONDITION_MAP:
                return _CONDITION_MAP[key]
    for node in row.select('[data-original-title], [title]'):
        for attr in ('data-original-title', 'title'):
            key = (node.get(attr) or '').strip().lower()
            if key in _CONDITION_MAP:
                return _CONDITION_MAP[key]
    return None


def _extract_flags(row) -> dict:
    labels = []
    for node in row.select('[data-original-title], [title], [aria-label], .st_SpecialIcon'):
        for attr in ('data-original-title', 'title', 'aria-label'):
            val = (node.get(attr) or '').strip().lower()
            if val:
                labels.append(val)
    joined = ' | '.join(labels)
    return {
        'is_reverse_holo': 'reverse holo' in joined or 'reverse-holo' in joined,
        'is_foil': ('foil' in joined or 'holo' in joined) and 'reverse holo' not in joined,
        'is_first_edition': 'first edition' in joined or '1st edition' in joined,
        'is_signed': 'signed' in joined,
        'is_altered': 'altered' in joined,
    }


def _extract_product_id(row, product_href: str) -> int | None:
    for attr in ('data-product-id', 'data-id-product'):
        val = row.get(attr)
        if val and str(val).isdigit():
            return int(val)
    for node in row.select('[data-product-id], [data-id-product], img[src], img[data-echo], a[href]'):
        for attr in ('data-product-id', 'data-id-product'):
            val = node.get(attr)
            if val and str(val).isdigit():
                return int(val)
        for attr in ('src', 'data-echo'):
            val = node.get(attr) or ''
            match = _PRODUCT_ID_IMG_RE.search(val)
            if match:
                return int(match.group('pid'))
    qs = parse_qs(urlparse(product_href).query)
    for key in ('idProduct', 'productId'):
        if key in qs and qs[key] and qs[key][0].isdigit():
            return int(qs[key][0])
    return None


def _parse_product_link_metadata(href: str, display_name: str, default_category: str | None) -> dict:
    parsed = urlparse(href or '')
    parts = [part for part in parsed.path.split('/') if part]
    # Typical Cardmarket path: /en/Pokemon/Products/Singles/<Set-Slug>/<Card-Slug>
    raw_category = default_category or 'Singles'
    set_name = None
    card_number = None
    if 'Products' in parts:
        idx = parts.index('Products')
        if idx + 1 < len(parts):
            raw_category = parts[idx + 1]
        if idx + 2 < len(parts):
            set_name = parts[idx + 2].replace('-', ' ').strip()
    is_singles = raw_category.lower() == 'singles'
    category = 'singles' if is_singles else 'other'
    category_label = raw_category.replace('-', ' ').strip() or ('Singles' if is_singles else 'Other')

    match = _CARD_NUM_PAREN_RE.search(display_name or '')
    if match:
        card_number = match.group('num')
    elif is_singles and len(parts) >= 2:
        slug_tail = parts[-1].split('-')[-1]
        num_match = _CARD_NUM_SLASH_RE.fullmatch(slug_tail)
        if num_match:
            card_number = num_match.group('num')

    return {
        'category': category,
        'category_label': category_label,
        'set_name': set_name,
        'card_number': card_number,
    }


def parse_cardmarket_offers_html(html: str, *, page_url: str, default_category: str | None = None) -> dict:
    """Parse a Cardmarket seller offers HTML page into normalized offer dicts, next page URL, and discovered categories."""
    soup = BeautifulSoup(html or '', 'html.parser')
    rows = soup.select('.table-body .article-row, div.article-row, tr.article-row, div[id^="articleRow"], tr[id^="articleRow"]')
    offers = []
    seen_keys = set()

    for row in rows:
        link = row.select_one('.col-seller a[href*="/Products/"], .col-product a[href*="/Products/"], a[href*="/Products/"]')
        if not link:
            continue
        href = (link.get('href') or '').strip()
        product_url = urljoin('https://www.cardmarket.com', href) if href else None
        product_name = link.get_text(' ', strip=True)
        if not product_name:
            continue

        meta = _parse_product_link_metadata(href, product_name, default_category)

        # Expansion badge/tooltip often carries exact expansion name on Cardmarket.
        expansion_el = row.select_one('.col-icon .expansion-symbol, .expansion-symbol, [data-expansion-name]')
        if expansion_el:
            expansion_title = (
                expansion_el.get('data-expansion-name')
                or expansion_el.get('data-original-title')
                or expansion_el.get('title')
                or ''
            ).strip()
            if expansion_title:
                meta['set_name'] = expansion_title

        price_el = row.select_one('.price-container, .col-offer .color-primary, .col-price')
        price, currency = _parse_price(price_el.get_text(' ', strip=True) if price_el else '')

        qty_el = row.select_one('.item-count, .amount-container, .col-amount')
        quantity = max(0, _parse_int(qty_el.get_text(' ', strip=True) if qty_el else '1', default=1))

        language = _parse_language(row)
        condition = _parse_condition(row)
        flags = _extract_flags(row)
        product_id = _extract_product_id(row, href)

        comment_el = row.select_one('.product-comments span, .col-comment')
        comment = comment_el.get_text(' ', strip=True) if comment_el else None
        comment = comment or None

        article_id = row.get('data-article-id') or row.get('id') or ''
        article_match = re.search(r'(\d+)$', article_id)
        if article_match:
            offer_key = f'cm:{article_match.group(1)}'
        else:
            fingerprint = '|'.join([
                product_url or product_name,
                language or '',
                condition or '',
                str(int(flags['is_reverse_holo'])),
                str(int(flags['is_foil'])),
                str(int(flags['is_first_edition'])),
                f'{price:.2f}' if price is not None else '',
                comment or '',
            ])
            offer_key = 'hash:' + hashlib.sha256(fingerprint.encode('utf-8')).hexdigest()[:24]

        if offer_key in seen_keys:
            continue
        seen_keys.add(offer_key)

        offers.append({
            'external_offer_key': offer_key,
            'category': meta['category'],
            'category_label': meta['category_label'],
            'product_name': product_name,
            'set_name': meta['set_name'],
            'card_number': meta['card_number'],
            'cardmarket_product_id': product_id,
            'product_url': product_url,
            'language': language,
            'condition': condition,
            'is_reverse_holo': flags['is_reverse_holo'],
            'is_foil': flags['is_foil'],
            'is_first_edition': flags['is_first_edition'],
            'is_signed': flags['is_signed'],
            'is_altered': flags['is_altered'],
            'comment': comment,
            'price': price,
            'currency': currency,
            'quantity': quantity,
        })

    next_url = None
    next_link = soup.select_one(
        'a[aria-label="Next"], a[aria-label="Next page"], a[rel="next"], '
        '.pagination a.next-page, a[data-direction="next"]'
    )
    if next_link and next_link.get('href') and 'disabled' not in (next_link.get('class') or []):
        next_href = next_link.get('href').strip()
        if next_href and next_href != '#':
            next_url = urljoin(page_url, next_href)
    if next_url is None:
        current_site = int((parse_qs(urlparse(page_url).query).get('site') or ['1'])[0]) if (parse_qs(urlparse(page_url).query).get('site') or ['1'])[0].isdigit() else 1
        target_site = str(current_site + 1)
        for anchor in soup.select('a[href*="site="]'):
            if 'disabled' in (anchor.get('class') or []):
                continue
            candidate = urljoin(page_url, (anchor.get('href') or '').strip())
            if parse_qs(urlparse(candidate).query).get('site') == [target_site]:
                next_url = candidate
                break

    total_pages = None
    pagination_el = soup.select_one('.pagination, nav[aria-label*="pagination" i], .pagination-controls')
    if pagination_el:
        pg_text = pagination_el.get_text(' ', strip=True)
        of_match = re.search(r'\bof\s+(\d+)\b', pg_text, re.IGNORECASE)
        if of_match:
            total_pages = int(of_match.group(1))
        else:
            site_nums = [
                int(qs['site'][0])
                for a in pagination_el.select('a[href*="site="]')
                for qs in [parse_qs(urlparse(a.get('href') or '').query)]
                if qs.get('site') and qs['site'][0].isdigit()
            ]
            if site_nums:
                total_pages = max(site_nums)

    discovered_categories = []
    for anchor in soup.select('a[href*="/Offers/"]'):
        href = (anchor.get('href') or '').strip()
        parsed_href = urlparse(urljoin(page_url, href))
        match = _CATEGORY_LINK_RE.match(parsed_href.path)
        if match:
            slug = match.group('slug')
            if slug not in discovered_categories:
                discovered_categories.append(slug)

    return {
        'offers': offers,
        'next_url': next_url,
        'total_pages': total_pages,
        'categories': discovered_categories,
    }


_SPECIAL_SET_MARKERS = (
    'promo',
    'holiday calendar',
    'advent calendar',
    'prize pack',
    'mcdonald',
    'world championship',
    'wc deck',
    'trainer kit',
    'league',
    'prerelease',
    'trick or trade',
    'deck exclusive',
    'build battle',
    'professor program',
    'miscellaneous',
    'extras',
    'snowflake',
    'stamped',
    'cosmos',
)

_SET_PREFIX_RE = re.compile(
    r'^(?:[a-z]{1,5}\d{1,3}[a-z]?\s*[:\-—–]\s*|scarlet\s*&?\s*violet\s*[:\-—–]\s*|sword\s*&?\s*shield\s*[:\-—–]\s*|sun\s*&?\s*moon\s*[:\-—–]\s*)',
    re.IGNORECASE,
)


def _set_name_aliases(name: str | None) -> set[str]:
    raw = (name or '').strip()
    if not raw:
        return set()
    aliases = set()
    norm = _normalize_text(raw)
    if norm:
        aliases.add(norm)
    stripped = _SET_PREFIX_RE.sub('', raw).strip()
    norm_stripped = _normalize_text(stripped)
    if norm_stripped:
        aliases.add(norm_stripped)
    return aliases


_CM_ALT_VERSION_RE = re.compile(
    r'\(\s*V\.?\s*(?:[2-9]|\d{2,})\s*\)|-V(?:[2-9]|\d{2,})(?:-|$)',
    re.IGNORECASE,
)


def _is_alt_version_offer(offer: dict) -> bool:
    return bool(
        _CM_ALT_VERSION_RE.search(offer.get('product_name') or '')
        or _CM_ALT_VERSION_RE.search(offer.get('product_url') or '')
    )


def _is_special_or_promo_text(*parts: str | None) -> bool:
    combined = ' '.join(_normalize_text(p) for p in parts if p)
    if not combined:
        return False
    return any(marker in combined for marker in _SPECIAL_SET_MARKERS)


def _sets_are_compatible(offer_set: str | None, card: Card) -> bool:
    """Return True only when an offer's expansion name does not conflict with the candidate card's set."""
    offer_aliases = _set_name_aliases(offer_set)
    card_set_name = card.set_ref.name if card.set_ref else ''
    card_aliases = _set_name_aliases(card_set_name)
    if card.set_id:
        card_aliases.add(_normalize_text(card.set_id))
    if card.set_ref and card.set_ref.tcg_set_id:
        card_aliases.add(_normalize_text(card.set_ref.tcg_set_id))

    if not offer_aliases or not card_aliases:
        return True
    if offer_aliases & card_aliases:
        return True
    # Allow close prefix/substring matches (e.g. "base set" vs "base") only when promo/special status matches
    for oa in offer_aliases:
        for ca in card_aliases:
            if len(oa) >= 4 and len(ca) >= 4 and (oa in ca or ca in oa):
                return True
    return False


def _strip_offer_card_name(product_name: str) -> str:
    cleaned = _CARD_NUM_PAREN_RE.sub('', product_name or '').strip()
    # Remove Cardmarket version tags like "(V.1)" or "[Reverse Holo]"
    cleaned = re.sub(r'\s*\(V\.\d+\)\s*$', '', cleaned, flags=re.IGNORECASE).strip()
    return _normalize_text(cleaned)


class CardMatcher:
    """Fast in-memory card matcher against the existing PokeVault catalogue."""

    def __init__(self, db):
        self.by_cm_product: dict[int, list[tuple[Card, str | None]]] = {}
        self.by_set_number_lang: dict[tuple[str, str, str], list[Card]] = {}
        self.by_name_number_lang: dict[tuple[str, str, str], list[Card]] = {}
        self.variant_keys_by_card: dict[str, set[str]] = {}

        cards = (
            db.query(Card)
            .options(joinedload(Card.set_ref), selectinload(Card.checklist_variants))
            .all()
        )
        for card in cards:
            lang = (card.lang or 'en').lower()
            vkeys = {v.normalized_name for v in (card.checklist_variants or []) if v.normalized_name}
            self.variant_keys_by_card[card.id] = vkeys

            for entry in (card.cardmarket_products or []):
                pid = None
                variant_hint = None
                if isinstance(entry, int):
                    pid = entry
                elif isinstance(entry, dict):
                    raw_pid = entry.get('product_id') or entry.get('idProduct') or entry.get('id')
                    if isinstance(raw_pid, int) or (isinstance(raw_pid, str) and raw_pid.isdigit()):
                        pid = int(raw_pid)
                    variant_hint = entry.get('variant')
                if pid is not None:
                    self.by_cm_product.setdefault(pid, []).append((card, variant_hint))

            num = _normalize_card_number(card.number)
            if num:
                set_keys = set()
                if card.set_id:
                    set_keys.add(_normalize_text(card.set_id))
                if card.set_ref:
                    set_keys.update(_set_name_aliases(card.set_ref.name))
                    if card.set_ref.tcg_set_id:
                        set_keys.add(_normalize_text(card.set_ref.tcg_set_id))
                for skey in set_keys:
                    if skey:
                        self.by_set_number_lang.setdefault((skey, num, lang), []).append(card)
                cname = _normalize_text(card.name)
                if cname:
                    self.by_name_number_lang.setdefault((cname, num, lang), []).append(card)

    def _pick_variant_key(self, card_id: str, offer: dict, variant_hint: str | None = None) -> str | None:
        vkeys = self.variant_keys_by_card.get(card_id, set())
        if offer.get('is_reverse_holo'):
            for candidate in ('reverse', 'reverse_holo', 'reverse holo'):
                if candidate in vkeys:
                    return candidate
            return 'reverse'
        if offer.get('is_first_edition'):
            for candidate in ('first_edition', '1st_edition', 'first edition'):
                if candidate in vkeys:
                    return candidate
        if offer.get('is_foil'):
            for candidate in ('holo', 'holofoil'):
                if candidate in vkeys:
                    return candidate
        if variant_hint:
            hint = str(variant_hint).strip().lower()
            if hint in vkeys:
                return hint
        if 'normal' in vkeys:
            return 'normal'
        if len(vkeys) == 1:
            return next(iter(vkeys))
        return None

    def _offer_matches_card_promo_status(self, offer: dict, card: Card) -> bool:
        offer_special = _is_alt_version_offer(offer) or _is_special_or_promo_text(
            offer.get('set_name'),
            offer.get('product_name'),
            offer.get('product_url'),
        )
        card_set_name = card.set_ref.name if card.set_ref else ''
        card_special = _is_special_or_promo_text(card_set_name, card.set_id)
        return offer_special == card_special

    def match(self, offer: dict) -> tuple[str | None, str | None, str]:
        if offer.get('category') != 'singles':
            return None, None, 'unmatched'

        lang = (offer.get('language') or 'en').lower()
        pid = offer.get('cardmarket_product_id')
        if pid is not None and pid in self.by_cm_product:
            candidates = self.by_cm_product[pid]
            lang_matches = [(c, vh) for c, vh in candidates if (c.lang or 'en').lower() == lang]
            chosen_card, chosen_hint = (lang_matches or candidates)[0]
            vkey = self._pick_variant_key(chosen_card.id, offer, variant_hint=chosen_hint)
            return chosen_card.id, vkey, 'exact_product'

        num = _normalize_card_number(offer.get('card_number'))
        set_aliases = _set_name_aliases(offer.get('set_name'))
        name_key = _strip_offer_card_name(offer.get('product_name', ''))

        if set_aliases and num:
            candidates = []
            seen_ids = set()
            for skey in set_aliases:
                for c in self.by_set_number_lang.get((skey, num, lang), []):
                    if c.id not in seen_ids:
                        seen_ids.add(c.id)
                        candidates.append(c)
            if not candidates and lang != 'en':
                for skey in set_aliases:
                    for c in self.by_set_number_lang.get((skey, num, 'en'), []):
                        if c.id not in seen_ids:
                            seen_ids.add(c.id)
                            candidates.append(c)
            candidates = [c for c in candidates if self._offer_matches_card_promo_status(offer, c)]
            if len(candidates) == 1:
                card = candidates[0]
                return card.id, self._pick_variant_key(card.id, offer), 'set_number'
            if len(candidates) > 1 and name_key:
                named = [c for c in candidates if _normalize_text(c.name) == name_key]
                if len(named) == 1:
                    card = named[0]
                    return card.id, self._pick_variant_key(card.id, offer), 'set_number'

        if name_key and num:
            is_alt = _is_alt_version_offer(offer)
            candidates = [
                c for c in self.by_name_number_lang.get((name_key, num, lang), [])
                if self._offer_matches_card_promo_status(offer, c)
                and (is_alt or _sets_are_compatible(offer.get('set_name'), c))
            ]
            if len(candidates) == 1:
                card = candidates[0]
                return card.id, self._pick_variant_key(card.id, offer), 'card_only'

        return None, None, 'unmatched'


def _build_category_url(base_url: str, category_slug: str | None) -> str:
    base = base_url.rstrip('/')
    return f'{base}/{category_slug}' if category_slug else base


def _response_error_message(resp) -> str:
    helper_reason = resp.headers.get('x-cardmarket-helper-reason')
    if resp.headers.get('cf-mitigated', '').lower() == 'challenge':
        if helper_reason:
            return f'Cardmarket Cloudflare challenge failed (HTTP {resp.status_code}; helper: {helper_reason})'
        return f'Cardmarket Cloudflare challenge could not be solved (HTTP {resp.status_code})'
    return f'Cardmarket returned HTTP {resp.status_code}'


def _final_response_url(resp, fallback_url: str) -> str:
    try:
        if getattr(resp, 'url', None):
            return str(resp.url)
    except Exception:
        pass
    return fallback_url


def sync_shop(
    db,
    shop_id: int,
    *,
    mode: str = 'full',
    max_pages_per_category: int | None = None,
    client_factory=create_client,
    progress=None,
    report_page_progress: bool = False,
) -> dict:
    """Fetch and persist Cardmarket offers for one shop.

    ``mode='full'`` crawls Singles first, then other discovered categories, upserts active offers,
    and deactivates offers no longer present.
    ``mode='check_new'`` checks the first page(s) of Singles (sorted newest first) to quickly detect
    newly listed cards without deactivating existing pages.
    """
    shop = db.get(Shop, shop_id)
    if shop is None:
        raise ValueError(f'Shop {shop_id} not found')

    now = dt.datetime.now(dt.timezone.utc).replace(tzinfo=None)
    shop.last_sync_status = 'running'
    shop.last_sync_error = None
    db.commit()

    matcher = CardMatcher(db)
    fetched_offers: list[dict] = []
    seen_keys: set[str] = set()
    pages_fetched = 0
    new_count = 0
    updated_count = 0
    deactivated_count = 0

    try:
        with client_factory() as client:
            if mode == 'check_new':
                targets = [('Singles', _build_category_url(shop.url, 'Singles') + '?sortBy=date_desc', 2)]
            else:
                targets = []
                singles_start_url = _build_category_url(shop.url, 'Singles')
                if progress:
                    progress(message=f'Fetching {shop.name} (checking categories & Singles)')
                root_resp = client.get(shop.url)
                if root_resp.status_code == 200:
                    pages_fetched += 1
                    final_root_url = _final_response_url(root_resp, shop.url)
                    landed_on_singles = urlparse(final_root_url).path.rstrip('/').lower().endswith('/offers/singles')
                    root_parsed = parse_cardmarket_offers_html(
                        root_resp.text,
                        page_url=final_root_url,
                        default_category='Singles' if landed_on_singles else None,
                    )
                    for item in root_parsed['offers']:
                        if item['external_offer_key'] not in seen_keys:
                            seen_keys.add(item['external_offer_key'])
                            fetched_offers.append(item)
                    logger.info(
                        'Cardmarket root parsed shop_id=%s offers=%s categories=%s landed_on_singles=%s',
                        shop.id,
                        len(root_parsed['offers']),
                        len(root_parsed['categories']),
                        landed_on_singles,
                    )
                    if landed_on_singles:
                        if root_parsed['next_url']:
                            remaining = None if max_pages_per_category is None else max(1, max_pages_per_category - 1)
                            targets.append(('Singles', root_parsed['next_url'], remaining))
                    else:
                        targets.append(('Singles', singles_start_url, max_pages_per_category))
                    for cat_slug in root_parsed['categories']:
                        if cat_slug.lower() != 'singles':
                            targets.append((cat_slug, _build_category_url(shop.url, cat_slug), max_pages_per_category))
                elif root_resp.status_code == 404:
                    targets.append(('Singles', singles_start_url, max_pages_per_category))
                else:
                    raise RuntimeError(_response_error_message(root_resp))

            for category_slug, start_url, page_limit in targets:
                current_url = start_url
                category_pages = 0
                known_total_pages = None
                visited = set()
                while current_url and current_url not in visited and (page_limit is None or category_pages < page_limit):
                    visited.add(current_url)
                    if progress:
                        page_label = f'{category_pages + 1} of {known_total_pages}' if known_total_pages else f'{category_pages + 1}'
                        update_kwargs = {'message': f'Fetching {shop.name} ({category_slug}, page {page_label})'}
                        if report_page_progress and known_total_pages:
                            update_kwargs.update(current=category_pages, total=known_total_pages)
                        progress(**update_kwargs)
                    resp = client.get(current_url)
                    if resp.status_code in {502, 503, 504}:
                        resp = client.get(current_url)
                    if resp.status_code == 404:
                        break
                    if resp.status_code != 200:
                        raise RuntimeError(_response_error_message(resp))
                    pages_fetched += 1
                    category_pages += 1
                    final_url = _final_response_url(resp, current_url)
                    parsed = parse_cardmarket_offers_html(
                        resp.text,
                        page_url=final_url,
                        default_category=category_slug,
                    )
                    if parsed.get('total_pages'):
                        known_total_pages = min(parsed['total_pages'], page_limit) if page_limit is not None else parsed['total_pages']
                        if progress and report_page_progress:
                            progress(
                                current=category_pages,
                                total=known_total_pages,
                                message=f'Fetching {shop.name} ({category_slug}, page {category_pages} of {known_total_pages})',
                            )
                    page_new_keys = 0
                    for item in parsed['offers']:
                        if item['external_offer_key'] not in seen_keys:
                            seen_keys.add(item['external_offer_key'])
                            fetched_offers.append(item)
                            page_new_keys += 1
                    # Guard against infinite pagination loops if a site repeats an empty or identical page.
                    if category_pages > 1 and (not parsed['offers'] or page_new_keys == 0):
                        break
                    current_url = parsed['next_url']

        existing_rows = {
            row.external_offer_key: row
            for row in db.query(ShopOffer).filter(ShopOffer.shop_id == shop.id).all()
        }
        had_existing_offers = len(existing_rows) > 0
        previous_counts = shop.last_sync_counts if isinstance(shop.last_sync_counts, dict) else {}

        for item in fetched_offers:
            card_id, variant_key, confidence = matcher.match(item)
            row = existing_rows.get(item['external_offer_key'])
            if row is None:
                row = ShopOffer(
                    shop_id=shop.id,
                    external_offer_key=item['external_offer_key'],
                    first_seen_at=now,
                )
                db.add(row)
                existing_rows[item['external_offer_key']] = row
                new_count += 1
            elif not row.is_active:
                row.first_seen_at = now
                new_count += 1
            else:
                updated_count += 1

            row.category = item['category']
            row.category_label = item['category_label']
            row.product_name = item['product_name']
            row.set_name = item['set_name']
            row.card_number = item['card_number']
            row.cardmarket_product_id = item['cardmarket_product_id']
            row.product_url = item['product_url']
            row.language = item['language']
            row.condition = item['condition']
            row.is_reverse_holo = bool(item['is_reverse_holo'])
            row.is_foil = bool(item['is_foil'])
            row.is_first_edition = bool(item['is_first_edition'])
            row.is_signed = bool(item['is_signed'])
            row.is_altered = bool(item['is_altered'])
            row.comment = item['comment']
            row.price = item['price']
            row.currency = item['currency']
            row.quantity = item['quantity']
            row.card_id = card_id
            row.variant_key = variant_key
            row.match_confidence = confidence
            row.is_active = True
            row.last_seen_at = now
            row.updated_at = now

        if mode == 'full':
            for key, row in existing_rows.items():
                if key not in seen_keys and row.is_active:
                    row.is_active = False
                    row.updated_at = now
                    deactivated_count += 1

        db.flush()
        active_rows = db.query(ShopOffer).filter(ShopOffer.shop_id == shop.id, ShopOffer.is_active.is_(True)).all()
        singles_count = sum(1 for r in active_rows if r.category == 'singles')
        other_count = sum(1 for r in active_rows if r.category != 'singles')
        matched_count = sum(1 for r in active_rows if r.card_id is not None)

        initial_sync_at = previous_counts.get('initial_sync_at')
        if not initial_sync_at:
            if had_existing_offers:
                earliest = min((r.first_seen_at for r in existing_rows.values() if r.first_seen_at is not None), default=now)
                initial_sync_at = earliest.isoformat()
            else:
                initial_sync_at = now.isoformat()

        prev_new_dt = None
        if previous_counts.get('latest_new_at'):
            try:
                parsed_prev = dt.datetime.fromisoformat(str(previous_counts['latest_new_at']).replace('Z', '+00:00'))
                if parsed_prev.tzinfo is not None:
                    parsed_prev = parsed_prev.astimezone(dt.timezone.utc).replace(tzinfo=None)
                prev_new_dt = parsed_prev
            except ValueError:
                prev_new_dt = None

        latest_new_at = None
        if had_existing_offers and new_count > 0:
            # Keep same-day arrivals marked New when a second sync runs within 24 hours.
            if prev_new_dt is not None and dt.timedelta(0) <= (now - prev_new_dt) <= dt.timedelta(hours=24):
                latest_new_at = prev_new_dt.isoformat()
            else:
                latest_new_at = now.isoformat()
        elif prev_new_dt is not None and (now - prev_new_dt) <= dt.timedelta(days=7):
            latest_new_at = prev_new_dt.isoformat()

        shop.last_checked_at = now
        if mode == 'full':
            shop.last_synced_at = now
        shop.last_sync_status = 'ok'
        shop.last_sync_error = None
        shop.last_sync_counts = {
            'singles': singles_count,
            'other': other_count,
            'total': singles_count + other_count,
            'matched': matched_count,
            'new': new_count,
            'updated': updated_count,
            'deactivated': deactivated_count,
            'pages': pages_fetched,
            'mode': mode,
            'initial_sync_at': initial_sync_at,
            'latest_new_at': latest_new_at,
        }
        db.commit()
        return {'status': 'ok', 'shop_id': shop.id, **shop.last_sync_counts}
    except Exception as exc:
        from services.sync_jobs import JobCancelled
        db.rollback()
        if isinstance(exc, JobCancelled):
            shop = db.get(Shop, shop_id)
            if shop is not None and shop.last_sync_status == 'running':
                shop.last_sync_status = 'idle'
                db.commit()
            raise
        shop = db.get(Shop, shop_id)
        if shop is not None:
            shop.last_checked_at = now
            shop.last_sync_status = 'error'
            shop.last_sync_error = str(exc)[:500]
            db.commit()
        logger.warning('Shop sync failed for shop_id=%s (%s)', shop_id, type(exc).__name__)
        return {'status': 'error', 'shop_id': shop_id, 'error': str(exc), 'failed': 1}


def rematch_shop_offers(db, shop_id: int | None = None) -> int:
    """Re-run catalogue card matching against stored shop offers (e.g. after catalogue sync)."""
    matcher = CardMatcher(db)
    query = db.query(ShopOffer).filter(ShopOffer.category == 'singles')
    if shop_id is not None:
        query = query.filter(ShopOffer.shop_id == shop_id)
    matched = 0
    for row in query.all():
        card_id, variant_key, confidence = matcher.match({
            'category': row.category,
            'product_name': row.product_name,
            'product_url': row.product_url,
            'set_name': row.set_name,
            'card_number': row.card_number,
            'cardmarket_product_id': row.cardmarket_product_id,
            'language': row.language,
            'is_reverse_holo': row.is_reverse_holo,
            'is_foil': row.is_foil,
            'is_first_edition': row.is_first_edition,
        })
        row.card_id = card_id
        row.variant_key = variant_key
        row.match_confidence = confidence
        if card_id is not None:
            matched += 1
    db.commit()
    return matched


def refresh_slice(db, job: dict, progress=None, *, client_factory=create_client) -> dict:
    """Sync queue worker entrypoint for scheduled or manual shop refreshes."""
    mode = job.get('mode', 'full')
    shop_id = job.get('shop_id')
    if shop_id is not None:
        if progress:
            progress(current=0, total=1, message='Starting shop refresh')
        result = sync_shop(db, int(shop_id), mode=mode, client_factory=client_factory, progress=progress, report_page_progress=True)
        if progress:
            progress(current=1, total=1, message='Shop refresh complete' if result.get('status') == 'ok' else result.get('error', 'Shop refresh failed'))
        return {'shops': 1, 'failed': 1 if result.get('status') == 'error' else 0, 'results': [result]}

    shops = db.query(Shop).filter(Shop.is_hidden.is_(False)).order_by(Shop.id).all()
    results = []
    failed = 0
    for index, shop in enumerate(shops):
        if progress:
            progress(current=index, total=len(shops), message=f'Refreshing shop {shop.name}')
        res = sync_shop(db, shop.id, mode=mode, client_factory=client_factory, progress=progress)
        results.append(res)
        if res.get('status') == 'error':
            failed += 1
    if progress:
        progress(current=len(shops), total=len(shops), message='Shop refresh complete')
    return {'shops': len(shops), 'failed': failed, 'results': results}
