import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ChevronDown, ChevronRight, Copy, Eye, EyeOff, MinusCircle, Plus, Star, Trash2 } from 'lucide-react'
import { getOfficialCollections } from '../../api/client'
import { useSettings } from '../../contexts/SettingsContext'
import { TCGDEX_LANGUAGES } from '../../utils/tcgdexLanguages'
import { POKEDEX_FORM_FAMILIES } from '../../utils/pokedexUrlState'
import {
  countFilterSources,
  defaultSavedSource,
  effectiveListIds,
  effectiveSetIds,
} from '../../utils/savedViews'
import { CONDITION_SCALE } from '../shops/ConditionBadge'
import SearchableCheckboxList from '../ui/SearchableCheckboxList'
import CardRangeFilter from '../ui/CardRangeFilter'

function formatListType(type) {
  if (type === 'graded') return 'Graded'
  if (type === 'deck') return 'Deck'
  return 'Binder'
}

function summarizeSource(source, { lists, shops }) {
  const parts = []
  if (source.scope === 'catalogue') parts.push('Catalogue')
  else if (source.scope === 'collection') parts.push('Collections')
  else if (source.scope === 'pokedex') parts.push('Pokédex')
  else if (source.scope === 'list') {
    const lids = effectiveListIds(source)
    if (lids.length === 1) {
      const match = lists.find(item => item.id === lids[0])
      parts.push(match ? match.name : `List #${lids[0]}`)
    } else if (lids.length > 1) {
      parts.push(`${lids.length} lists`)
    } else {
      parts.push('No list selected')
    }
  }

  const sids = effectiveSetIds(source)
  if (sids.length === 1) parts.push('1 set')
  else if (sids.length > 1) parts.push(`${sids.length} sets`)

  if (source.language && source.language !== 'all') parts.push(source.language.toUpperCase())
  if (source.status && source.status !== 'all') parts.push(source.status.replace('_', ' '))
  if (source.rarities?.length) parts.push(`${source.rarities.length} rarities`)
  if (source.q?.trim()) parts.push(`“${source.q.trim()}”`)

  if (source.shop_availability === 'any') parts.push('Any shop')
  else if (source.shop_availability === 'selected') {
    const ids = source.shop_ids || []
    if (ids.length === 1) {
      const shop = shops.find(s => s.id === ids[0])
      parts.push(shop ? shop.name : '1 shop')
    } else {
      parts.push(`${ids.length} shops`)
    }
  }
  if (source.shop_conditions?.length) parts.push(source.shop_conditions.join('/'))
  return parts.join(' · ')
}

