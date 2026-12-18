"""Live, validated filter definitions. Saved views never write inventory."""
import datetime as dt
import json
import secrets
from decimal import Decimal
from typing import Literal

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, model_validator
from sqlalchemy import or_, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import joinedload, selectinload

from models import Binder, BinderCard, Card, CardVariant, ChecklistEntry, Set, Setting, Shop, ShopOffer
from services import pricecharting_prices as storage, shopping_cart as cart
from services.catalogue_prices import PricingContext
from services.checklists import card_payload, get_list, variant_options
from services.card_numbers import natural_card_number_key

PREFIX = 'saved_view:'
SHARES = 'saved_view_share:'
EXPIRY = 'saved_view_expiry:'
Sort = Literal['release_desc', 'release_asc', 'number_asc', 'number_desc', 'name_asc', 'name_desc', 'price_asc', 'price_desc']


class Source(BaseModel):
    model_config = ConfigDict(extra='forbid')
    scope: Literal['catalogue', 'collection', 'list', 'pokedex'] = 'catalogue'
    set_id: str | None = Field(None, min_length=1, max_length=255)
    list_id: int | None = Field(None, ge=1)
    language: str = Field('en', max_length=10)
    q: str = Field('', max_length=255)
    status: Literal['all', 'collection', 'owned', 'missing', 'missing_preferred', 'for_trade', 'hidden'] = 'all'
    generation: int | None = Field(None, ge=1, le=9)
    mode: Literal['grouped', 'forms'] = 'grouped'
    form_family: Literal['all', 'base', 'mega', 'alola', 'galar', 'hisui', 'paldea'] = 'all'
    variant: str = Field('', max_length=100)
    min_price: Decimal | None = Field(None, ge=0, le=Decimal('999999999.9999'), decimal_places=4)
    max_price: Decimal | None = Field(None, ge=0, le=Decimal('999999999.9999'), decimal_places=4)
    min_number: str | None = Field(None, pattern=r'^[A-Za-z0-9]{1,30}$')
    max_number: str | None = Field(None, pattern=r'^[A-Za-z0-9]{1,30}$')
    price_currency: str = Field('EUR', pattern=r'^[A-Z]{3}$')
    shop_availability: Literal['all', 'any', 'selected'] = 'all'
    shop_ids: list[int] = Field(default_factory=list, max_length=50)
    public_only: bool = False

    @model_validator(mode='after')
    def valid(self):
        from services.tcgdex_languages import SUPPORTED_TCGDEX_LANGUAGES
        if self.language != 'all' and self.language not in SUPPORTED_TCGDEX_LANGUAGES:
            raise ValueError('Unsupported card language')
        if self.scope == 'list' and not self.list_id:
            raise ValueError('Choose a source list')
        if self.scope == 'pokedex':
            if self.language == 'all':
                raise ValueError('Choose one language for a Pokedex view')
            if self.status not in {'all', 'owned', 'missing', 'missing_preferred'} or self.list_id or self.set_id:
                raise ValueError('Use Pokedex ownership filters without a source set or list')
        elif self.status == 'missing_preferred':
            raise ValueError('Missing preferred cards is a Pokedex filter')
        if self.min_price is not None and self.max_price is not None and self.min_price > self.max_price:
            raise ValueError('Minimum price must not exceed maximum price')
        if self.min_number is not None or self.max_number is not None:
            if self.scope != 'collection':
                raise ValueError('Card-number ranges are available only for official collections')
            if self.min_number and self.max_number and natural_card_number_key(self.min_number) > natural_card_number_key(self.max_number):
                raise ValueError('First card number must not exceed last card number')
        cleaned_shops = sorted({int(sid) for sid in self.shop_ids if isinstance(sid, int) and sid >= 1})
        if self.shop_availability == 'selected':
            if not cleaned_shops:
                raise ValueError('Choose at least one shop')
            self.shop_ids = cleaned_shops
        else:
            self.shop_ids = []
        return self


