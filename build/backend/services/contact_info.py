import json
import re
from urllib.parse import quote, urlsplit
from models import Setting

KEY = 'contact_info'
KINDS = ('discord', 'email', 'instagram')


def normalize(kind, value):
    value = value.strip()
    if not value:
        return ''
    if len(value) > 254 or any(character in value for character in '\r\n\t<>'):
        raise ValueError('Contact information contains unsupported characters')
    if kind == 'email':
        if not re.fullmatch(r'[A-Za-z0-9.!#$%&\'*+/=?^_`{|}~-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}', value) or '?' in value:
            raise ValueError('Enter a valid email address')
    elif kind == 'instagram':
        if value.startswith('https://'):
            url = urlsplit(value)
            if url.hostname not in {'instagram.com', 'www.instagram.com'} or url.query or url.fragment:
                raise ValueError('Use an Instagram username or profile URL')
            value = url.path.strip('/')
        value = value.lstrip('@')
        if not re.fullmatch(r'[A-Za-z0-9_.]{1,30}', value):
            raise ValueError('Use an Instagram username or profile URL')
    elif kind == 'discord':
        if re.fullmatch(r'\d{17,20}', value):
            return 'https://discord.com/users/' + value
        if value.startswith('https://'):
            if not re.fullmatch(r'https://(?:discord\.com/users/\d+|discord\.gg/[A-Za-z0-9-]+)', value):
                raise ValueError('Use a Discord username, profile URL, or discord.gg invite')
        elif not re.fullmatch(r'[A-Za-z0-9_.# -]{2,80}', value):
            raise ValueError('Use a Discord username, profile URL, or discord.gg invite')
    return value


def read(db):
    row = db.get(Setting, KEY)
    try:
        data = json.loads(row.value) if row else {}
    except (TypeError, ValueError):
        data = {}
    if not isinstance(data, dict):
        data = {}
    return {kind: {'value': str(item.get('value', '')), 'visible': item.get('visible') is True}
            for kind in KINDS for item in [data.get(kind) if isinstance(data.get(kind), dict) else {}]}


def public(db):
    result = []
    for kind, item in read(db).items():
        if not item['visible'] or not item['value']:
            continue
        try:
            value = normalize(kind, item['value'])
        except ValueError:
            continue
        href = 'mailto:' + quote(value, safe='@.+') if kind == 'email' else 'https://www.instagram.com/' + value + '/' if kind == 'instagram' else value if value.startswith('https://') else None
        result.append({'kind': kind, 'value': value, 'href': href})
    return {'contacts': result}
