"""Live, validated filter definitions. Saved views never write inventory."""
import datetime as dt
import json
import secrets
from decimal import Decimal
from typing import Literal

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, model_validator
from sqlalchemy import func, or_, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import joinedload, selectinload

from models import Binder, BinderCard, Card, CardVariant, ChecklistEntry, Set, Setting, Shop, ShopOffer
from services import pricecharting_prices as storage, shopping_cart as cart
from services.catalogue_prices import PricingContext
from services.checklists import card_payload, get_list, variant_options
from services.card_numbers import natural_card_number_key
from services.shop_queries import CONDITION_ORDER

PREFIX = 'saved_view:'
SHARES = 'saved_view_share:'
EXPIRY = 'saved_view_expiry:'
Sort = Literal[
    'release_desc',
    'release_asc',
    'number_asc',
    'number_desc',
    'name_asc',
    'name_desc',
    'price_asc',
    'price_desc',
    'shop_price_asc',
    'shop_price_desc',
    'best_deal',
]


VALID_SHOP_CONDITIONS = set(CONDITION_ORDER)


class Source(BaseModel):
    model_config = ConfigDict(extra='forbid')
    label: str = Field('', max_length=60)
    enabled: bool = True
    exclude: bool = False
    scope: Literal['catalogue', 'collection', 'list', 'pokedex'] = 'catalogue'
    set_id: str | None = Field(None, min_length=1, max_length=255)
    set_ids: list[str] = Field(default_factory=list, max_length=50)
    list_id: int | None = Field(None, ge=1)
    list_ids: list[int] = Field(default_factory=list, max_length=50)
    language: str = Field('en', max_length=10)
    q: str = Field('', max_length=255)
    status: Literal['all', 'collection', 'owned', 'missing', 'missing_preferred', 'for_trade', 'hidden'] = 'all'
    generation: int | None = Field(None, ge=1, le=9)
    mode: Literal['grouped', 'forms'] = 'grouped'
    form_family: Literal['all', 'base', 'mega', 'alola', 'galar', 'hisui', 'paldea'] = 'all'
    variant: str = Field('', max_length=100)
    rarities: list[str] = Field(default_factory=list, max_length=50)
    min_price: Decimal | None = Field(None, ge=0, le=Decimal('999999999.9999'), decimal_places=4)
    max_price: Decimal | None = Field(None, ge=0, le=Decimal('999999999.9999'), decimal_places=4)
    price_source: Literal['market', 'shop'] = 'market'
    min_number: str | None = Field(None, pattern=r'^[A-Za-z0-9]{1,30}$')
    max_number: str | None = Field(None, pattern=r'^[A-Za-z0-9]{1,30}$')
    price_currency: str = Field('EUR', pattern=r'^[A-Z]{3}$')
    shop_availability: Literal['all', 'any', 'selected'] = 'all'
    shop_ids: list[int] = Field(default_factory=list, max_length=50)
    shop_conditions: list[str] = Field(default_factory=list, max_length=10)
    shop_below_market: bool = False
    public_only: bool = False

    def effective_set_ids(self) -> list[str]:
        if self.set_ids:
            return list(self.set_ids)
        return [self.set_id] if self.set_id else []

    def effective_list_ids(self) -> list[int]:
        if self.list_ids:
            return list(self.list_ids)
        return [self.list_id] if self.list_id else []

    @model_validator(mode='after')
    def valid(self):
        from services.tcgdex_languages import SUPPORTED_TCGDEX_LANGUAGES
        self.label = (self.label or '').strip()
        if self.language != 'all' and self.language not in SUPPORTED_TCGDEX_LANGUAGES:
            raise ValueError('Unsupported card language')

        cleaned_sets: list[str] = []
        for raw_set in ([self.set_id] if self.set_id else []) + list(self.set_ids or []):
            token = str(raw_set or '').strip()
            if token and len(token) <= 255 and token not in cleaned_sets:
                cleaned_sets.append(token)
        if len(cleaned_sets) > 50:
            raise ValueError('Choose at most 50 sets per filter')
        if self.scope in {'catalogue', 'collection'}:
            self.set_ids = cleaned_sets
            self.set_id = cleaned_sets[0] if len(cleaned_sets) == 1 else None
        else:
            if cleaned_sets and self.scope == 'pokedex':
                raise ValueError('Use Pokedex ownership filters without a source set or list')
            self.set_ids = []
            self.set_id = None

        cleaned_lists: list[int] = []
        for raw_lid in ([self.list_id] if self.list_id else []) + list(self.list_ids or []):
            if isinstance(raw_lid, int) and raw_lid >= 1 and raw_lid not in cleaned_lists:
                cleaned_lists.append(raw_lid)
        if len(cleaned_lists) > 50:
            raise ValueError('Choose at most 50 lists per filter')
        if self.scope == 'list':
            if not cleaned_lists:
                raise ValueError('Choose a source list')
            self.list_ids = cleaned_lists
            self.list_id = cleaned_lists[0] if len(cleaned_lists) == 1 else None
        else:
            if cleaned_lists and self.scope == 'pokedex':
                raise ValueError('Use Pokedex ownership filters without a source set or list')
            self.list_ids = []
            self.list_id = None

        if self.scope == 'pokedex':
            if self.language == 'all':
                raise ValueError('Choose one language for a Pokedex view')
            if self.status not in {'all', 'owned', 'missing', 'missing_preferred'}:
                raise ValueError('Use Pokedex ownership filters without a source set or list')
        elif self.status == 'missing_preferred':
            raise ValueError('Missing preferred cards is a Pokedex filter')

        cleaned_rarities: list[str] = []
        for raw_rarity in self.rarities or []:
            token = str(raw_rarity or '').strip()
            if token and len(token) <= 80 and token.casefold() not in {r.casefold() for r in cleaned_rarities}:
                cleaned_rarities.append(token)
        self.rarities = cleaned_rarities

        if self.min_price is not None and self.max_price is not None and self.min_price > self.max_price:
            raise ValueError('Minimum price must not exceed maximum price')
        if self.min_number is not None or self.max_number is not None:
            if self.scope != 'collection':
                raise ValueError('Card-number ranges are available only for official collections')
            if self.min_number and self.max_number and natural_card_number_key(self.min_number) > natural_card_number_key(self.max_number):
                raise ValueError('First card number must not exceed last card number')

        cleaned_shops = sorted({int(sid) for sid in self.shop_ids if isinstance(sid, int) and sid >= 1})
        cleaned_conditions = [
            code for code in CONDITION_ORDER
            if code in {str(c or '').strip().upper() for c in (self.shop_conditions or [])}
        ]
        if self.shop_availability == 'selected':
            if not cleaned_shops:
                raise ValueError('Choose at least one shop')
            self.shop_ids = cleaned_shops
            self.shop_conditions = cleaned_conditions
        elif self.shop_availability == 'any':
            self.shop_ids = []
            self.shop_conditions = cleaned_conditions
        else:
            self.shop_ids = []
            self.shop_conditions = []
            self.price_source = 'market'
            self.shop_below_market = False
        return self