function SourceFilterCard({
  source,
  onChange,
  lists,
  languages,
  shops,
  rarities,
  defaultLabel,
  expanded,
  onToggleExpand,
  canToggleExclude,
  canToggleEnabled,
  canRemove,
  canDuplicate,
  onDuplicate,
  onRemove,
}) {
  const { currency } = useSettings()
  const [setsOpen, setSetsOpen] = useState(false)
  const [raritiesOpen, setRaritiesOpen] = useState(false)
  const pokedex = source.scope === 'pokedex'
  const { data: sets = [] } = useQuery({
    queryKey: ['saved-view-set-options', source.language],
    queryFn: () => getOfficialCollections({ lang: source.language, include_checklist: false }),
    enabled: ['catalogue', 'collection'].includes(source.scope),
  })

  const update = patch => onChange({ ...source, ...patch })
  const activeShops = shops.filter(shop => !shop.is_hidden)
  const selectedSetIds = effectiveSetIds(source)
  const selectedListIds = effectiveListIds(source)
  const selectedRarities = Array.isArray(source.rarities) ? source.rarities : []
  const selectedShopIds = Array.isArray(source.shop_ids) ? source.shop_ids : []
  const selectedShopConditions = Array.isArray(source.shop_conditions) ? source.shop_conditions : []
  const shopMode = source.shop_availability || 'all'
  const isEnabled = source.enabled !== false
  const isExclude = Boolean(source.exclude)
  const title = source.label?.trim() || defaultLabel
  const summary = summarizeSource(source, { lists, shops })

  const toggleSetId = id => {
    const next = selectedSetIds.includes(id)
      ? selectedSetIds.filter(item => item !== id)
      : [...selectedSetIds, id]
    update({ set_ids: next, set_id: next.length === 1 ? next[0] : null })
  }

  const toggleListId = id => {
    const next = selectedListIds.includes(id)
      ? selectedListIds.filter(item => item !== id)
      : [...selectedListIds, id]
    update({ list_ids: next, list_id: next.length === 1 ? next[0] : null })
  }

  const toggleRarity = value => {
    const next = selectedRarities.includes(value)
      ? selectedRarities.filter(item => item !== value)
      : [...selectedRarities, value]
    update({ rarities: next })
  }

  const toggleShopId = id => {
    const next = selectedShopIds.includes(id)
      ? selectedShopIds.filter(item => item !== id)
      : [...selectedShopIds, id]
    update({ shop_ids: next })
  }

  const toggleShopCondition = code => {
    const next = selectedShopConditions.includes(code)
      ? selectedShopConditions.filter(item => item !== code)
      : [...selectedShopConditions, code]
    update({ shop_conditions: next })
  }

  return (
    <section
      className={`min-w-0 rounded-xl border transition-colors ${
        !isEnabled
          ? 'border-border bg-bg-elevated/30 opacity-65'
          : isExclude
            ? 'border-brand-red/45 bg-brand-red/5'
            : 'border-border bg-bg-card/60'
      }`}
    >
      <div className="flex items-center gap-2 px-3 py-2">
        <button
          type="button"
          aria-expanded={expanded}
          onClick={onToggleExpand}
          className="flex min-w-0 flex-1 items-center gap-2 text-left"
        >
          {expanded ? <ChevronDown size={15} className="shrink-0 text-text-muted" aria-hidden="true" /> : <ChevronRight size={15} className="shrink-0 text-text-muted" aria-hidden="true" />}
          <span className="truncate text-xs font-bold text-text-primary">{title}</span>
          {!isEnabled && (
            <span className="shrink-0 rounded border border-border bg-bg-elevated px-1.5 py-0.5 text-[10px] font-semibold text-text-muted">
              Paused
            </span>
          )}
          {isExclude && (
            <span className="shrink-0 rounded border border-brand-red/50 bg-brand-red/15 px-1.5 py-0.5 text-[10px] font-bold text-brand-red-light">
              Exclude
            </span>
          )}
          {!expanded && summary && (
            <span className="hidden min-w-0 flex-1 truncate text-[11px] text-text-muted sm:inline">
              {summary}
            </span>
          )}
        </button>

        <div className="flex shrink-0 items-center gap-1">
          {canToggleEnabled && (
            <button
              type="button"
              aria-pressed={!isEnabled}
              aria-label={isEnabled ? `Pause ${title}` : `Resume ${title}`}
              title={isEnabled ? 'Pause filter (temporarily disable without deleting)' : 'Resume filter'}
              onClick={() => update({ enabled: !isEnabled })}
              className={`btn-ghost p-1.5 ${isEnabled ? 'text-text-secondary hover:text-text-primary' : 'text-yellow hover:text-text-primary'}`}
            >
              {isEnabled ? <Eye size={13} aria-hidden="true" /> : <EyeOff size={13} aria-hidden="true" />}
            </button>
          )}
          {canToggleExclude && (
            <button
              type="button"
              aria-pressed={isExclude}
              title={isExclude ? 'Switch to include filter' : 'Switch to exclude filter (subtract matching cards)'}
              onClick={() => update({ exclude: !isExclude })}
              className={`rounded-lg border px-2 py-1 text-[10px] font-semibold transition-colors ${
                isExclude
                  ? 'border-brand-red/50 bg-brand-red/15 text-brand-red-light'
                  : 'border-border bg-bg-elevated text-text-secondary hover:text-text-primary'
              }`}
            >
              {isExclude ? 'Exclude' : 'Include'}
            </button>
          )}
          {canDuplicate && (
            <button
              type="button"
              aria-label={`Duplicate ${title}`}
              title="Duplicate filter"
              onClick={onDuplicate}
              className="btn-ghost p-1.5 text-text-secondary hover:text-text-primary"
            >
              <Copy size={13} aria-hidden="true" />
            </button>
          )}
          {canRemove && (
            <button
              type="button"
              aria-label={`Remove ${title}`}
              title="Remove filter"
              onClick={onRemove}
              className="btn-ghost p-1.5 text-text-secondary hover:text-brand-red"
            >
              <Trash2 size={13} aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      {!expanded && summary && (
        <p className="truncate px-3 pb-2 text-[11px] text-text-muted sm:hidden">{summary}</p>
      )}

      {expanded && (
        <div className="space-y-3 border-t border-border p-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block text-xs text-text-secondary">
              Filter label <span className="text-text-muted">(optional)</span>
              <input
                type="text"
                maxLength={60}
                className="input mt-1 w-full text-xs"
                placeholder={defaultLabel}
                value={source.label || ''}
                onChange={event => update({ label: event.target.value })}
              />
            </label>

            <label className="block text-xs text-text-secondary">
              Source
              <select
                className="select mt-1 w-full text-xs"
                value={source.scope}
                onChange={event => {
                  const scope = event.target.value
                  update({
                    scope,
                    language: scope === 'pokedex' && source.language === 'all' ? languages[0] || 'en' : source.language,
                    list_id: scope === 'list' ? source.list_id : null,
                    list_ids: scope === 'list' ? selectedListIds : [],
                    set_id: ['catalogue', 'collection'].includes(scope) ? source.set_id : null,
                    set_ids: ['catalogue', 'collection'].includes(scope) ? selectedSetIds : [],
                    min_number: scope === 'collection' ? source.min_number : null,
                    max_number: scope === 'collection' ? source.max_number : null,
                    status: scope === 'collection' ? 'collection' : 'all',
                  })
                }}
              >
                <option value="catalogue">Card Search / catalogue</option>
                <option value="collection">Official collections</option>
                <option value="list">Binders, decks &amp; graded lists</option>
                <option value="pokedex">Pokédex preferred cards</option>
              </select>
            </label>
          </div>

          {source.scope === 'list' && (
            <div className="space-y-1.5 rounded-lg border border-border bg-bg-elevated/40 p-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-text-secondary">
                  Source lists ({selectedListIds.length} selected)
                </span>
                {selectedListIds.length > 0 && (
                  <button
                    type="button"
                    className="text-[11px] font-semibold text-blue hover:underline"
                    onClick={() => update({ list_ids: [], list_id: null })}
                  >
                    Clear
                  </button>
                )}
              </div>
              {lists.length === 0 ? (
                <p className="text-xs text-text-muted">No binders, decks, or graded lists available.</p>
              ) : (
                <SearchableCheckboxList
                  items={lists}
                  selectedCount={selectedListIds.length}
                  minOptionsForSearch={4}
                  getSearchText={item => `${item.name} ${formatListType(item.type)}`}
                  searchPlaceholder="Search lists…"
                  searchLabel="Search source lists"
                  emptyMessage="No matching lists."
                  listClassName="grid max-h-40 gap-1.5 overflow-y-auto pr-0.5 sm:grid-cols-2"
                >
                  {visibleLists => visibleLists.map(item => (
                    <label key={item.id} className="flex cursor-pointer items-center gap-2 rounded-lg border border-border bg-bg-card px-2.5 py-1.5 text-xs text-text-primary">
                      <input
                        type="checkbox"
                        checked={selectedListIds.includes(item.id)}
                        onChange={() => toggleListId(item.id)}
                      />
                      <span className="min-w-0 flex-1 truncate">{item.name}</span>
                      <span className="shrink-0 text-[10px] text-text-muted">{formatListType(item.type)}</span>
                    </label>
                  ))}
                </SearchableCheckboxList>
              )}
            </div>
          )}

          {['catalogue', 'collection'].includes(source.scope) && (
            <div className="rounded-lg border border-border bg-bg-elevated/40 p-2.5">
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  aria-expanded={setsOpen}
                  onClick={() => setSetsOpen(open => !open)}
                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-text-secondary hover:text-text-primary"
                >
                  {setsOpen ? <ChevronDown size={13} aria-hidden="true" /> : <ChevronRight size={13} aria-hidden="true" />}
                  <span>
                    Official sets:{' '}
                    <strong className="text-text-primary">
                      {selectedSetIds.length === 0
                        ? 'All sets'
                        : selectedSetIds.length === 1
                          ? (sets.find(s => s.id === selectedSetIds[0])?.name || '1 set selected')
                          : `${selectedSetIds.length} sets selected`}
                    </strong>
                  </span>
                </button>
                {selectedSetIds.length > 0 && (
                  <button
                    type="button"
                    className="text-[11px] font-semibold text-blue hover:underline"
                    onClick={() => update({ set_ids: [], set_id: null })}
                  >
                    All sets
                  </button>
                )}
              </div>
              {setsOpen && (
                <div className="mt-2">
                  <SearchableCheckboxList
                    items={sets}
                    selectedCount={selectedSetIds.length}
                    minOptionsForSearch={1}
                    getSearchText={item => `${item.name} ${item.id} ${item.lang || ''}`}
                    searchPlaceholder="Search official sets…"
                    searchLabel="Search official sets"
                    emptyMessage="No matching sets."
                    listClassName="grid max-h-44 gap-1.5 overflow-y-auto pr-0.5 sm:grid-cols-2"
                  >
                    {visibleSets => visibleSets.map(item => (
                      <label key={item.id} className="flex cursor-pointer items-center gap-2 rounded-lg border border-border bg-bg-card px-2.5 py-1.5 text-xs text-text-primary">
                        <input
                          type="checkbox"
                          checked={selectedSetIds.includes(item.id)}
                          onChange={() => toggleSetId(item.id)}
                        />
                        <span className="min-w-0 flex-1 truncate">{item.name}</span>
                        <span className="shrink-0 text-[10px] text-text-muted">{(item.lang || '').toUpperCase()}</span>
                      </label>
                    ))}
                  </SearchableCheckboxList>
                </div>
              )}
            </div>
          )}

          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block text-xs text-text-secondary">
              Language
              <select
                className="select mt-1 w-full text-xs"
                value={source.language}
                onChange={event => update({ language: event.target.value, set_id: null, set_ids: [] })}
              >
                {!pokedex && <option value="all">All enabled languages</option>}
                {[...new Set([...languages, source.language].filter(code => code && code !== 'all'))].map(code => (
                  <option key={code} value={code}>
                    {TCGDEX_LANGUAGES.find(item => item.code === code)?.name || code}
                  </option>
                ))}
              </select>
            </label>

            <label className="block text-xs text-text-secondary">
              Ownership in source
              <select
                className="select mt-1 w-full text-xs"
                value={pokedex && source.status === 'missing_preferred' ? 'missing' : source.status}
                onChange={event => update({ status: event.target.value })}
              >
                {pokedex ? (
                  <>
                    <option value="all">All preferred cards</option>
                    <option value="owned">Preferred marked owned</option>
                    <option value="missing">Preferred missing</option>
                  </>
                ) : (
                  <>
                    {source.scope === 'collection' && <option value="collection">Collection (exclude hidden)</option>}
                    <option value="all">All variants{source.scope === 'collection' ? ' (including hidden)' : ''}</option>
                    <option value="owned">Owned, including partial</option>
                    <option value="missing">Missing, including partial</option>
                    {source.scope !== 'list' && (
                      <>
                        <option value="for_trade">For Trade (2+ owned)</option>
                        <option value="hidden">Hidden cards</option>
                      </>
                    )}
                  </>
                )}
              </select>
            </label>
          </div>

          {pokedex && (
            <div className="grid gap-3 sm:grid-cols-3">
              <label className="block text-xs text-text-secondary">
                Generation
                <select
                  className="select mt-1 w-full text-xs"
                  value={source.generation || ''}
                  onChange={event => update({ generation: event.target.value ? Number(event.target.value) : null })}
                >
                  <option value="">All generations</option>
                  {Array.from({ length: 9 }, (_, i) => <option key={i + 1} value={i + 1}>Generation {i + 1}</option>)}
                </select>
              </label>
              <label className="block text-xs text-text-secondary">
                Pokédex mode
                <select
                  className="select mt-1 w-full text-xs"
                  value={source.mode || 'grouped'}
                  onChange={event => update({ mode: event.target.value })}
                >
                  <option value="grouped">Grouped species</option>
                  <option value="forms">Separate forms</option>
                </select>
              </label>
              {source.mode === 'forms' && (
                <label className="block text-xs text-text-secondary">
                  Form family
                  <select
                    className="select mt-1 w-full text-xs"
                    value={source.form_family || 'all'}
                    onChange={event => update({ form_family: event.target.value })}
                  >
                    {POKEDEX_FORM_FAMILIES.map(value => <option key={value} value={value}>{value}</option>)}
                  </select>
                </label>
              )}
            </div>
          )}

          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block text-xs text-text-secondary">
              Search cards
              <input
                className="input mt-1 w-full text-xs"
                maxLength={255}
                value={source.q || ''}
                placeholder="Name or number"
                onChange={event => update({ q: event.target.value })}
              />
            </label>
            <label className="block text-xs text-text-secondary">
              Variant contains
              <input
                className="input mt-1 w-full text-xs"
                maxLength={100}
                value={source.variant || ''}
                placeholder="For example Reverse Holo"
                onChange={event => update({ variant: event.target.value })}
              />
            </label>
          </div>

          {rarities.length > 0 && (
            <div className="rounded-lg border border-border bg-bg-elevated/40 p-2.5">
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  aria-expanded={raritiesOpen}
                  onClick={() => setRaritiesOpen(open => !open)}
                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-text-secondary hover:text-text-primary"
                >
                  {raritiesOpen ? <ChevronDown size={13} aria-hidden="true" /> : <ChevronRight size={13} aria-hidden="true" />}
                  <span>
                    Rarity:{' '}
                    <strong className="text-text-primary">
                      {selectedRarities.length === 0
                        ? 'All rarities'
                        : selectedRarities.length <= 2
                          ? selectedRarities.join(', ')
                          : `${selectedRarities.length} rarities selected`}
                    </strong>
                  </span>
                </button>
                {selectedRarities.length > 0 && (
                  <button
                    type="button"
                    className="text-[11px] font-semibold text-blue hover:underline"
                    onClick={() => update({ rarities: [] })}
                  >
                    All rarities
                  </button>
                )}
              </div>
              {raritiesOpen && (
                <div className="mt-2">
                  <SearchableCheckboxList
                    items={rarities}
                    selectedCount={selectedRarities.length}
                    minOptionsForSearch={4}
                    getSearchText={item => item}
                    searchPlaceholder="Search rarities…"
                    searchLabel="Search rarities"
                    emptyMessage="No matching rarities."
                    listClassName="grid max-h-36 gap-1.5 overflow-y-auto pr-0.5 sm:grid-cols-2"
                  >
                    {visibleRarities => visibleRarities.map(item => (
                      <label key={item} className="flex cursor-pointer items-center gap-2 rounded-lg border border-border bg-bg-card px-2.5 py-1.5 text-xs text-text-primary">
                        <input
                          type="checkbox"
                          checked={selectedRarities.includes(item)}
                          onChange={() => toggleRarity(item)}
                        />
                        <span className="min-w-0 flex-1 truncate">{item}</span>
                      </label>
                    ))}
                  </SearchableCheckboxList>
                </div>
              )}
            </div>
          )}

          <div className="space-y-2 rounded-lg border border-border bg-bg-elevated/40 p-2.5">
            <label className="block text-xs text-text-secondary">
              Shop availability
              <select
                className="select mt-1 w-full text-xs"
                value={shopMode}
                onChange={event => {
                  const next = event.target.value
                  update({
                    shop_availability: next,
                    shop_ids: next === 'selected' ? selectedShopIds : [],
                    shop_conditions: next === 'all' ? [] : selectedShopConditions,
                    price_source: next === 'all' ? 'market' : source.price_source || 'market',
                    shop_below_market: next === 'all' ? false : Boolean(source.shop_below_market),
                  })
                }}
              >
                <option value="all">All cards (ignore shops)</option>
                <option value="any">Available in any active shop</option>
                <option value="selected">Available in selected shops</option>
              </select>
            </label>

            {shopMode === 'selected' && (
              activeShops.length === 0 ? (
                <p className="text-xs text-text-muted">No active shops available. Add or unhide a shop under Tools → Shops.</p>
              ) : (
                <SearchableCheckboxList
                  items={activeShops}
                  selectedCount={selectedShopIds.length}
                  getSearchText={shop => `${shop.name} ${shop.seller_username}`}
                  searchPlaceholder="Search shops…"
                  searchLabel="Search shops"
                  emptyMessage="No matching shops."
                  listClassName="grid gap-1.5 sm:grid-cols-2"
                >
                  {visibleShops => visibleShops.map(shop => (
                    <label key={shop.id} className="flex cursor-pointer items-center gap-2 rounded-lg border border-border bg-bg-card px-2.5 py-1.5 text-xs text-text-primary">
                      <input
                        type="checkbox"
                        checked={selectedShopIds.includes(shop.id)}
                        onChange={() => toggleShopId(shop.id)}
                      />
                      {shop.is_favorite && <Star size={11} className="shrink-0 fill-current text-yellow" aria-hidden="true" />}
                      <span className="min-w-0 flex-1 truncate">{shop.name}</span>
                      <span className="shrink-0 text-[10px] text-text-muted">{shop.offer_counts?.singles ?? 0} singles</span>
                    </label>
                  ))}
                </SearchableCheckboxList>
              )
            )}

            {shopMode !== 'all' && (
              <div className="flex flex-wrap items-center gap-1.5 pt-1" role="group" aria-label="Shop offer condition">
                <span className="mr-1 text-[11px] font-semibold text-text-secondary">Shop condition:</span>
                {CONDITION_SCALE.map(tier => {
                  const selected = selectedShopConditions.includes(tier.code)
                  return (
                    <button
                      key={tier.code}
                      type="button"
                      aria-pressed={selected}
                      title={`${tier.code} — ${tier.name}: ${tier.summary}`}
                      onClick={() => toggleShopCondition(tier.code)}
                      className={`inline-flex items-center gap-1 rounded-lg border px-2 py-0.5 text-[10px] font-bold transition-colors ${
                        selected ? tier.activeClass : tier.badgeClass
                      }`}
                    >
                      <span className={`size-1.5 rounded-full ${tier.dotClass}`} aria-hidden="true" />
                      {tier.code}
                    </button>
                  )
                })}
                {selectedShopConditions.length > 0 && (
                  <button
                    type="button"
                    className="ml-1 text-[11px] font-semibold text-blue hover:underline"
                    onClick={() => update({ shop_conditions: [] })}
                  >
                    Any
                  </button>
                )}
              </div>
            )}

            {shopMode !== 'all' && (
              <label className="inline-flex cursor-pointer items-center gap-2 pt-0.5 text-xs text-text-secondary">
                <input
                  type="checkbox"
                  checked={Boolean(source.shop_below_market)}
                  onChange={event => update({ shop_below_market: event.target.checked })}
                />
                <span>Below market price only (shop offer cheaper than catalogue price)</span>
              </label>
            )}
          </div>

          <div className={`grid gap-3 ${shopMode !== 'all' ? 'sm:grid-cols-4' : 'sm:grid-cols-3'}`}>
            {shopMode !== 'all' && (
              <label className="block text-xs text-text-secondary">
                Price filter uses
                <select
                  className="select mt-1 w-full text-xs"
                  value={source.price_source || 'market'}
                  onChange={event => update({ price_source: event.target.value })}
                >
                  <option value="market">Market price</option>
                  <option value="shop">Shop offer price</option>
                </select>
              </label>
            )}
            <label className="block text-xs text-text-secondary">
              Min price
              <input
                className="input mt-1 w-full text-xs"
                inputMode="decimal"
                maxLength={14}
                value={source.min_price ?? ''}
                onChange={event => update({ min_price: event.target.value || null })}
              />
            </label>
            <label className="block text-xs text-text-secondary">
              Max price
              <input
                className="input mt-1 w-full text-xs"
                inputMode="decimal"
                maxLength={14}
                value={source.max_price ?? ''}
                onChange={event => update({ max_price: event.target.value || null })}
              />
            </label>
            <label className="block text-xs text-text-secondary">
              Currency
              <select
                className="select mt-1 w-full text-xs"
                value={source.price_currency || 'EUR'}
                onChange={event => update({ price_currency: event.target.value })}
              >
                {[...new Set(['EUR', 'USD', 'JPY', currency, source.price_currency].filter(Boolean))].map(code => (
                  <option key={code}>{code}</option>
                ))}
              </select>
            </label>
          </div>

          {source.scope === 'collection' && (
            <CardRangeFilter
              label="Card number"
              kind="number"
              from={source.min_number}
              to={source.max_number}
              onFromChange={value => update({ min_number: value || null })}
              onToChange={value => update({ max_number: value || null })}
            />
          )}
        </div>
      )}
    </section>
  )
}

export default function SavedViewFilterEditor({
  definition,
  onChange,
  lists,
  languages,
  shops = [],
  rarities = [],
}) {
  const [expandedKeys, setExpandedKeys] = useState(() => new Set(['0']))
  const totalLeaves = countFilterSources(definition)
  const canAddMore = totalLeaves < 20

  const topNodes = definition.operation === 'source'
    ? [definition]
    : (definition.operands || [])

  const enabledIncludeCount = topNodes.filter(node => !(node.operation === 'source' && (node.source?.exclude || node.source?.enabled === false))).length
  const includeCount = topNodes.filter(node => !(node.operation === 'source' && node.source?.exclude)).length

  const toggleExpand = key => {
    setExpandedKeys(prev => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const updateTopNodes = (nextNodes, { operation = definition.operation === 'source' ? 'any' : definition.operation, deduplicate = definition.deduplicate } = {}) => {
    if (nextNodes.length === 1 && nextNodes[0].operation === 'source') {
      onChange({
        operation: 'source',
        source: { ...nextNodes[0].source, exclude: false, enabled: true },
        sort: definition.sort,
      })
      return
    }
    onChange({
      operation,
      deduplicate: deduplicate ?? false,
      operands: nextNodes,
      sort: definition.sort,
    })
  }

  const addFilter = ({ exclude = false } = {}) => {
    if (!canAddMore) return
    const nextNode = { operation: 'source', source: defaultSavedSource({ exclude }) }
    const wasSingle = definition.operation === 'source'
    const nextNodes = [...topNodes, nextNode]
    const nextIndex = String(nextNodes.length - 1)
    setExpandedKeys(new Set([nextIndex]))
    updateTopNodes(nextNodes, {
      operation: wasSingle ? 'any' : definition.operation,
      deduplicate: wasSingle ? false : (definition.deduplicate ?? false),
    })
  }

  const duplicateAt = index => {
    if (!canAddMore) return
    const cloned = structuredClone(topNodes[index])
    if (cloned.operation === 'source' && cloned.source?.label) {
      cloned.source.label = `${cloned.source.label} (copy)`.slice(0, 60)
    }
    const wasSingle = definition.operation === 'source'
    const nextNodes = [...topNodes.slice(0, index + 1), cloned, ...topNodes.slice(index + 1)]
    setExpandedKeys(new Set([String(index + 1)]))
    updateTopNodes(nextNodes, {
      operation: wasSingle ? 'any' : definition.operation,
      deduplicate: wasSingle ? false : (definition.deduplicate ?? false),
    })
  }

  const removeAt = index => {
    const nextNodes = topNodes.filter((_, i) => i !== index)
    if (nextNodes.length === 0) return
    updateTopNodes(nextNodes)
    setExpandedKeys(new Set(['0']))
  }

  const replaceAt = (index, nextNode) => {
    if (definition.operation === 'source') {
      onChange({ ...nextNode, sort: definition.sort })
      return
    }
    const nextNodes = topNodes.map((item, i) => (i === index ? nextNode : item))
    onChange({ ...definition, operands: nextNodes })
  }

  const showCombineBar = topNodes.length >= 2

  return (
    <div className="space-y-3">
      {showCombineBar && (
        <div className="space-y-2 rounded-xl border border-border bg-bg-elevated/50 p-3">
          {includeCount >= 2 && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-text-secondary">How include filters combine</span>
              <div className="inline-flex rounded-lg border border-border bg-bg-card p-0.5" role="group" aria-label="Combine filters mode">
                <button
                  type="button"
                  aria-pressed={definition.operation === 'any'}
                  onClick={() => onChange({ ...definition, operation: 'any' })}
                  className={`rounded-md px-2.5 py-1 text-xs font-semibold transition-colors ${
                    definition.operation === 'any'
                      ? 'bg-brand-red/20 text-text-primary'
                      : 'text-text-secondary hover:text-text-primary'
                  }`}
                >
                  Combine (OR)
                </button>
                <button
                  type="button"
                  aria-pressed={definition.operation === 'all'}
                  onClick={() => onChange({ ...definition, operation: 'all' })}
                  className={`rounded-md px-2.5 py-1 text-xs font-semibold transition-colors ${
                    definition.operation === 'all'
                      ? 'bg-brand-red/20 text-text-primary'
                      : 'text-text-secondary hover:text-text-primary'
                  }`}
                >
                  Narrow (AND)
                </button>
              </div>
            </div>
          )}

          {definition.operation === 'any' && includeCount >= 2 && (
            <label className="flex cursor-pointer items-start gap-2 text-xs text-text-secondary">
              <input
                type="checkbox"
                className="mt-0.5"
                checked={definition.deduplicate === true}
                onChange={event => onChange({ ...definition, deduplicate: event.target.checked })}
              />
              <span>
                <span className="block font-semibold text-text-primary">Deduplicate identical cards</span>
                <span className="block text-[11px] text-text-muted">
                  Leave off to keep a separate card for each matching filter (and count each copy in estimated value &amp; cart).
                </span>
              </span>
            </label>
          )}

          {includeCount < 2 && (
            <p className="text-[11px] text-text-muted">
              Cards matching the Exclude filter are subtracted from the view.
            </p>
          )}
        </div>
      )}

      <div className="space-y-2.5">
        {topNodes.map((node, index) => {
          const key = String(index)
          if (node.operation === 'source') {
            const isExclude = Boolean(node.source?.exclude)
            const isEnabled = node.source?.enabled !== false
            const wouldLeaveNoEnabledIncludes = !isExclude && isEnabled && enabledIncludeCount <= 1
            return (
              <SourceFilterCard
                key={key}
                source={node.source}
                onChange={source => replaceAt(index, { ...node, source })}
                lists={lists}
                languages={languages}
                shops={shops}
                rarities={rarities}
                defaultLabel={isExclude ? `Exclude ${index + 1}` : `Filter ${index + 1}`}
                expanded={expandedKeys.has(key)}
                onToggleExpand={() => toggleExpand(key)}
                canToggleEnabled={topNodes.length >= 2 && !wouldLeaveNoEnabledIncludes}
                canToggleExclude={topNodes.length >= 2 && !wouldLeaveNoEnabledIncludes}
                canRemove={topNodes.length >= 2 && !wouldLeaveNoEnabledIncludes}
                canDuplicate={canAddMore}
                onDuplicate={() => duplicateAt(index)}
                onRemove={() => removeAt(index)}
              />
            )
          }

          return (
            <section key={key} className="space-y-2 rounded-xl border border-border bg-bg-card/40 p-3">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-bold text-text-primary">
                  Nested group ({node.operation === 'any' ? 'Combine / OR' : 'Narrow / AND'})
                </p>
                {topNodes.length >= 2 && includeCount > 1 && (
                  <button
                    type="button"
                    aria-label={`Remove group ${index + 1}`}
                    onClick={() => removeAt(index)}
                    className="btn-ghost p-1 text-text-secondary hover:text-brand-red"
                  >
                    <Trash2 size={13} aria-hidden="true" />
                  </button>
                )}
              </div>
              <SavedViewFilterEditor
                definition={{ ...node, sort: definition.sort }}
                onChange={next => replaceAt(index, next)}
                lists={lists}
                languages={languages}
                shops={shops}
                rarities={rarities}
              />
            </section>
          )
        })}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className="btn-ghost text-xs"
          disabled={!canAddMore}
          onClick={() => addFilter({ exclude: false })}
        >
          <Plus size={14} aria-hidden="true" /> Add filter
        </button>
        <button
          type="button"
          className="btn-ghost text-xs text-brand-red-light"
          disabled={!canAddMore}
          onClick={() => addFilter({ exclude: true })}
        >
          <MinusCircle size={14} aria-hidden="true" /> Add exclude filter
        </button>
      </div>
    </div>
  )
}
