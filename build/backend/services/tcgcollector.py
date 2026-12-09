"""Read TCG Collector's public catalogue and price-dialog data."""

import json
import os
import re
from datetime import datetime
from functools import lru_cache
from threading import Lock
from time import monotonic, sleep
from urllib.parse import parse_qs, urlsplit

import httpx
from bs4 import BeautifulSoup
from curl_cffi import requests as curl_requests

from services.fetch_diagnostics import fetch_get, fetch_json, record_fetch_failure


BASE = "https://www.tcgcollector.com"
PRICE_URL = BASE + "/tcg-prices/card-id-to-card-price-details-entry-dtos-map"
REGIONS = {"en": "intl", "ja": "jp", "ko": "kr", "zh-cn": "cn", "id": "id"}
REGION_IDS = {"en": 1, "ja": 2, "ko": 5, "zh-cn": 3, "id": 4}
SYNC_LANGUAGE_HELP = "Select English (international), Japanese, Korean, Chinese Simplified, or Indonesian for TCG Collector sync"
PRICE_BATCH_SIZE = 24
_request_lock = Lock()
_next_request = 0.0
_blocked_until = 0.0
_connection_failures = 0


class CollectorUnavailable(RuntimeError):
    pass


class _CollectorTransport(httpx.BaseTransport):
    def __init__(self):
        self._session = curl_requests.Session(impersonate="chrome", verify=os.environ.get("SSL_CERT_FILE") or True)

    def handle_request(self, request):
        try:
            response = self._session.request(
                request.method, str(request.url), headers=request.headers.multi_items(),
                data=request.read() or None, timeout=25, allow_redirects=False,
            )
        except curl_requests.exceptions.RequestException as error:
            _connection_failed()
            raise httpx.RequestError(str(error), request=request) from error
        _connection_succeeded()
        headers = [(name, value) for name, value in response.headers.multi_items()
                   if name.lower() not in {"content-encoding", "content-length", "transfer-encoding"}]
        return httpx.Response(response.status_code, headers=headers, content=response.content, request=request)

    def close(self):
        self._session.close()


def _pace(request):
    global _next_request
    if request.url.scheme != "https" or request.url.host != "www.tcgcollector.com":
        raise ValueError("Unexpected TCG Collector redirect destination")
    with _request_lock:
        now = monotonic()
        if now < _blocked_until:
            raise CollectorUnavailable("TCG Collector is cooling down after an upstream refusal")
        if _next_request > now:
            sleep(_next_request - now)
        _next_request = monotonic() + 0.5


def _check_response(response):
    global _blocked_until
    if response.status_code in {403, 429, 503} or response.headers.get("cf-mitigated") == "challenge":
        delay = response.headers.get("retry-after", "")
        with _request_lock:
            _blocked_until = max(_blocked_until, monotonic() + max(300, int(delay) if delay.isdigit() else 0))
        record_fetch_failure(str(response.request.url), source="tcgcollector", method=response.request.method,
                     status=response.status_code, error_type="CollectorUnavailable", headers=response.headers)
        raise CollectorUnavailable(f"TCG Collector refused the request ({response.status_code}); sync paused")


def _connection_failed():
    global _connection_failures, _blocked_until
    with _request_lock:
        _connection_failures += 1
        if _connection_failures >= 3:
            _blocked_until = max(_blocked_until, monotonic() + 300)


def _connection_succeeded():
    global _connection_failures
    with _request_lock:
        _connection_failures = 0


def cooldown_seconds():
    return max(0, int(_blocked_until - monotonic()) + 1)


def _client():
    client = httpx.Client(timeout=25, follow_redirects=True, transport=_CollectorTransport(),
                          event_hooks={"request": [_pace], "response": [_check_response]})
    client.headers.clear()
    return client


def _number(key):
    match = re.fullmatch(r"tcgc([0-9]+)", key or "")
    return int(match[1]) if match else None


def _text(node):
    return node.get_text(" ", strip=True) if node else ""


def _effect_text(node):
    """Readable effect text; energy symbols become their alt/title names."""
    if node is None: return None
    copy = BeautifulSoup(str(node), 'html.parser')
    for symbol in copy.select('img'):
        symbol.replace_with(' ' + str(symbol.get('alt') or symbol.get('title') or '') + ' ')
    return re.sub(r'\s+', ' ', copy.get_text(' ', strip=True)).strip() or None