def has_enabled_include(node: 'Definition') -> bool:
    if node.operation == 'source':
        return bool(node.source and node.source.enabled and not node.source.exclude)
    return any(has_enabled_include(child) for child in node.operands)


class Definition(BaseModel):
    model_config = ConfigDict(extra='forbid')
    operation: Literal['source', 'any', 'all'] = 'source'
    source: Source | None = None
    operands: list['Definition'] = Field(default_factory=list, max_length=20)
    deduplicate: bool = True
    sort: Sort = 'release_desc'

    @model_validator(mode='after')
    def valid(self):
        if self.operation == 'source':
            if self.source is None or self.operands:
                raise ValueError('A source view requires one filter source')
        else:
            if self.source is not None or len(self.operands) < 2:
                raise ValueError('A merged view requires at least two views')
            if not has_enabled_include(self):
                raise ValueError('Keep at least one enabled include filter')
        def size(node):
            children = [size(child) for child in node.operands]
            return (sum(count for count, _ in children), 1 + max(depth for _, depth in children)) if children else (1, 1)
        count, depth = size(self)
        if count > 20 or depth > 5:
            raise ValueError('Use at most 20 filter sources and five merge levels')
        return self


def validate_root_definition(definition: Definition) -> Definition:
    if not has_enabled_include(definition):
        raise ValueError('Keep at least one enabled include filter')
    return definition


class ViewBody(BaseModel):
    model_config = ConfigDict(extra='forbid')
    name: str = Field(min_length=1, max_length=80)
    definition: Definition
    revision: int = Field(0, ge=0, strict=True)
    is_public: bool | None = Field(None, strict=True)
    is_favorite: bool | None = Field(None, strict=True)

    @model_validator(mode='after')
    def named(self):
        self.name = self.name.strip()
        if not self.name:
            raise ValueError('Enter a view name')
        validate_root_definition(self.definition)
        return self


def _key(user_id, view_id):
    return f'{PREFIX}{user_id}:{view_id}'


def listing(db, user_id):
    rows = db.query(Setting.value).filter(Setting.key.startswith(f'{PREFIX}{user_id}:', autoescape=True))
    return sorted(
        (_admin_metadata(json.loads(value)) for value, in rows),
        key=lambda view: (not bool(view.get('is_favorite')), view['name'].casefold()),
    )


def public_listing(db, owner):
    result = []
    for view in listing(db, owner.id):
        if not view.get('is_public', True):
            continue
        try:
            definition = public_definition(db, Definition.model_validate(view['definition']), owner)
        except (HTTPException, ValueError):
            continue  # Publication never grants access to private source lists.
        result.append({'id': view['id'], 'name': view['name'], 'definition': definition.model_dump(mode='json'),
                       'creator_type': 'admin', 'is_public': True, 'is_favorite': bool(view.get('is_favorite', False))})
    return result


def _admin_metadata(value):
    # These records can only be created through the authenticated admin API.
    # Older versions stored an edit time, not the original creation time.
    return {**value, 'creator_type': 'admin', 'created_at': value.get('created_at'), 'is_favorite': bool(value.get('is_favorite', False))}


def detail(db, user_id, view_id):
    value = storage.read(db, _key(user_id, view_id), None)
    if value is None:
        raise HTTPException(404, 'Saved view not found')
    return _admin_metadata(value)


def save(db, user_id, body, view_id=None, *, commit=True):
    creating = view_id is None
    if creating and db.query(Setting).filter(Setting.key.startswith(f'{PREFIX}{user_id}:', autoescape=True)).count() >= 100:
        raise HTTPException(422, 'You can save up to 100 views')
    view_id = view_id or secrets.token_urlsafe(12)
    key = _key(user_id, view_id)
    stored = db.get(Setting, key)
    previous = detail(db, user_id, view_id) if not creating else None
    if previous and previous['revision'] != body.revision:
        raise HTTPException(409, 'This view changed in another window. Reload before saving.')
    now = dt.datetime.now(dt.timezone.utc).isoformat()
    result = {'id': view_id, 'name': body.name, 'definition': body.definition.model_dump(mode='json'),
              'creator_type': 'admin', 'created_at': previous.get('created_at') if previous else now,
              'revision': body.revision + 1, 'updated_at': now,
              'is_public': body.is_public if body.is_public is not None else previous.get('is_public', True) if previous else True,
              'is_favorite': body.is_favorite if body.is_favorite is not None else previous.get('is_favorite', False) if previous else False}
    encoded = json.dumps(result)
    try:
        if stored:
            changed = db.execute(update(Setting).where(Setting.key == key, Setting.value == stored.value).values(value=encoded).execution_options(synchronize_session=False)).rowcount
            if changed != 1:
                raise HTTPException(409, 'This view changed in another window. Reload before saving.')
        else:
            db.add(Setting(key=key, value=encoded))
        db.commit() if commit else db.flush()
    except IntegrityError:
        db.rollback()
        raise HTTPException(409, 'This view changed in another window. Reload before saving.') from None
    return result


def remove(db, user_id, view_id, revision):
    stored = db.get(Setting, _key(user_id, view_id))
    if stored is None:
        raise HTTPException(404, 'Saved view not found')
    value = json.loads(stored.value)
    if value['revision'] != revision:
        raise HTTPException(409, 'This view changed in another window. Reload before deleting.')
    changed = db.query(Setting).filter(Setting.key == _key(user_id, view_id), Setting.value == stored.value).delete(synchronize_session=False)
    if changed != 1:
        db.rollback()
        raise HTTPException(409, 'This view changed in another window. Reload before deleting.')
    db.commit()


def leaves(definition):
    return [definition.source] if definition.operation == 'source' else [source for node in definition.operands for source in leaves(node)]


def public_definition(db, definition, owner, *, publishing=False):
    result = definition.model_copy(deep=True)
    for source in leaves(result):
        source.public_only = True
        if source.scope == 'pokedex':
            from services.pokedex_visibility import reader
            try:
                reader(db, None, source.language)
            except HTTPException:
                if publishing:
                    raise HTTPException(422, 'Publish the Pokedex before sharing a live Pokedex view, or share a cart snapshot.') from None
                raise
        if source.scope == 'list':
            for list_id in source.effective_list_ids():
                try:
                    binder = get_list(db, owner.id, list_id, public_only=True)
                except HTTPException:
                    if publishing:
                        raise HTTPException(422, 'Publish the source binder/graded collection before sharing a live view, or share it as a cart snapshot.') from None
                    raise
                if binder.binder_type not in {'binder', 'graded'}:
                    raise HTTPException(422, 'Share decks as a cart snapshot; live links require a published binder or graded collection')
        if source.shop_availability == 'selected' and source.shop_ids:
            visible_shops = {
                sid for (sid,) in db.query(Shop.id).filter(
                    Shop.id.in_(source.shop_ids),
                    Shop.is_public.is_(True),
                    Shop.is_hidden.is_(False),
                )
            }
            if publishing and len(visible_shops) != len(set(source.shop_ids)):
                raise HTTPException(422, 'Publish the selected shop(s) before sharing a live view filtered by them.')
    return result