class Definition(BaseModel):
    model_config = ConfigDict(extra='forbid')
    operation: Literal['source', 'any', 'all'] = 'source'
    source: Source | None = None
    operands: list['Definition'] = Field(default_factory=list, max_length=20)
    sort: Sort = 'release_desc'

    @model_validator(mode='after')
    def valid(self):
        if self.operation == 'source':
            if self.source is None or self.operands:
                raise ValueError('A source view requires one filter source')
        elif self.source is not None or len(self.operands) < 2:
            raise ValueError('A merged view requires at least two views')
        def size(node):
            children = [size(child) for child in node.operands]
            return (sum(count for count, _ in children), 1 + max(depth for _, depth in children)) if children else (1, 1)
        count, depth = size(self)
        if count > 20 or depth > 5:
            raise ValueError('Use at most 20 filter sources and five merge levels')
        return self


class ViewBody(BaseModel):
    model_config = ConfigDict(extra='forbid')
    name: str = Field(min_length=1, max_length=80)
    definition: Definition
    revision: int = Field(0, ge=0, strict=True)
    is_public: bool | None = Field(None, strict=True)

    @model_validator(mode='after')
    def named(self):
        self.name = self.name.strip()
        if not self.name:
            raise ValueError('Enter a view name')
        return self


def _key(user_id, view_id):
    return f'{PREFIX}{user_id}:{view_id}'


def listing(db, user_id):
    rows = db.query(Setting.value).filter(Setting.key.startswith(f'{PREFIX}{user_id}:', autoescape=True))
    return sorted((_admin_metadata(json.loads(value)) for value, in rows), key=lambda view: view['name'].casefold())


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
                       'creator_type': 'admin', 'is_public': True})
    return result


