"""Resumable public-catalogue audit; one paced listing request covers 120 cards."""

import json
from datetime import datetime, timezone
from pathlib import Path

from services import tcgcollector as collector


def audit_assignments(languages, directory, progress=lambda **values: None):
    directory = Path(directory)
    directory.mkdir(parents=True, exist_ok=True)
    result = {'verified_at': datetime.now(timezone.utc).isoformat(), 'languages': {}, 'cards': {}, 'sets': {}}
    for language in languages:
        catalogue_path = directory / f'{language}-sets.json'
        if catalogue_path.is_file():
            catalogue = json.loads(catalogue_path.read_text(encoding='utf-8'))
        else:
            catalogue = collector.sets_for(language)
            catalogue_path.write_text(json.dumps(catalogue), encoding='utf-8')
        names = {}
        for row in catalogue.values():
            name = row['name'].casefold()
            if name in names:
                raise ValueError(f'Ambiguous source expansion name: {row["name"]}')
            names[name] = row
        result['sets'].update({f'{key}_{language}': {'tcg_set_id': key, 'lang': language, 'name': row['name'],
            'release_date': row.get('releaseDate'), 'series': row.get('_series_name'), 'total': row['cardCount']['total'],
            'abbreviation': row.get('abbreviation', {}).get('official')} for key, row in catalogue.items()})
        seen, total, page = {}, None, 1
        with collector._client() as client:
            while total is None or len(seen) < total:
                checkpoint = directory / f'{language}-{page:04d}.json'
                if checkpoint.is_file():
                    data = json.loads(checkpoint.read_text(encoding='utf-8'))
                else:
                    soup, state = collector._page(client, '/cards/' + collector.REGIONS[language], **({'page': page} if page > 1 else {}))
                    if state['tcgRegionId'] != collector.REGION_IDS[language]:
                        raise ValueError('Unexpected catalogue language')
                    cards = collector._card_tiles(soup, state, None, language, names)
                    data = {'total': state['totalCardCount'], 'cards': [{'id': row['id'], 'set_id': row['set']['id']} for row in cards.values()]}
                    checkpoint.write_text(json.dumps(data), encoding='utf-8')
                if total is not None and data['total'] != total:
                    raise ValueError('Catalogue changed during audit; use a new checkpoint directory')
                total = data['total']
                prior = len(seen)
                for card in data['cards']:
                    key = card['id'] + '_' + language
                    if key in seen and seen[key] != card['set_id']:
                        raise ValueError('Conflicting expansion for ' + key)
                    seen[key] = card['set_id']
                if total and len(seen) == prior:
                    raise ValueError('Catalogue pagination stopped advancing')
                progress(language=language, current=len(seen), total=total, page=page)
                page += 1
        result['languages'][language] = len(seen)
        result['cards'].update(seen)
    (directory / 'verified.json').write_text(json.dumps(result, ensure_ascii=False, indent=2, sort_keys=True), encoding='utf-8')
    return result