def share(db, owner, body, *, user=None, view_id=None):
    view = None
    if view_id:
        if not user:
            raise HTTPException(401, 'Log in to share a saved admin view')
        view = detail(db, user.id, view_id)
        if not view.get('is_public', True):
            raise HTTPException(422, 'Make this view visible before creating a live link, or share a cart snapshot.')
        body = ViewBody(name=view['name'], definition=view['definition'], revision=view['revision'])
    definition = public_definition(db, body.definition, owner, publishing=True)
    now = dt.datetime.now(dt.timezone.utc)
    expires = None if user else now + dt.timedelta(days=7)
    # Indexed, bounded expiry cleanup; live admin references have no expiry.
    expired = db.query(Setting).filter(Setting.key.startswith(EXPIRY, autoescape=True), Setting.key <= EXPIRY + f'{int(now.timestamp()):010d}:~').order_by(Setting.key).limit(100).all()
    for row in expired:
        db.query(Setting).filter(Setting.key == SHARES + row.value).delete(synchronize_session=False)
        db.delete(row)
    token = secrets.token_urlsafe(24)
    value = {'name': body.name, 'definition': definition.model_dump(mode='json'), 'owner_id': owner.id,
             'view_id': view_id, 'expires_at': expires.isoformat() if expires else None,
             'creator_type': 'admin' if user else 'public',
             'created_at': view.get('created_at') if view else now.isoformat()}
    storage.write(db, SHARES + token, value)
    if expires:
        db.add(Setting(key=EXPIRY + f'{int(expires.timestamp()):010d}:' + token, value=token))
    db.commit()
    return {'token': token, 'expires_at': value['expires_at']}


def shared(db, owner, token, *, include_private=False):
    record = storage.read(db, SHARES + token, None)
    if not record or record.get('expires_at') and storage.checked_time(record['expires_at']) <= dt.datetime.now(dt.timezone.utc):
        raise HTTPException(404, 'This view link is unavailable or has expired')
    if record.get('view_id'):
        record = {**record, **detail(db, record['owner_id'], record['view_id'])}
        if not include_private and not record.get('is_public', True):
            raise HTTPException(404, 'This view link is unavailable')
    definition = public_definition(db, Definition.model_validate(record['definition']), owner)
    # Legacy shares distinguish admin/guest creators by their permanent/expiring
    # lifetime. Do not confuse owner_id (the catalogue owner) with the creator.
    creator = record.get('creator_type') or ('public' if record.get('expires_at') else 'admin')
    result = {'name': record['name'], 'definition': definition.model_dump(mode='json'),
              'expires_at': record['expires_at'], 'creator_type': creator, 'is_public': record.get('is_public', True)}
    if include_private:
        result['created_at'] = record.get('created_at')
        result['view_id'] = record.get('view_id')
    return result


def adopt(db, owner, token):
    """Transfer control of an existing public link to the admin's saved view."""
    stored = db.get(Setting, SHARES + token)
    previous = stored.value if stored else None
    record = storage.read(db, SHARES + token, None)
    if not record or record.get('expires_at') and storage.checked_time(record['expires_at']) <= dt.datetime.now(dt.timezone.utc):
        raise HTTPException(404, 'This view link is unavailable or has expired')
    if record.get('view_id') or record.get('creator_type') == 'admin' or not record.get('expires_at'):
        raise HTTPException(409, 'This view already belongs to an admin')
    definition = public_definition(db, Definition.model_validate(record['definition']), owner, publishing=True)
    result = save(db, owner.id, ViewBody(name=record['name'], definition=definition, is_public=True), commit=False)
    # Preserve the public link and its original creation date. Ownership and
    # private sources are never imported from an untrusted definition.
    result['created_at'] = record.get('created_at') or result['created_at']
    storage.write(db, _key(owner.id, result['id']), result)
    record.update(owner_id=owner.id, view_id=result['id'], creator_type='admin', expires_at=None)
    changed = db.execute(update(Setting).where(Setting.key == SHARES + token, Setting.value == previous).values(value=json.dumps(record)).execution_options(synchronize_session=False)).rowcount
    if changed != 1:
        db.rollback()
        raise HTTPException(409, 'This view changed in another window. Reload before adopting.')
    db.query(Setting).filter(Setting.key.startswith(EXPIRY, autoescape=True), Setting.value == token).delete(synchronize_session=False)
    db.commit()
    return result


def _inventory(db, owner, query, binder=None):
    from services.collection_hidden_cards import hidden_key, hidden_keys
    from services.checklist_quantities import _targets, _key as target_key
    rows = db.query(ChecklistEntry.id, ChecklistEntry.binder_id, ChecklistEntry.variant_id, ChecklistEntry.required_quantity,
                    ChecklistEntry.owned_quantity, CardVariant.card_id, CardVariant.normalized_name, Binder.catalogue_set_id, Binder.binder_type).join(
        CardVariant, ChecklistEntry.variant_id == CardVariant.id).join(Binder, ChecklistEntry.binder_id == Binder.id).filter(
        Binder.user_id == owner.id, CardVariant.card_id.in_(query.with_entities(Card.id)))
    rows = rows.filter(Binder.id == binder.id) if binder else rows.filter(Binder.binder_type == 'collection')
    hidden = hidden_keys(db, owner.id)
    targets = _targets(db, owner.id)
    result = {}
    for entry_id, binder_id, variant_id, required, owned, card_id, variant_key, set_id, kind in rows:
        is_hidden = kind == 'collection' and hidden_key(set_id, binder_id, card_id, variant_key) in hidden
        required = 1 if kind == 'collection' else targets.get(target_key(binder_id, variant_id), required) if kind == 'binder' and owned >= required else required
        key = (card_id, variant_key)
        if key in result:
            result[key]['owned_quantity'] += owned
            result[key]['is_hidden'] &= is_hidden
        else:
            result[key] = {'owned_quantity': owned, 'required_quantity': required, 'is_hidden': is_hidden, 'entry_id': entry_id}
    return result