def _gameplay(soup):
    """Attacks (cost, damage, effect) and Abilities with their descriptions.

    Attacks without damage stay attacks; nothing is inferred when the page has none.
    """
    attacks = []
    for node in soup.select('.card-attack'):
        name = _text(node.select_one('.card-attack-name'))
        if not name: continue
        cost = [symbol.get('alt') or symbol.get('title') for symbol in node.select('.card-attack-energies img')]
        attacks.append({'name': name, 'cost': [value for value in cost if value], 'damage': _text(node.select_one('.card-attack-damage')) or None, 'effect': _effect_text(node.select_one('.card-attack-description'))})
    abilities = []
    for node in soup.select('.card-effect, .card-ability'):
        name = _text(node.select_one('.card-effect-name, .card-ability-name'))
        if not name: continue
        abilities.append({'type': _text(node.select_one('.card-effect-badge, .card-ability-type')) or 'Ability', 'name': name, 'effect': _effect_text(node.select_one('.card-effect-description, .card-ability-description'))})
    return {'attacks': attacks, 'abilities': abilities}


def _images(node):
    if node is None:
        return None, None

    def artwork(url):
        parts = urlsplit(url or "")
        return url if parts.scheme == "https" and parts.netloc == "static.tcgcollector.com" else None

    small = artwork(node.get("src"))
    choices = []
    for candidate in node.get("srcset", "").split(","):
        parts = candidate.split()
        if len(parts) == 2 and re.fullmatch(r"[0-9]+w", parts[1]) and artwork(parts[0]):
            choices.append((int(parts[1][:-1]), parts[0]))
    return small, max(choices)[1] if choices else small


def _page(client, path, **params):
    response = fetch_get(client, BASE + path, params=params, source="tcgcollector")
    response.raise_for_status()
    soup = BeautifulSoup(response.content, "html.parser", from_encoding="utf-8")
    for script in soup.find_all("script", src=False):
        content = script.string or ""
        marker = re.search(r"window\.tcgcollector\s*=\s*\{\s*appState\s*:\s*", content)
        if marker:
            state, _ = json.JSONDecoder().raw_decode(content, marker.end())
            return soup, state
    raise ValueError(f"TCG Collector catalogue data missing from {path}")


@lru_cache(maxsize=10)
def _set_index(lang, hour):
    with _client() as client:
        soup, state = _page(client, "/sets/" + REGIONS[lang])
    if state.get("tcgRegionId") != REGION_IDS[lang]:
        raise ValueError("Unexpected TCG Collector set region")
    sets = {}
    series = None
    for node in soup.select(".set-search-result-group-title, .set-search-result-item[data-set-id]"):
        if not node.has_attr("data-set-id"):
            series = _text(node)
            continue
        key = "tcgc" + str(int(node["data-set-id"]))
        link = node.select_one(".set-logo-grid-item-name")
        name = _text(link)
        if not name:
            raise ValueError(f"Missing set name for {key}")
        count = _text(node.select_one(".progress-label")).partition("/")[2].replace(",", "")
        date = _text(node.select_one(".set-logo-grid-item-release-date"))
        try:
            released = datetime.strptime(date, "%b %d, %Y").date().isoformat()
        except ValueError:
            released = None
        sets[key] = {"id": key, "_db_key": f"{key}_{lang}", "_lang": lang, "name": name,
                     "_path": urlsplit(link["href"]).path,
                     "_series_name": series, "releaseDate": released,
                     "cardCount": {"total": int(count) if count.isdigit() else 0},
                     "abbreviation": {"official": _text(node.select_one(".set-logo-grid-item-code")) or None},
                     "images_logo": _images(node.select_one(".set-logo-grid-item-logo"))[1]}
        if not count and "coming soon" in _text(node).casefold():
            sets[key]["cards"] = []
    if not sets:
        raise ValueError("TCG Collector returned no recognizable sets")
    return sets