def _admin_metadata(value):
    # These records can only be created through the authenticated admin API.
    # Older versions stored an edit time, not the original creation time.
    return {**value, 'creator_type': 'admin', 'created_at': value.get('created_at')}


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
              'is_public': body.is_public if body.is_public is not None else previous.get('is_public', True) if previous else True}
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
            try:
                binder = get_list(db, owner.id, source.list_id, public_only=True)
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
    collection_set, binder = None, None
    if source.set_id:
        collection_set = db.get(Set, source.set_id)
        if collection_set is None:
            raise HTTPException(404, 'Source collection is unavailable')
        query = query.filter(set_card_filter(db, collection_set))
    if source.scope == 'list':
        binder = get_list(db, owner.id, source.list_id, public_only=public)
        if binder.binder_type == 'graded':
            from services import graded_collections as graded
            pricing = PricingContext(db, currency=source.price_currency)
            records = db.query(BinderCard.id, BinderCard.card_id, BinderCard.required_quantity).filter(
                BinderCard.binder_id == binder.id, BinderCard.card_id.in_(query.with_entities(Card.id))).all()
            keys = [graded.PREFIX + str(entry_id) for entry_id, _, _ in records]
            metadata = {}
            for start in range(0, len(keys), 800):
                for key, value in db.query(Setting.key, Setting.value).filter(Setting.key.in_(keys[start:start + 800])):
                    metadata[key] = json.loads(value)
            needs_prices = prices_required or source.min_price is not None or source.max_price is not None
            price_cards = {card.id: card for card in query.options(selectinload(Card.checklist_variants), joinedload(Card.set_ref)).filter(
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
        query = query.filter(Card.id.in_(db.query(CardVariant.card_id).join(ChecklistEntry).filter(ChecklistEntry.binder_id == binder.id)))
    if source.q.strip() and source.scope == 'catalogue':
        term = '%' + source.q.strip() + '%'
        query = query.filter(or_(Card.name.ilike(term), Card.number.ilike(term), Card.id.ilike(term)))
    if source.scope == 'collection' and collection_set:
        binder = db.query(Binder).filter_by(user_id=owner.id, catalogue_set_id=collection_set.id, binder_type='collection').first()
    inventory = {} if source.scope == 'collection' and collection_set and binder is None else _inventory(db, owner, query, binder)
    needs_prices = prices_required or source.min_price is not None or source.max_price is not None
    rows = price_sorted_page(db, query, PricingContext(db, currency=source.price_currency), page=1, page_size=1, public=public,
                             collection_set=collection_set, variant_rows=True, include_quotes=quotes_required) if needs_prices else _identity_rows(db, query, public=public, collection_set=collection_set)
    if source.scope == 'list':
        rows = [row for row in rows if (row['card_id'], row['variant_key']) in inventory]
    for row in rows:
        row.update(inventory.get((row['card_id'], row['variant_key']), {'owned_quantity': 0, 'required_quantity': 1, 'is_hidden': False}))
    return _filter(db, source, rows, public=public)


def _shop_matched_keys(db, source, ids, *, public=False):
    if source.shop_availability == 'all' or not ids:
        return None
    exact_keys = set()
    card_level_ids = set()
    require_public = bool(public or source.public_only)
    for start in range(0, len(ids), 700):
        query = (
            db.query(ShopOffer.card_id, ShopOffer.variant_key)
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
        for card_id, variant_key in query.distinct().all():
            if variant_key is None:
                card_level_ids.add(card_id)
            else:
                exact_keys.add((card_id, variant_key))
    return exact_keys, card_level_ids


def _filter(db, source, rows, *, public=False):
    ids = list({row['card_id'] for row in rows})
    names = {}
    numbers = {}
    shop_match = _shop_matched_keys(db, source, ids, public=public)
    for start in range(0, len(ids) if source.q.strip() or source.min_number or source.max_number else 0, 700):
        keys = ids[start:start + 700]
        for key, name, number in db.query(Card.id, Card.name, Card.number).filter(Card.id.in_(keys)):
            names[key] = f'{name} {number} {key}'.casefold()
            numbers[key] = str(number or '').split('/')[0].strip()
    result = {}
    for row in rows:
        if shop_match is not None:
            exact_keys, card_level_ids = shop_match
            if (row['card_id'], row['variant_key']) not in exact_keys and row['card_id'] not in card_level_ids:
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
        row['projection_currency'] = source.price_currency
        result.setdefault(row['key'], row)
    return result


def matching(db, definition, owner, *, public=False, prices_required=False, quotes_required=False, memo=None):
    memo = {} if memo is None else memo
    if definition.operation == 'source':
        key = definition.source.model_dump_json()
        if key not in memo:
            memo[key] = _source_rows(db, definition.source, owner, public=public, prices_required=prices_required, quotes_required=quotes_required)
        return memo[key]
    groups = [matching(db, child, owner, public=public, prices_required=prices_required, quotes_required=quotes_required, memo=memo) for child in definition.operands]
    keys = set().union(*groups) if definition.operation == 'any' else set(groups[0]).intersection(*groups[1:])
    combined = {}
    for group in groups:
        for key, row in group.items():
            if key in keys:
                combined.setdefault(key, row)
    return combined


def summary(db, definition, owner, *, public=False):
    """Value one copy per unique match without materializing every full Card.

    Aggregate original currencies before conversion, retaining EUR, bank rates,
    fallback and grade-estimate flags. Filter currencies must not cause a second
    conversion of already converted prices.
    """
    matches = matching(db, definition, owner, public=public, prices_required=True, quotes_required=True)
    groups, unknown = {}, 0
    for row in matches.values():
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
    return {'card_count': len(matches), 'priced_count': priced, 'unpriced_count': len(matches) - priced,
            'currency': pricing.currency, 'total_quote': total}


def resolve(db, definition, owner, *, public=False, page=1, page_size=36, snapshot=False, availability='all', available_keys=()):
    matches = matching(db, definition, owner, public=public, prices_required=definition.sort.startswith('price_'))
    if availability != 'all':
        marked = set(available_keys)
        matches = {key: row for key, row in matches.items() if (key in marked) == (availability == 'available')}
    if snapshot and len(matches) > cart.MAX_ITEMS:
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
    annotate_availability(db, output, owner.id, public=public or any(source.public_only for source in leaves(definition)))
    return {'items': annotate_image_overrides(db, output), 'total': total, 'page': page, 'page_size': page_size, 'currency': pricing.currency}