def _identity_rows(db, query, *, public=False, collection_set=None):
    """Read variant identities without decoding price JSON for the whole catalogue."""
    from services.catalogue_membership import collection_variant_matches
    from services.checklists import confirmed_variant_definitions
    variants = db.query(CardVariant.card_id, CardVariant.normalized_name, CardVariant.name, CardVariant.is_custom, Card.set_id).select_from(
        CardVariant).join(Card, CardVariant.card_id == Card.id).filter(Card.id.in_(query.with_entities(Card.id)))
    if public:
        variants = variants.filter(CardVariant.is_custom.is_not(True))
    rows, stored = [], set()
    def append(card_id, key, name, custom, primary):
        stored.add((card_id, key))
        if collection_set and not collection_variant_matches(collection_set, name, primary_set_id=primary, custom=custom):
            return
        rows.append({'card_id': card_id, 'variant_key': key, 'variant': name, 'is_custom_variant': bool(custom), 'price': None})
    for card_id, key, name, custom, primary in variants:
        append(card_id, key, name, custom, primary)
    # In-progress/new imports can still expose confirmed, not-yet-frozen variants.
    for card in query.filter(Card.official_variants_locked.is_not(True)).options(selectinload(Card.checklist_variants), joinedload(Card.set_ref)):
        for variant in confirmed_variant_definitions(card):
            if (card.id, variant['key']) not in stored:
                append(card.id, variant['key'], variant['name'], False, card.set_id)
    return rows


def _pokedex_rows(db, source, owner, *, public=False, quotes_required=False):
    """Read only preferred printings, without scanning all catalogue ownership."""
    from services.pokedex import _matches_search
    from services.pokedex_forms import get_entry
    from services.pokedex_preferences import load_preferences, preferred_cards, card_matches_entry
    if public:
        from services.pokedex_visibility import reader
        reader(db, None, source.language)
    preferences = load_preferences(db, owner.id, source.language, source.mode)
    cards = preferred_cards(db, owner.id, source.language, preferences, with_variants=True)
    # One confirmed default variant per preferred printing, as in the existing
    # Pokedex-to-cart action. A Pokemon without a valid preference is omitted.
    pricing = PricingContext(db, currency=source.price_currency)
    pricing.prepare(cards.values())
    rows = []
    for entry_id, preference in preferences.items():
        entry = get_entry(entry_id)
        card = cards.get(preference.get('preferred_card_id'))
        if not entry or not card or not card_matches_entry(card, entry_id, source.mode):
            continue
        if source.generation and entry['generation'] != source.generation:
            continue
        if source.mode == 'forms' and source.form_family != 'all' and entry.get('form_family') != source.form_family:
            continue
        if not _matches_search(entry, source.q):
            continue
        owned = preference.get('owned') is True
        if source.status == 'owned' and not owned or source.status in {'missing', 'missing_preferred'} and owned:
            continue
        variants = [variant for variant in variant_options(card, pricing=pricing) if not variant['is_custom']]
        if not variants:
            continue
        variant = variants[0]
        quote = variant['price_quote']
        rows.append({'card_id': card.id, 'variant_key': variant['key'], 'variant': variant['name'], 'is_custom_variant': False,
                     'price': quote.get('amount') if quote else None, 'owned_quantity': int(owned), 'required_quantity': 1, 'is_hidden': False,
                     **({'_summary_quote': quote} if quotes_required else {})})
    # Pokedex search already matched species/form names above.
    filters = source.model_copy(update={'q': '', 'status': 'missing' if source.status == 'missing_preferred' else source.status})
    return _filter(db, filters, rows, public=public)


def _source_rows_for_single_list(db, source, list_id, owner, base_query, *, public=False, prices_required=False, quotes_required=False):
    from services.catalogue_price_ordering import price_sorted_page
    binder = get_list(db, owner.id, list_id, public_only=public)
    if binder.binder_type == 'graded':
        from services import graded_collections as graded
        pricing = PricingContext(db, currency=source.price_currency)
        records = db.query(BinderCard.id, BinderCard.card_id, BinderCard.required_quantity).filter(
            BinderCard.binder_id == binder.id, BinderCard.card_id.in_(base_query.with_entities(Card.id))).all()
        keys = [graded.PREFIX + str(entry_id) for entry_id, _, _ in records]
        metadata = {}
        for start in range(0, len(keys), 800):
            for key, value in db.query(Setting.key, Setting.value).filter(Setting.key.in_(keys[start:start + 800])):
                metadata[key] = json.loads(value)
        needs_prices = prices_required or source.shop_below_market or (source.price_source == 'market' and (source.min_price is not None or source.max_price is not None))
        price_cards = {card.id: card for card in base_query.options(selectinload(Card.checklist_variants), joinedload(Card.set_ref)).filter(
            Card.id.in_({card_id for _, card_id, _ in records}))} if needs_prices else {}
        custom_ids = {key for key, in db.query(CardVariant.id).filter(CardVariant.is_custom.is_(True))}
        rows = []
        for entry_id, card_id, quantity in records:
            data = metadata.get(graded.PREFIX + str(entry_id), {})
            custom = data.get('variant_id') in custom_ids
            if public and custom:
                continue
            price_card = price_cards.get(card_id)
            amount = (graded.manual_quote(data, pricing) or pricing.graded(price_card, data.get('variant', 'Normal'), data.get('company', 'PSA'), data.get('grade', '10'), data.get('special', 'standard'))) if price_card is not None else None
            rows.append({'card_id': card_id, 'variant_key': data.get('variant_key', 'normal'), 'variant': data.get('variant', 'Normal'),
                         'price': amount.get('amount') if amount else None, 'kind': 'graded', 'company': data.get('company', 'PSA'),
                         'grade': data.get('grade', '10'), 'special': data.get('special', 'standard'), 'owned_quantity': quantity,
                         'required_quantity': quantity, 'is_hidden': False, 'entry_id': entry_id, 'is_custom_variant': custom,
                         **({'_summary_quote': amount} if quotes_required else {}),
                         '_search': f"{data.get('company', '')} {data.get('grade', '')} {data.get('certificate', '')}"})
        return _filter(db, source, rows, public=public)

    query = base_query.filter(Card.id.in_(db.query(CardVariant.card_id).join(ChecklistEntry).filter(ChecklistEntry.binder_id == binder.id)))
    inventory = _inventory(db, owner, query, binder)
    needs_prices = prices_required or source.shop_below_market or (source.price_source == 'market' and (source.min_price is not None or source.max_price is not None))
    rows = price_sorted_page(db, query, PricingContext(db, currency=source.price_currency), page=1, page_size=1, public=public,
                             collection_set=None, variant_rows=True, include_quotes=quotes_required) if needs_prices else _identity_rows(db, query, public=public, collection_set=None)
    rows = [row for row in rows if (row['card_id'], row['variant_key']) in inventory]
    for row in rows:
        row.update(inventory.get((row['card_id'], row['variant_key']), {'owned_quantity': 0, 'required_quantity': 1, 'is_hidden': False}))
    return _filter(db, source, rows, public=public)