def sets_for(lang):
    return _set_index(lang, int(monotonic() // 3600)) if lang in REGIONS else {}


def _prices(client, ids):
    result = {}
    for start in range(0, len(ids), PRICE_BATCH_SIZE):
        batch = ids[start:start + PRICE_BATCH_SIZE]
        try:
            response = client.post(PRICE_URL, json={"cardIds": batch})
            response.raise_for_status()
        except httpx.HTTPError as error:
            record_fetch_failure(PRICE_URL, source="tcgcollector", method="POST",
                                 status=getattr(getattr(error, "response", None), "status_code", None),
                                 error_type=type(error).__name__)
            raise
        data = fetch_json(response, PRICE_URL, source="tcgcollector")
        if not isinstance(data, dict):
            raise ValueError("Invalid TCG Collector price map")
        result.update(data)
    return result


def price_details(card_keys, *, client=None):
    """One price request per 24 cards, without fetching any detail HTML."""
    ids = list(dict.fromkeys(number for key in card_keys if (number := _number(key))))
    if not ids:
        return {}
    if client is None:
        with _client() as owned_client:
            rows = _prices(owned_client, ids)
    else:
        rows = _prices(client, ids)
    return {f"tcgc{number}": rows[str(number)] for number in ids if str(number) in rows}


def _variants(state, card_id, price_rows):
    if price_rows and state["tcgCurrencyDto"]["code"] != "USD":
        raise ValueError("Unexpected TCG Collector price currency")
    types = state["idToCardVariantTypeDtoMap"]
    quotes = {row["cardVariantTypeId"]: row for row in price_rows if row.get("sourceName") == "TCGplayer"}
    detailed = []
    summary = {}
    flags = {"normal": False, "holo": False, "reverse": False, "firstEdition": False}
    for variant_id in state["cardIdToCardVariantTypeIdsMap"][str(card_id)]:
        info = types[str(variant_id)]
        label = info["name"]
        name = label.casefold()
        if "reverse holo" in name:
            finish = "reverse"
        elif "non-holo" in name or "non holo" in name:
            finish = "normal"
        elif "holo" in name:
            finish = "holo"
        elif name == "normal" or name.startswith("normal ("):
            finish = "normal"
        else:
            finish = "other"
        if finish != "other":
            flags[finish] = True
        flags["firstEdition"] |= bool(info.get("isFirstEditionPrint"))
        entry = {"variantId": f"tcgc:{variant_id}", "type": finish, "label": label}
        quote = quotes.get(variant_id, {})
        prices = {target: value / 100 for source, target in (
            ("marketPrice", "marketPrice"), ("lowSellingPrice", "lowPrice"),
            ("midSellingPrice", "midPrice"), ("highSellingPrice", "highPrice"),
        ) if type(value := quote.get(source)) is int and value > 0}
        if prices:
            entry["pricing"] = {"tcgplayer": {"unit": "USD", **prices}}
            if name in {"normal", "normal holo", "holo", "reverse holo"}:
                bucket = {"normal": "normal", "holo": "holofoil", "reverse": "reverse-holofoil"}[finish]
                summary.setdefault(bucket, prices)
        detailed.append(entry)
    return {"variants": flags, "variants_detailed": detailed, "pricing": {"tcgplayer": summary}}


def _card_tiles(soup, state, set_info, lang, set_catalogue=None):
    cards = {}
    for tile in soup.select(".card-image-grid-item[data-card-id]"):
        card_id = int(tile["data-card-id"])
        title = tile.select_one(".card-image-grid-item-link")["title"]
        printed_number = _text(tile.select_one(".card-image-grid-item-info-overlay-number"))
        number = printed_number.partition("/")[0]
        small, large = _images(tile.select_one(".card-image-grid-item-image"))
        rarity = tile.select_one(".card-rarity-symbol")
        # Prize Packs and calendars reuse the original card ID. Their tile still
        # identifies the original expansion; the listing is a membership, not a
        # replacement for that card's primary expansion.
        card_set = set_info
        symbol = tile.select_one('.card-image-grid-item-info-overlay-expansion-symbol[alt]')
        source_set_name = symbol.get('alt', '').strip() if symbol else ''
        # Reprint tiles can carry their prize-pack symbol. Their full title
        # still names the original printing and is the authoritative expansion.
        title_sets = [row for row in (set_catalogue or {}).values()
                      if title.endswith(f" ({row['name']} {printed_number})")]
        if len(title_sets) == 1:
            source_set_name = title_sets[0]['name']
        # Energy expansions often have no symbol. The full card title still
        # publishes the exact expansion and printed number; never use the WC
        # list's expansion as a substitute for that original printing.
        if (set_info or set_catalogue) and not source_set_name:
            matches = [row for row in (set_catalogue or {}).values()
                       if title.endswith(f" ({row['name']} {printed_number})")]
            if len(matches) == 1:
                source_set_name = matches[0]['name']
            elif set_info is None or set_info['name'].startswith('WC Deck '):
                raise ValueError(f'Unverified original expansion for TCG Collector card {card_id}')
        if source_set_name and (set_info is None and set_catalogue or set_info and source_set_name != set_info['name']):
            card_set = (set_catalogue or {}).get(source_set_name.casefold())
            if card_set is None:
                raise ValueError(f"Unknown original TCG Collector expansion: {source_set_name}")
        delimiter = f" ({card_set['name']} " if card_set else " ("
        name = title.rpartition(delimiter)[0] if delimiter in title and card_set else title.partition(" (")[0]
        cards[card_id] = {"id": f"tcgc{card_id}", "_lang": lang, "name": name,
                          "localId": number or None, "images_small": small, "images_large": large,
                          "rarity": rarity.get("alt") if rarity else None}
        if card_set:
            cards[card_id]["set"] = {"id": card_set["id"], "name": card_set["name"]}
    if set(cards) != set(state["cardIds"]):
        raise ValueError("TCG Collector card grid does not match its published IDs")
    return cards


def _listing(client, path, lang, *, set_info=None, set_catalogue=None, prices=True, params=None, first_page=False):
    result = {}
    page_number = 1
    while True:
        query = dict(params or {})
        if page_number > 1:
            query["page"] = page_number
        soup, state = _page(client, path, **query)
        if state.get("tcgRegionId") != REGION_IDS[lang]:
            raise ValueError("Unexpected TCG Collector card region")
        cards = _card_tiles(soup, state, set_info, lang, set_catalogue)
        if page_number > 1 and not (cards.keys() - result.keys()):
            raise ValueError("TCG Collector pagination did not advance")
        quotes = _prices(client, list(cards)) if prices else {}
        for card_id, card in cards.items():
            card.update(_variants(state, card_id, quotes.get(str(card_id), [])))
        result.update(cards)
        if first_page or not state.get("hasMultiplePages"):
            break
        next_page = str(page_number + 1)
        more_expected = set_info and len(result) < set_info["cardCount"]["total"]
        if not more_expected and not any(parse_qs(urlsplit(link["href"]).query).get("page") == [next_page]
                                         for link in soup.select('a[href*="page="]')):
            break
        page_number += 1
    return list(result.values())


def set_cards(set_id, lang, *, prices=False):
    catalogue = sets_for(lang) if _number(set_id) else {}
    info = catalogue.get(set_id)
    if not info:
        return {}
    if not info["cardCount"]["total"]:
        return {**info, "cards": []}
    with _client() as client:
        cards = _listing(client, info["_path"], lang, set_info=info,
                         set_catalogue={row['name'].casefold(): row for row in catalogue.values()}, prices=prices)
    if len(cards) < info["cardCount"]["total"]:
        raise ValueError(f"Incomplete TCG Collector set {set_id}: only {len(cards)} cards")
    return {**info, "cards": cards}


def search(name, lang, *, first_page=False):
    if lang not in REGIONS or not name:
        return []
    with _client() as client:
        return _listing(client, "/cards/" + REGIONS[lang], lang, prices=False,
                params={"nameSearch": name}, first_page=first_page)


def card_detail(card_key, lang, *, prices=True):
    card_id = _number(card_key)
    if not card_id or lang not in REGIONS:
        return None
    with _client() as client:
        try:
            soup, state = _page(client, f"/cards/{card_id}")
        except httpx.HTTPStatusError as error:
            if error.response.status_code == 404:
                return None
            raise
        if state["cardIdToTcgRegionIdMap"].get(str(card_id)) != REGION_IDS[lang]:
            return None
        footer = {_text(row.select_one(".card-info-footer-item-title")): row for row in soup.select(".card-info-footer-item")}
        def field(label):
            return _text(footer[label].select_one(".card-info-footer-item-text-container")) if label in footer else None

        set_link = footer["Expansion"].select_one('a[href^="/sets/"]')
        set_key = "tcgc" + str(int(set_link["href"].split("/")[2]))
        number, _, total = (field("Card number") or "").partition("/")
        small, large = _images(soup.select_one("#card-image-container > img"))
        detail = {"id": card_key, "_lang": lang, "name": _text(soup.select_one("#card-info-title")),
                  "localId": number or None, "set": {"id": set_key, "name": _text(set_link.select_one("#card-info-footer-item-text-expansion-name")),
                                                     "cardCount": {"official": int(total) if total.isdigit() else None}},
                  "rarity": field("Rarity"), "illustrator": field("Illustrators"),
                  "category": _text(soup.select_one(".card-type-container")) or None,
                  "stage": _text(soup.select_one('#card-evolution-status a[href*="pokemonStages"]')) or None,
                  "hp": _text(soup.select_one("#card-hit-points-value")) or None,
                  "types": [node["alt"] for node in soup.select("#card-energy-types img[alt]")] or None,
                  "images_small": small, "images_large": large}
        pokedex = footer.get("Pokédex")
        if pokedex is not None:
            dex_ids = []
            for link in pokedex.select('a[href]'):
                match = re.match(r"^/pokedex/(\d+)(?:/|$)", link["href"])
                if match and 1 <= (dex_id := int(match.group(1))) <= 1025 and dex_id not in dex_ids:
                    dex_ids.append(dex_id)
            if dex_ids:
                detail["dexId"] = dex_ids
        quotes = _prices(client, [card_id]) if prices else {}
        detail.update(_gameplay(soup))
        detail.update(_variants(state, card_id, quotes.get(str(card_id), [])))
        return detail