def _source_rows(db, source, owner, *, public=False, prices_required=False, quotes_required=False):
    from services.card_visibility import visible_any_card_filter
    from services.catalogue_membership import set_card_filter
    from services.catalogue_price_ordering import price_sorted_page
    public = public or source.public_only
    if source.scope == 'pokedex':
        return _pokedex_rows(db, source, owner, public=public, quotes_required=quotes_required)
    query = cart.public_cards(db) if public else db.query(Card).filter(visible_any_card_filter(db, owner.id, source.language))
    if source.language != 'all':
        query = query.filter(Card.lang == source.language)

    if source.scope == 'list':
        combined = {}
        for lid in source.effective_list_ids():
            for key, row in _source_rows_for_single_list(
                db, source, lid, owner, query, public=public, prices_required=prices_required, quotes_required=quotes_required
            ).items():
                combined.setdefault(key, row)
        return combined

    collection_sets = []
    for sid in source.effective_set_ids():
        cset = db.get(Set, sid)
        if cset is None:
            raise HTTPException(404, 'Source collection is unavailable')
        collection_sets.append(cset)
    if len(collection_sets) == 1:
        collection_set = collection_sets[0]
        query = query.filter(set_card_filter(db, collection_set))
    elif len(collection_sets) > 1:
        collection_set = None
        query = query.filter(or_(*(set_card_filter(db, s) for s in collection_sets)))
    else:
        collection_set = None

    if source.q.strip() and source.scope == 'catalogue':
        term = '%' + source.q.strip() + '%'
        query = query.filter(or_(Card.name.ilike(term), Card.number.ilike(term), Card.id.ilike(term)))

    binder = None
    if source.scope == 'collection' and collection_set:
        binder = db.query(Binder).filter_by(user_id=owner.id, catalogue_set_id=collection_set.id, binder_type='collection').first()
    inventory = {} if source.scope == 'collection' and collection_set and binder is None else _inventory(db, owner, query, binder)
    needs_prices = prices_required or source.shop_below_market or (source.price_source == 'market' and (source.min_price is not None or source.max_price is not None))
    rows = price_sorted_page(db, query, PricingContext(db, currency=source.price_currency), page=1, page_size=1, public=public,
                             collection_set=collection_set, variant_rows=True, include_quotes=quotes_required) if needs_prices else _identity_rows(db, query, public=public, collection_set=collection_set)
    for row in rows:
        row.update(inventory.get((row['card_id'], row['variant_key']), {'owned_quantity': 0, 'required_quantity': 1, 'is_hidden': False}))
    return _filter(db, source, rows, public=public)


def _shop_matched_offers(db, source, ids, *, public=False):
    if source.shop_availability == 'all' or not ids:
        return None
    exact_prices: dict[tuple[str, str], list[tuple[float | None, str]]] = {}
    card_prices: dict[str, list[tuple[float | None, str]]] = {}
    require_public = bool(public or source.public_only)
    conditions = [code.upper() for code in (source.shop_conditions or []) if code]
    for start in range(0, len(ids), 700):
        query = (
            db.query(ShopOffer.card_id, ShopOffer.variant_key, ShopOffer.price, ShopOffer.currency)
            .join(Shop, Shop.id == ShopOffer.shop_id)
            .filter(
                ShopOffer.card_id.in_(ids[start:start + 700]),
                ShopOffer.is_active.is_(True),
                ShopOffer.quantity > 0,
                ShopOffer.category == 'singles',
                Shop.is_hidden.is_(False),
            )
        )
        if require_public:
            query = query.filter(Shop.is_public.is_(True))
        if source.shop_availability == 'selected':
            query = query.filter(ShopOffer.shop_id.in_(source.shop_ids))
        if conditions:
            query = query.filter(func.upper(ShopOffer.condition).in_(conditions))
        for card_id, variant_key, price, currency in query.all():
            entry = (price, currency or 'EUR')
            if variant_key is None:
                card_prices.setdefault(card_id, []).append(entry)
            else:
                exact_prices.setdefault((card_id, variant_key), []).append(entry)
    return exact_prices, card_prices


def _filter(db, source, rows, *, public=False):
    ids = list({row['card_id'] for row in rows})
    names = {}
    numbers = {}
    rarities_by_card = {}
    shop_match = _shop_matched_offers(db, source, ids, public=public)
    need_card_meta = bool(source.q.strip() or source.min_number or source.max_number or source.rarities)
    for start in range(0, len(ids) if need_card_meta else 0, 700):
        keys = ids[start:start + 700]
        for key, name, number, rarity in db.query(Card.id, Card.name, Card.number, Card.rarity).filter(Card.id.in_(keys)):
            names[key] = f'{name} {number} {key}'.casefold()
            numbers[key] = str(number or '').split('/')[0].strip()
            rarities_by_card[key] = (rarity or '').strip().casefold()

    rarity_filter = {r.casefold() for r in (source.rarities or [])}
    shop_currency_factors: dict[str, Decimal | None] = {}
    need_shop_conversion = (source.price_source == 'shop' and (source.min_price is not None or source.max_price is not None)) or source.shop_below_market
    if need_shop_conversion:
        target_ctx = PricingContext(db, currency=source.price_currency)
        def convert_shop_price(amount, currency):
            if amount is None:
                return None
            cur = (currency or 'EUR').upper()
            if cur == source.price_currency:
                return Decimal(str(amount)).quantize(Decimal('0.01'))
            if cur not in shop_currency_factors:
                quote = target_ctx.quote((Decimal(1), cur, 'Saved view shop price filter'))
                exact = target_ctx.exact.get(id(quote)) if quote else None
                raw_factor = exact[1]['amount'] if exact else quote.get('amount') if quote else None
                shop_currency_factors[cur] = Decimal(str(raw_factor)) if raw_factor is not None else None
            factor = shop_currency_factors[cur]
            if factor is None:
                return None
            return (Decimal(str(amount)) * factor).quantize(Decimal('0.01'))
    else:
        convert_shop_price = None

    result = {}
    for row in rows:
        matched_shop_entries = None
        if shop_match is not None:
            exact_prices, card_prices = shop_match
            exact = exact_prices.get((row['card_id'], row['variant_key']), [])
            card_lvl = card_prices.get(row['card_id'], [])
            if not exact and not card_lvl:
                continue
            matched_shop_entries = exact + card_lvl
        if rarity_filter and rarities_by_card.get(row['card_id'], '') not in rarity_filter:
            continue
        if source.min_number or source.max_number:
            number = numbers.get(row['card_id'])
            if not number or source.min_number and natural_card_number_key(number) < natural_card_number_key(source.min_number) or source.max_number and natural_card_number_key(number) > natural_card_number_key(source.max_number):
                continue
        owned, required, hidden = row['owned_quantity'], row['required_quantity'], row['is_hidden']
        status = source.status
        if status == 'hidden' and not hidden or status not in {'all', 'hidden'} and hidden:
            continue
        if status == 'owned' and owned == 0 or status == 'missing' and owned >= required or status == 'for_trade' and owned <= 1:
            continue
        if source.variant.strip().casefold() not in row['variant'].casefold():
            continue
        if source.q.strip().casefold() not in names.get(row['card_id'], '') + ' ' + row['variant'].casefold() + ' ' + row.get('_search', '').casefold():
            continue

        if source.shop_below_market and convert_shop_price is not None:
            market_dec = Decimal(str(row['price'])).quantize(Decimal('0.01')) if row['price'] is not None else None
            converted_shop = [p for amount, cur in (matched_shop_entries or []) if (p := convert_shop_price(amount, cur)) is not None]
            if market_dec is None or not converted_shop or min(converted_shop) >= market_dec:
                continue

        if source.price_source == 'shop' and (source.min_price is not None or source.max_price is not None) and convert_shop_price is not None:
            converted_prices = [p for amount, cur in (matched_shop_entries or []) if (p := convert_shop_price(amount, cur)) is not None]
            if not any(
                (source.min_price is None or p >= source.min_price) and (source.max_price is None or p <= source.max_price)
                for p in converted_prices
            ):
                continue
        elif source.price_source == 'market':
            price = float(Decimal(str(row['price'])).quantize(Decimal('0.01'))) if row['price'] is not None else None
            if source.min_price is not None and (price is None or Decimal(str(price)) < source.min_price):
                continue
            if source.max_price is not None and (price is None or Decimal(str(price)) > source.max_price):
                continue

        if row.get('kind') == 'graded':
            item = cart.CartItem(card_id=row['card_id'], variant_key=row['variant_key'], kind='graded', company=row['company'], grade=row['grade'], special=row['special'])
            row.update({key: value for key, value in item.model_dump(mode='json').items() if key not in {'buy_price', 'buy_currency', 'available'}})
            row['key'] = cart.key(item)
        else:
            row.update(kind='raw', company='PSA', grade='10', special='standard', quantity=1)
            row['key'] = json.dumps([row['card_id'], row['variant_key'], 'raw', 'PSA', '10', 'standard'], ensure_ascii=False, separators=(',', ':'))
        row['base_key'] = row['key']
        row['projection_currency'] = source.price_currency
        result.setdefault(row['key'], row)
    return result


def _matching_list(db, definition, owner, *, public=False, prices_required=False, quotes_required=False, memo=None, counter=None):
    memo = {} if memo is None else memo
    counter = [0] if counter is None else counter
    if definition.operation == 'source':
        counter[0] += 1
        if not definition.source.enabled:
            return []
        label = definition.source.label or f'Filter {counter[0]}'
        key = definition.source.model_dump_json()
        if key not in memo:
            memo[key] = _source_rows(db, definition.source, owner, public=public, prices_required=prices_required, quotes_required=quotes_required)
        return [{**row, 'base_key': row.get('base_key', row['key']), 'filter_label': label} for row in memo[key].values()]

    include_groups = []
    exclude_groups = []
    for child in definition.operands:
        if child.operation == 'source' and child.source and not child.source.enabled:
            counter[0] += 1
            continue
        rows = _matching_list(db, child, owner, public=public, prices_required=prices_required, quotes_required=quotes_required, memo=memo, counter=counter)
        if child.operation == 'source' and child.source and child.source.exclude:
            exclude_groups.append(rows)
        else:
            include_groups.append(rows)

    if not include_groups:
        return []

    if definition.operation == 'any':
        if definition.deduplicate:
            seen = set()
            combined = []
            for group in include_groups:
                for row in group:
                    bkey = row['base_key']
                    if bkey not in seen:
                        seen.add(bkey)
                        combined.append(row)
        else:
            counts: dict[str, int] = {}
            combined = []
            for group in include_groups:
                for row in group:
                    bkey = row['base_key']
                    occ = counts.get(bkey, 0) + 1
                    counts[bkey] = occ
                    copy_row = dict(row)
                    copy_row['key'] = bkey if occ == 1 else f'{bkey}#dup:{occ}'
                    combined.append(copy_row)
    else:
        common = set.intersection(*({row['base_key'] for row in group} for group in include_groups))
        seen = set()
        combined = []
        for group in include_groups:
            for row in group:
                bkey = row['base_key']
                if bkey in common and bkey not in seen:
                    seen.add(bkey)
                    combined.append(row)

    if exclude_groups:
        excluded_keys = {row['base_key'] for group in exclude_groups for row in group}
        combined = [row for row in combined if row['base_key'] not in excluded_keys]

    return combined


def matching(db, definition, owner, *, public=False, prices_required=False, quotes_required=False, memo=None):
    validate_root_definition(definition)
    rows = _matching_list(db, definition, owner, public=public, prices_required=prices_required, quotes_required=quotes_required, memo=memo)
    return {row['key']: row for row in rows}


def view_shop_scope(definition: Definition) -> dict | None:
    """Return active shop scope when any enabled include filter uses shop availability, else None."""
    active_shop_leaves = [
        source for source in leaves(definition)
        if source.enabled and not source.exclude and source.shop_availability != 'all'
    ]
    if not active_shop_leaves:
        return None
    use_any = any(source.shop_availability == 'any' for source in active_shop_leaves)
    shop_ids = set()
    if not use_any:
        for source in active_shop_leaves:
            shop_ids.update(source.shop_ids)
    # Apply condition restriction when every shop-filtered leaf restricts conditions.
    cond_sets = [set(source.shop_conditions or []) for source in active_shop_leaves]
    conditions = set.union(*cond_sets) if all(cond_sets) else set()
    return {'any': use_any, 'shop_ids': shop_ids, 'conditions': conditions}


def _load_shop_offers_index(db, card_ids, scope=None, *, public=False, shop_id_filter=None):
    if not card_ids:
        return {}, {}
    exact: dict[tuple[str, str], list[dict]] = {}
    card_level: dict[str, list[dict]] = {}
    ids = sorted(set(card_ids))
    for start in range(0, len(ids), 700):
        query = (
            db.query(
                ShopOffer.card_id,
                ShopOffer.variant_key,
                ShopOffer.price,
                ShopOffer.currency,
                Shop.id,
                Shop.name,
                Shop.icon,
                Shop.is_favorite,
            )
            .join(Shop, Shop.id == ShopOffer.shop_id)
            .filter(
                ShopOffer.card_id.in_(ids[start:start + 700]),
                ShopOffer.is_active.is_(True),
                ShopOffer.quantity > 0,
                ShopOffer.category == 'singles',
                Shop.is_hidden.is_(False),
            )
        )
        if public:
            query = query.filter(Shop.is_public.is_(True))
        if shop_id_filter is not None:
            query = query.filter(Shop.id == shop_id_filter)
        elif scope is not None and not scope['any']:
            if not scope['shop_ids']:
                return {}, {}
            query = query.filter(Shop.id.in_(scope['shop_ids']))
        if scope is not None and scope.get('conditions'):
            query = query.filter(func.upper(ShopOffer.condition).in_(scope['conditions']))
        for card_id, variant_key, price, currency, sid, sname, sicon, sfav in query.all():
            entry = {
                'price': float(price) if price is not None else None,
                'currency': (currency or 'EUR').upper(),
                'shop_id': sid,
                'shop_name': sname,
                'shop_icon': sicon or 'store',
                'is_favorite': bool(sfav),
            }
            if variant_key is None:
                card_level.setdefault(card_id, []).append(entry)
            else:
                exact.setdefault((card_id, variant_key), []).append(entry)
    return exact, card_level


def _build_shop_summary(db, matches, scope, pricing, *, public=False):
    if scope is None:
        return None
    card_ids = [row['card_id'] for row in matches.values()]
    exact, card_level = _load_shop_offers_index(db, card_ids, scope, public=public)

    rate_cache: dict[str, Decimal | None] = {}
    def to_display(amount, currency):
        if amount is None:
            return None
        cur = (currency or 'EUR').upper()
        if cur == pricing.currency:
            return Decimal(str(amount))
        if cur not in rate_cache:
            q = pricing.quote((Decimal(1), cur, 'Shop estimate'))
            ex = pricing.exact.get(id(q)) if q else None
            raw = ex[1]['amount'] if ex else q.get('amount') if q else None
            rate_cache[cur] = Decimal(str(raw)) if raw is not None else None
        factor = rate_cache[cur]
        return Decimal(str(amount)) * factor if factor is not None else None

    overall_by_currency: dict[str, Decimal] = {}
    available_count = 0
    priced_count = 0
    by_shop_acc: dict[int, dict] = {}

    for row in matches.values():
        offers = exact.get((row['card_id'], row['variant_key']), []) + card_level.get(row['card_id'], [])
        if not offers:
            continue
        available_count += 1

        # Cheapest overall offer for this card across in-scope shops
        best_overall = None
        best_overall_display = None
        # Cheapest offer per individual shop (every shop stocking this card gets it in its bundle)
        per_shop_best: dict[int, tuple[dict, Decimal | None]] = {}
        for off in offers:
            disp = to_display(off['price'], off['currency'])
            if disp is not None and (best_overall_display is None or disp < best_overall_display):
                best_overall_display = disp
                best_overall = off
            sid = off['shop_id']
            prev = per_shop_best.get(sid)
            if prev is None or (disp is not None and (prev[1] is None or disp < prev[1])):
                per_shop_best[sid] = (off, disp)

        if best_overall is not None and best_overall['price'] is not None:
            priced_count += 1
            cur = best_overall['currency']
            overall_by_currency[cur] = overall_by_currency.get(cur, Decimal(0)) + Decimal(str(best_overall['price']))

        for sid, (off, _) in per_shop_best.items():
            bucket = by_shop_acc.setdefault(sid, {
                'shop_id': sid,
                'shop_name': off['shop_name'],
                'shop_icon': off['shop_icon'],
                'is_favorite': off['is_favorite'],
                'card_count': 0,
                'priced_count': 0,
                'by_currency': {},
            })
            bucket['card_count'] += 1
            if off['price'] is not None:
                bucket['priced_count'] += 1
                cur = off['currency']
                bucket['by_currency'][cur] = bucket['by_currency'].get(cur, Decimal(0)) + Decimal(str(off['price']))

    def aggregate_quote(by_cur: dict[str, Decimal], total_items: int, priced_items: int):
        if total_items == 0:
            return pricing.total([])
        if priced_items == 0:
            q = pricing.total([(None, total_items)])
            q.update(amount=None, bank_buy=None, bank_sell=None)
            return q
        quotes = [(pricing.quote((amt, cur, 'Shop estimate')), 1) for cur, amt in by_cur.items()]
        unpriced = total_items - priced_items
        if unpriced > 0:
            quotes.append((None, unpriced))
        return pricing.total(quotes)

    total_quote = aggregate_quote(overall_by_currency, available_count, priced_count)
    by_shop = []
    for bucket in sorted(by_shop_acc.values(), key=lambda b: (not b['is_favorite'], -b['card_count'], b['shop_name'].casefold())):
        by_shop.append({
            'shop_id': bucket['shop_id'],
            'shop_name': bucket['shop_name'],
            'shop_icon': bucket['shop_icon'],
            'is_favorite': bucket['is_favorite'],
            'card_count': bucket['card_count'],
            'priced_count': bucket['priced_count'],
            'total_quote': aggregate_quote(bucket['by_currency'], bucket['card_count'], bucket['priced_count']),
        })
    return {
        'available_count': available_count,
        'total_count': len(matches),
        'priced_count': priced_count,
        'total_quote': total_quote,
        'by_shop': by_shop,
    }


def summary(db, definition, owner, *, public=False):
    """Value one copy per unique match without materializing every full Card.

    Aggregate original currencies before conversion, retaining EUR, bank rates,
    fallback and grade-estimate flags. Filter currencies must not cause a second
    conversion of already converted prices.
    """
    effective_public = public or any(source.public_only for source in leaves(definition))
    matches = matching(db, definition, owner, public=public, prices_required=True, quotes_required=True)
    groups, unknown = {}, 0
    filter_labels: list[str] = []
    for row in matches.values():
        lbl = row.get('filter_label')
        if lbl and lbl not in filter_labels:
            filter_labels.append(lbl)
        quote = row.get('_summary_quote')
        if not quote or quote.get('source_amount') is None or not quote.get('source_currency'):
            unknown += 1
            continue
        key = (quote['source_currency'], quote.get('source', 'View estimate'),
               bool(quote.get('fallback_language') or quote.get('includes_fallback')),
               bool(quote.get('grade_estimate') or quote.get('includes_grade_estimates')))
        amount, count = groups.get(key, (Decimal(0), 0))
        groups[key] = amount + Decimal(str(quote['source_amount'])), count + 1
    pricing = PricingContext(db)
    quotes, priced, eur_priced = [], 0, 0
    def marked_quote(quote, fallback, estimated):
        if quote is None:
            return None
        result = {**quote, 'includes_fallback': fallback, 'includes_grade_estimates': estimated}
        if id(quote) in pricing.exact:
            pricing.exact[id(result)] = (result, pricing.exact[id(quote)][1])
        if quote.get('eur_quote'):
            result['eur_quote'] = marked_quote(quote['eur_quote'], fallback, estimated)
        return result
    for (currency, label, fallback, estimated), (amount, count) in groups.items():
        quote = marked_quote(pricing.quote((amount, currency, label)), fallback, estimated)
        if quote is not None:
            priced += count if quote['amount'] is not None else 0
            eur = quote if pricing.currency == 'EUR' else quote.get('eur_quote')
            eur_priced += count if eur and eur['amount'] is not None else 0
        quotes.append((quote, 1))
    if unknown:
        quotes.append((None, unknown))
    total = pricing.total(quotes)
    # An entirely unpriced view is unknown, while an empty view is worth zero.
    if matches and not priced:
        total.update(amount=None, bank_buy=None, bank_sell=None)
    if matches and total.get('eur_quote') and not eur_priced:
        total['eur_quote'].update(amount=None, bank_buy=None, bank_sell=None)

    shop_summary = _build_shop_summary(db, matches, view_shop_scope(definition), pricing, public=effective_public)
    return {
        'card_count': len(matches),
        'priced_count': priced,
        'unpriced_count': len(matches) - priced,
        'currency': pricing.currency,
        'total_quote': total,
        'shop_summary': shop_summary,
        'filter_labels': filter_labels,
    }


def resolve(
    db,
    definition,
    owner,
    *,
    public=False,
    page=1,
    page_size=36,
    snapshot=False,
    availability='all',
    available_keys=(),
    shop_id=None,
    filter_label=None,
):
    effective_public = public or any(source.public_only for source in leaves(definition))
    needs_market_prices = definition.sort.startswith('price_') or definition.sort == 'best_deal'
    matches = matching(db, definition, owner, public=public, prices_required=needs_market_prices)
    if filter_label:
        matches = {key: row for key, row in matches.items() if row.get('filter_label') == filter_label}
    if shop_id is not None:
        scope = view_shop_scope(definition)
        exact_shop, card_shop = _load_shop_offers_index(
            db, [row['card_id'] for row in matches.values()], scope, public=effective_public, shop_id_filter=int(shop_id)
        )
        matches = {
            key: row for key, row in matches.items()
            if (row['card_id'], row['variant_key']) in exact_shop or row['card_id'] in card_shop
        }
    if availability != 'all':
        marked = set(available_keys)
        matches = {key: row for key, row in matches.items() if (key in marked or row.get('base_key') in marked) == (availability == 'available')}
    if snapshot and len({row.get('base_key', key) for key, row in matches.items()}) > cart.MAX_ITEMS:
        raise HTTPException(422, 'A cart supports up to 200 variants. Narrow this view before adding or sharing it as a cart.')
    ids = list({row['card_id'] for row in matches.values()})
    metadata = {}
    for start in range(0, len(ids), 8000):
        for key, name, number, date in db.query(Card.id, Card.name, Card.number, Set.release_date).outerjoin(Card.set_ref).filter(Card.id.in_(ids[start:start + 8000])):
            metadata[key] = (name or '', number or '', date)
    rows = sorted((row for row in matches.values() if row['card_id'] in metadata), key=lambda row: row['key'])
    sort, descending = definition.sort, definition.sort.endswith('_desc')
    if sort.startswith('price_'):
        # Convert projections from each source to the current display currency.
        display = PricingContext(db)
        factors = {}
        for currency in {row['projection_currency'] for row in rows}:
            quote = display.quote((Decimal(1), currency, 'Saved view price sorting'))
            exact = display.exact.get(id(quote)) if quote else None
            factors[currency] = float(exact[1]['amount']) if exact else quote.get('amount') if quote else None
        def price_key(row):
            factor = factors[row['projection_currency']]
            value = row['price'] * factor if row['price'] is not None and factor is not None else None
            return value is None, -(value or 0) if descending else value or 0
        rows.sort(key=price_key)
    elif sort in {'shop_price_asc', 'shop_price_desc', 'best_deal'}:
        display = PricingContext(db)
        scope = view_shop_scope(definition)
        exact_offers, card_offers = _load_shop_offers_index(
            db, ids, scope, public=effective_public, shop_id_filter=int(shop_id) if shop_id is not None else None
        )
        cur_factors: dict[str, float | None] = {}
        def rate(cur):
            cur = (cur or 'EUR').upper()
            if cur == display.currency:
                return 1.0
            if cur not in cur_factors:
                quote = display.quote((Decimal(1), cur, 'Saved view shop sorting'))
                ex = display.exact.get(id(quote)) if quote else None
                val = ex[1]['amount'] if ex else quote.get('amount') if quote else None
                cur_factors[cur] = float(val) if val is not None else None
            return cur_factors[cur]

        def best_shop_val(row):
            offs = exact_offers.get((row['card_id'], row['variant_key']), []) + card_offers.get(row['card_id'], [])
            vals = [off['price'] * f for off in offs if off['price'] is not None and (f := rate(off['currency'])) is not None]
            return min(vals) if vals else None

        if sort == 'best_deal':
            def deal_key(row):
                shop_val = best_shop_val(row)
                mf = rate(row['projection_currency'])
                market_val = row['price'] * mf if row['price'] is not None and mf is not None else None
                if shop_val is None or market_val is None or market_val <= 0:
                    return (True, 0.0, shop_val is None, shop_val or 0.0)
                savings_ratio = (market_val - shop_val) / market_val
                return (False, -savings_ratio, False, shop_val)
            rows.sort(key=deal_key)
        else:
            def shop_price_key(row):
                val = best_shop_val(row)
                return val is None, -(val or 0.0) if sort == 'shop_price_desc' else (val or 0.0)
            rows.sort(key=shop_price_key)
    elif sort.startswith('name_'):
        rows.sort(key=lambda row: metadata[row['card_id']][0].casefold(), reverse=descending)
    else:
        rows.sort(key=lambda row: natural_card_number_key(metadata[row['card_id']][1]), reverse=descending)
        if sort.startswith('release_'):
            rows.sort(key=lambda row: str(metadata[row['card_id']][2] or ''), reverse=descending)
            rows.sort(key=lambda row: metadata[row['card_id']][2] is None)
    total = len(rows)
    selected = rows if snapshot else rows[(page - 1) * page_size:page * page_size]
    pricing = PricingContext(db)
    cards = {card.id: card for card in db.query(Card).options(joinedload(Card.set_ref), selectinload(Card.checklist_variants)).filter(Card.id.in_({row['card_id'] for row in selected}))}
    pricing.prepare(cards.values())
    options = {key: {variant['key']: variant for variant in variant_options(card, pricing=pricing)} for key, card in cards.items()}
    payloads = {}
    output = []
    for row in selected:
        card = cards.get(row['card_id'])
        if card is None:
            continue  # A concurrent card removal must not turn a read into a 500.
        if card.id not in payloads:
            payloads[card.id] = card_payload(card, pricing)
        variant = options[card.id].get(row['variant_key'], {})
        quote = pricing.graded(card, row['variant'], row['company'], row['grade'], row['special']) if row['kind'] == 'graded' else variant.get('price_quote')
        if row['kind'] == 'graded' and row.get('entry_id'):
            from services import graded_collections as graded
            quote = graded.manual_quote(storage.read(db, graded.PREFIX + str(row['entry_id']), {}), pricing) or quote
        safe_row = {key: value for key, value in row.items() if key not in {'_search', 'projection_currency'}}
        output.append({**safe_row, 'card': payloads[card.id], 'price': quote.get('amount') if quote else None,
                       'price_quote': quote, 'variant_id': variant.get('variant_id'), 'currency': pricing.currency})
    from services.card_image_overrides import annotate_image_overrides
    from services.card_availability import annotate_availability
    annotate_availability(db, output, owner.id, public=effective_public)
    return {'items': annotate_image_overrides(db, output), 'total': total, 'page': page, 'page_size': page_size, 'currency': pricing.currency}
