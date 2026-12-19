import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  ArrowLeft, CheckCircle2, ChevronDown, Clock, ExternalLink, Eye, EyeOff,
  Plus, RefreshCw, RotateCcw, Search, Settings2, ShoppingCart, Sparkles, Star, Store, Trash2, X,
} from 'lucide-react'
import toast from 'react-hot-toast'
import {
  checkNewShopOffers, createShop, deleteShop, getApiErrorMessage,
  getShopOffers, getShops, getSyncStatus, refreshAllShops, refreshShop, rematchShop, searchAllShopOffers, updateShop,
} from '../api/client'
import { useAuth } from '../contexts/AuthContext'
import { useSettings } from '../contexts/SettingsContext'
import { useConfirmDialog } from '../contexts/ConfirmDialogContext'
import PublicToolDisabledNotice from '../components/tools/PublicToolDisabledNotice'
import { useShoppingCart } from '../contexts/ShoppingCartContext'
import { useDebouncedValue } from '../hooks/useDebouncedValue'
import { resolveCardImageUrl } from '../utils/imageUrl'
import { fetchScheduleJobs } from '../utils/fetchScheduleJobs'
import { ScheduleJob } from '../components/FetchSchedules'
import PublicCardDetails from '../components/checklists/PublicCardDetails'
import ShopIcon, { SHOP_ICON_OPTIONS } from '../components/shops/ShopIcon'
import ConditionBadge, { CONDITION_SCALE } from '../components/shops/ConditionBadge'
import SearchableSelect from '../components/ui/SearchableSelect'
import Modal from '../components/ui/Modal'
import Pagination from '../components/ui/Pagination'
import LoadingIndicator from '../components/ui/LoadingIndicator'
import LoadingImage from '../components/ui/LoadingImage'

const OFFER_SORT_OPTIONS = [
  ['singles_first', 'Singles first (A–Z)'],
  ['newest', 'Newest added'],
  ['name_asc', 'Name: A–Z'],
  ['name_desc', 'Name: Z–A'],
  ['price_asc', 'Price: low to high'],
  ['price_desc', 'Price: high to low'],
  ['condition_best', 'Condition: best to worst'],
  ['condition_worst', 'Condition: worst to best'],
  ['quantity_desc', 'Stock: high to low'],
]

const VALID_SORTS = new Set(OFFER_SORT_OPTIONS.map(([value]) => value))
const VALID_CATEGORIES = new Set(['all', 'singles', 'other'])
const VALID_OWNERSHIP = new Set(['all', 'unowned', 'needed', 'owned'])
const VALID_CONDITIONS = new Set(CONDITION_SCALE.map(item => item.code))

const OWNERSHIP_OPTIONS = [
  ['all', 'All cards'],
  ['unowned', 'Not owned yet'],
  ['needed', 'Needed in lists'],
  ['owned', 'Already owned'],
]

const CROSS_SHOP_SORT_OPTIONS = [
  ['price_asc', 'Price: low to high'],
  ['price_desc', 'Price: high to low'],
  ['newest', 'Newest added'],
  ['condition_best', 'Condition: best to worst'],
  ['name_asc', 'Name: A–Z'],
  ['name_desc', 'Name: Z–A'],
]

const LANGUAGE_LABELS = {
  en: 'English',
  de: 'German',
  fr: 'French',
  es: 'Spanish',
  it: 'Italian',
  pt: 'Portuguese',
  jp: 'Japanese',
  ja: 'Japanese',
  ko: 'Korean',
  'zh-tw': 'Traditional Chinese',
  'zh-cn': 'Simplified Chinese',
  nl: 'Dutch',
  pl: 'Polish',
  ru: 'Russian',
}

function formatLanguageOption(code) {
  const normalized = String(code || '').toLowerCase()
  const label = LANGUAGE_LABELS[normalized]
  return label ? `${normalized.toUpperCase()} · ${label}` : normalized.toUpperCase()
}

function parsePriceBound(raw) {
  const cleaned = String(raw ?? '').trim().replace(',', '.')
  if (!cleaned) return null
  const num = Number(cleaned)
  return Number.isFinite(num) && num >= 0 ? num : undefined
}

function formatMoney(price, currency = 'EUR') {
  if (price == null || Number.isNaN(Number(price))) return '—'
  const symbol = currency === 'USD' ? '$' : currency === 'GBP' ? '£' : '€'
  return `${symbol}${Number(price).toFixed(2)}`
}

function formatTimestamp(iso) {
  if (!iso) return 'Never synced'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return 'Never synced'
  return date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
}

function OwnershipPill({ ownership, isMatched, isAdmin }) {
  if (!isMatched) return null
  if (!isAdmin || !ownership) {
    return (
      <span className="rounded border border-green/40 bg-green/10 px-1.5 py-0.5 text-[10px] font-semibold text-green">
        Matched
      </span>
    )
  }
  if (ownership.status === 'needed') {
    const label = ownership.owned_quantity > 0
      ? `Owned ×${ownership.owned_quantity} · Needed`
      : ownership.wishlisted && !ownership.needed_quantity
        ? 'Wishlisted'
        : 'Needed'
    return (
      <span
        title="Still needed in your collections, binders, or wishlist"
        className="rounded border border-yellow/40 bg-yellow/10 px-1.5 py-0.5 text-[10px] font-semibold text-yellow"
      >
        {label}
      </span>
    )
  }
  if (ownership.status === 'owned') {
    return (
      <span
        title={`You own ${ownership.owned_quantity} cop${ownership.owned_quantity === 1 ? 'y' : 'ies'} of this card`}
        className="rounded border border-green/40 bg-green/10 px-1.5 py-0.5 text-[10px] font-semibold text-green"
      >
        Owned ×{ownership.owned_quantity}
      </span>
    )
  }
  return (
    <span
      title="Not yet owned in your collections or binders"
      className="rounded border border-blue/40 bg-blue/10 px-1.5 py-0.5 text-[10px] font-semibold text-blue"
    >
      Not owned
    </span>
  )
}

function ShopOfferCard({ offer, isAdmin, showShop = false, onInspectCard, onAddToCart }) {
  const badges = [
    offer.language ? offer.language.toUpperCase() : null,
    offer.card?.rarity || null,
    offer.is_reverse_holo ? 'Reverse Holo' : offer.is_foil ? 'Foil' : null,
    offer.is_first_edition ? '1st Ed' : null,
  ].filter(Boolean)

  return (
    <article className="flex min-w-0 gap-3 rounded-xl border border-border bg-bg-card p-3 transition-colors hover:border-text-muted/30">
      {offer.card ? (
        <button
          type="button"
          onClick={() => onInspectCard?.(offer)}
          aria-label={`View ${offer.card.name} details`}
          className="shrink-0 rounded focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-brand-red"
        >
          <LoadingImage
            src={resolveCardImageUrl(offer.card)}
            alt={offer.card.name}
            className="h-20 w-14 rounded object-contain bg-bg-elevated transition-opacity hover:opacity-90"
          />
        </button>
      ) : (
        <div className="grid h-20 w-14 shrink-0 place-items-center rounded border border-border bg-bg-elevated text-text-muted">
          <Store size={18} aria-hidden="true" />
        </div>
      )}
      <div className="flex min-w-0 flex-1 flex-col justify-between gap-2">
        <div className="min-w-0 space-y-0.5">
          <div className="flex items-start justify-between gap-2">
            <div className="flex min-w-0 items-center gap-1.5">
              {offer.card ? (
                <button
                  type="button"
                  onClick={() => onInspectCard?.(offer)}
                  title={offer.product_name}
                  className="truncate text-left text-sm font-bold text-text-primary transition-colors hover:text-brand-red focus-visible:outline-hidden focus-visible:underline"
                >
                  {offer.product_name}
                </button>
              ) : (
                <h2 className="truncate text-sm font-bold text-text-primary" title={offer.product_name}>
                  {offer.product_name}
                </h2>
              )}
              {offer.is_new && (
                <span
                  title="Newly added in recent fetch"
                  className="inline-flex shrink-0 items-center gap-0.5 rounded border border-yellow/50 bg-yellow/15 px-1.5 py-0.5 text-[10px] font-bold leading-none text-yellow"
                >
                  <Sparkles size={10} aria-hidden="true" /> New
                </span>
              )}
            </div>
            <span className="shrink-0 text-sm font-extrabold tabular-nums text-green">
              {formatMoney(offer.price, offer.currency)}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-text-secondary">
            {showShop && offer.shop && (
              <Link
                to={`/shops/${offer.shop.id}`}
                className="inline-flex items-center gap-1 font-semibold text-green hover:underline"
              >
                <ShopIcon icon={offer.shop.icon} size={11} />
                <span>{offer.shop.name}</span>
              </Link>
            )}
            <span className="truncate">
              {[offer.card?.set_name || offer.set_name, offer.card_number ? `#${offer.card_number}` : null, offer.category !== 'singles' ? offer.category_label : null].filter(Boolean).join(' · ') || offer.category_label}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1 pt-1">
            <span className="rounded border border-border bg-bg-elevated px-1.5 py-0.5 text-[10px] font-semibold text-text-secondary">
              Qty: {offer.quantity}
            </span>
            <ConditionBadge condition={offer.condition} />
            <OwnershipPill ownership={offer.ownership} isMatched={Boolean(offer.card_id)} isAdmin={isAdmin} />
            {badges.map(tag => (
              <span key={tag} className="rounded border border-border bg-bg-elevated px-1.5 py-0.5 text-[10px] font-semibold text-text-secondary">
                {tag}
              </span>
            ))}
          </div>
        </div>
        <div className="flex items-center justify-between gap-2 border-t border-border pt-1.5 text-[11px]">
          <span className="truncate text-text-muted" title={offer.comment || undefined}>
            {offer.comment || (offer.card ? [offer.card.set_name || offer.card.set_ref?.name || offer.set_name || offer.card.set_id, offer.card.number ? `#${offer.card.number}` : null].filter(Boolean).join(' ') : 'External listing')}
          </span>
          <div className="flex shrink-0 items-center gap-2">
            {offer.card && onAddToCart && (
              <button
                type="button"
                onClick={() => onAddToCart(offer)}
                aria-label={`Add ${offer.card.name} to cart`}
                title="Add to shopping cart"
                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-semibold text-green transition-colors hover:bg-green/10 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-green"
              >
                <ShoppingCart size={12} aria-hidden="true" /> Cart
              </button>
            )}
            {offer.product_url && (
              <a
                href={offer.product_url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 font-semibold text-blue hover:underline"
              >
                Cardmarket <ExternalLink size={11} aria-hidden="true" />
              </a>
            )}
          </div>
        </div>
      </div>
    </article>
  )
}

function ShopSyncProgress({ isAdmin, shopId = null }) {
  const queryClient = useQueryClient()
  const hadActiveRef = useRef(false)
  const { data: syncStatus } = useQuery({
    queryKey: ['sync-status'],
    queryFn: () => getSyncStatus().then(response => response.data),
    enabled: isAdmin,
    refetchInterval: query => {
      const jobs = fetchScheduleJobs('shop_offers', query.state.data?.jobs)
      return jobs.length > 0 ? 2500 : 15000
    },
  })
  const allShopJobs = fetchScheduleJobs('shop_offers', syncStatus?.jobs)
  const jobs = shopId != null
    ? allShopJobs.filter(item => item.job.shop_id == null || String(item.job.shop_id) === String(shopId))
    : allShopJobs

  useEffect(() => {
    if (jobs.length > 0) {
      hadActiveRef.current = true
    } else if (hadActiveRef.current) {
      hadActiveRef.current = false
      queryClient.invalidateQueries({ queryKey: ['shops'] })
      if (shopId != null) {
        queryClient.invalidateQueries({ queryKey: ['shop-offers', String(shopId)] })
      } else {
        queryClient.invalidateQueries({ queryKey: ['shop-offers'] })
      }
    }
  }, [jobs.length, queryClient, shopId])

  if (!isAdmin || jobs.length === 0) return null
  return (
    <section aria-label="Shop sync progress" className="rounded-2xl border border-border bg-bg-card p-4 space-y-2">
      <p className="text-xs font-bold text-text-primary">Shop sync activity</p>
      <ul className="space-y-2">
        {jobs.map(item => <ScheduleJob key={item.job.id} item={item} label="External shop offers" />)}
      </ul>
    </section>
  )
}

function ShopFormModal({ shop, onClose, onSaved }) {
  const isEdit = Boolean(shop?.id)
  const [url, setUrl] = useState(shop?.url || '')
  const [name, setName] = useState(shop?.name || '')
  const [icon, setIcon] = useState(shop?.icon || 'store')
  const [customEmoji, setCustomEmoji] = useState(
    shop?.icon && !SHOP_ICON_OPTIONS.some(opt => opt.id === shop.icon) ? shop.icon : '',
  )
  const [description, setDescription] = useState(shop?.description || '')
  const [isHidden, setIsHidden] = useState(Boolean(shop?.is_hidden))
  const [isPublic, setIsPublic] = useState(Boolean(shop?.is_public))
  const [isFavorite, setIsFavorite] = useState(Boolean(shop?.is_favorite))

  const save = useMutation({
    mutationFn: () => {
      const payload = {
        url: url.trim(),
        name: name.trim() || undefined,
        icon: customEmoji.trim() || icon,
        description: description.trim(),
        is_hidden: isHidden,
        is_public: isPublic,
        is_favorite: isFavorite,
      }
      return isEdit ? updateShop(shop.id, payload) : createShop(payload)
    },
    onSuccess: saved => {
      toast.success(isEdit ? 'Shop updated' : 'Shop added')
      onSaved(saved)
    },
    onError: error => toast.error(getApiErrorMessage(error)),
  })

  return (
    <Modal isOpen title={isEdit ? `Manage ${shop.name}` : 'Add Cardmarket shop'} size="md" onClose={save.isPending ? undefined : onClose}>
      <form
        className="space-y-4 p-4 sm:p-5"
        onSubmit={event => {
          event.preventDefault()
          save.mutate()
        }}
      >
        <label className="block text-xs text-text-secondary">
          Cardmarket offers URL
          <input
            type="url"
            required
            className="input mt-1 w-full"
            placeholder="https://www.cardmarket.com/en/Pokemon/Users/ShopName/Offers"
            value={url}
            onChange={event => setUrl(event.target.value)}
          />
        </label>

        <label className="block text-xs text-text-secondary">
          Display name <span className="text-text-muted">(optional — defaults to seller username)</span>
          <input
            type="text"
            maxLength={120}
            className="input mt-1 w-full"
            placeholder="SpaceCardsKE"
            value={name}
            onChange={event => setName(event.target.value)}
          />
        </label>

        <div className="space-y-2">
          <p className="text-xs text-text-secondary">Shop icon</p>
          <div className="grid grid-cols-5 gap-2">
            {SHOP_ICON_OPTIONS.map(({ id, label, Icon }) => {
              const selected = !customEmoji.trim() && icon === id
              return (
                <button
                  key={id}
                  type="button"
                  aria-pressed={selected}
                  title={label}
                  aria-label={label}
                  onClick={() => {
                    setCustomEmoji('')
                    setIcon(id)
                  }}
                  className={`flex min-h-10 items-center justify-center rounded-xl border transition-colors ${
                    selected
                      ? 'border-brand-red bg-brand-red/15 text-text-primary'
                      : 'border-border bg-bg-elevated text-text-secondary hover:text-text-primary'
                  }`}
                >
                  <Icon size={18} aria-hidden="true" />
                </button>
              )
            })}
          </div>
          <label className="block text-[11px] text-text-muted">
            Or use a custom emoji
            <input
              type="text"
              maxLength={8}
              className="input mt-1 w-full text-sm"
              placeholder="e.g. 🏪 or ⚡"
              value={customEmoji}
              onChange={event => setCustomEmoji(event.target.value)}
            />
          </label>
        </div>

        <label className="block text-xs text-text-secondary">
          Description <span className="text-text-muted">(optional)</span>
          <textarea
            rows={3}
            maxLength={1000}
            className="input mt-1 w-full resize-y"
            placeholder="Shipping notes, local pickup, specialties..."
            value={description}
            onChange={event => setDescription(event.target.value)}
          />
        </label>

        <div className="space-y-2 rounded-xl border border-border bg-bg-elevated/50 p-3">
          <label className="flex cursor-pointer items-start gap-2.5 text-xs">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={isFavorite}
              onChange={event => setIsFavorite(event.target.checked)}
            />
            <span>
              <span className="block font-semibold text-text-primary">Favourite shop (pin to top)</span>
              <span className="block text-[11px] text-text-muted">
                Always displays this shop at the top of the Shops list and availability popovers.
              </span>
            </span>
          </label>

          <label className="flex cursor-pointer items-start gap-2.5 text-xs">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={isHidden}
              onChange={event => setIsHidden(event.target.checked)}
            />
            <span>
              <span className="block font-semibold text-text-primary">Hide from card availability &amp; auto-refresh</span>
              <span className="block text-[11px] text-text-muted">
                Excludes this shop from availability hints, Saved Views, and scheduled refreshes while keeping its stored offers.
              </span>
            </span>
          </label>

          <label className="flex cursor-pointer items-start gap-2.5 text-xs">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={isPublic}
              onChange={event => setIsPublic(event.target.checked)}
            />
            <span>
              <span className="block font-semibold text-text-primary">Visible to public guests</span>
              <span className="block text-[11px] text-text-muted">
                Allow visitors to browse this shop and see its stock indicators on public pages.
              </span>
            </span>
          </label>
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2 pt-2">
          <button type="button" className="btn-ghost" disabled={save.isPending} onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn-primary" disabled={!url.trim() || save.isPending}>
            {save.isPending ? <LoadingIndicator compact label="Saving shop" /> : isEdit ? 'Save changes' : 'Add shop'}
          </button>
        </div>
      </form>
    </Modal>
  )
}

function ShopDetailView({ shopId, isAdmin }) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const confirm = useConfirmDialog()
  const cart = useShoppingCart()
  const [searchParams, setSearchParams] = useSearchParams()

  const categoryParam = searchParams.get('category') || 'all'
  const category = VALID_CATEGORIES.has(categoryParam) ? categoryParam : 'all'
  const setName = searchParams.get('set') || ''
  const rarity = searchParams.get('rarity') || ''
  const selectedConditions = (searchParams.get('condition') || '')
    .split(',')
    .map(item => item.trim().toUpperCase())
    .filter(code => VALID_CONDITIONS.has(code))
  const language = searchParams.get('lang') || ''
  const matchedOnly = searchParams.get('matched') === '1'
  const newOnly = searchParams.get('new_only') === '1'
  const ownershipParam = searchParams.get('ownership') || 'all'
  const ownership = isAdmin && VALID_OWNERSHIP.has(ownershipParam) ? ownershipParam : 'all'
  const sortParam = searchParams.get('sort') || 'singles_first'
  const sort = VALID_SORTS.has(sortParam) ? sortParam : 'singles_first'
  const rawPage = Number(searchParams.get('page') || '1')
  const page = Number.isInteger(rawPage) && rawPage >= 1 ? rawPage : 1

  const urlQ = searchParams.get('q') || ''
  const urlMin = searchParams.get('min') || ''
  const urlMax = searchParams.get('max') || ''

  const [q, setQ] = useState(urlQ)
  const [minPrice, setMinPrice] = useState(urlMin)
  const [maxPrice, setMaxPrice] = useState(urlMax)
  const [editing, setEditing] = useState(false)
  const [inspectOffer, setInspectOffer] = useState(null)
  const [moreActionsOpen, setMoreActionsOpen] = useState(false)

  useEffect(() => { setQ(urlQ) }, [urlQ, shopId])
  useEffect(() => { setMinPrice(urlMin) }, [urlMin, shopId])
  useEffect(() => { setMaxPrice(urlMax) }, [urlMax, shopId])

  const debouncedQ = useDebouncedValue(q, 250)
  const debouncedMinPrice = useDebouncedValue(minPrice, 250)
  const debouncedMaxPrice = useDebouncedValue(maxPrice, 250)

  const updateParams = useCallback((patch, { resetPage = true } = {}) => {
    setSearchParams(previous => {
      const next = new URLSearchParams(previous)
      Object.entries(patch).forEach(([key, value]) => {
        if (value === null || value === undefined || value === '' || value === false) {
          next.delete(key)
        } else {
          next.set(key, String(value))
        }
      })
      if (resetPage && !('page' in patch)) {
        next.delete('page')
      }
      if (next.get('category') === 'all') next.delete('category')
      if (next.get('ownership') === 'all') next.delete('ownership')
      if (next.get('sort') === 'singles_first') next.delete('sort')
      if (next.get('page') === '1') next.delete('page')
      return next
    }, { replace: true })
  }, [setSearchParams])

  useEffect(() => {
    const nextQ = debouncedQ.trim()
    const nextMin = debouncedMinPrice.trim()
    const nextMax = debouncedMaxPrice.trim()
    if (nextQ !== urlQ || nextMin !== urlMin || nextMax !== urlMax) {
      updateParams({ q: nextQ || null, min: nextMin || null, max: nextMax || null })
    }
  }, [debouncedQ, debouncedMinPrice, debouncedMaxPrice, urlQ, urlMin, urlMax, updateParams])

  const parsedMinPrice = parsePriceBound(debouncedMinPrice)
  const parsedMaxPrice = parsePriceBound(debouncedMaxPrice)
  const liveMinInvalid = parsePriceBound(minPrice) === undefined
  const liveMaxInvalid = parsePriceBound(maxPrice) === undefined
  const priceBoundsInvalid = liveMinInvalid || liveMaxInvalid || parsedMinPrice === undefined || parsedMaxPrice === undefined || (parsedMinPrice !== null && parsedMaxPrice !== null && parsedMinPrice > parsedMaxPrice)
  const conditionParam = selectedConditions.join(',')

  const { data, isPending, isFetching, isError, error, refetch } = useQuery({
    queryKey: ['shop-offers', shopId, category, debouncedQ.trim(), setName, rarity, conditionParam, language, parsedMinPrice, parsedMaxPrice, matchedOnly, newOnly, ownership, sort, page, isAdmin],
    queryFn: ({ signal }) => getShopOffers(shopId, {
      category,
      q: debouncedQ.trim() || undefined,
      set_name: setName || undefined,
      rarity: rarity || undefined,
      condition: conditionParam || undefined,
      language: language || undefined,
      min_price: !priceBoundsInvalid && parsedMinPrice !== null ? parsedMinPrice : undefined,
      max_price: !priceBoundsInvalid && parsedMaxPrice !== null ? parsedMaxPrice : undefined,
      matched_only: matchedOnly,
      new_only: newOnly,
      ownership: isAdmin && ownership !== 'all' ? ownership : undefined,
      sort,
      page,
      page_size: 48,
    }, signal),
    enabled: !priceBoundsInvalid,
    placeholderData: previous => previous,
  })

  const hasActiveFilters = Boolean(
    category !== 'all' || q.trim() || setName || rarity || selectedConditions.length > 0 || language || minPrice.trim() || maxPrice.trim() || matchedOnly || newOnly || ownership !== 'all',
  )

  const resetFilters = () => {
    setQ('')
    setMinPrice('')
    setMaxPrice('')
    setSearchParams(new URLSearchParams(), { replace: true })
  }

  const toggleCondition = code => {
    const next = selectedConditions.includes(code)
      ? selectedConditions.filter(item => item !== code)
      : [...selectedConditions, code]
    updateParams({ condition: next.length ? next.join(',') : null })
  }

  const handleAddToCart = cart
    ? offer => cart.openEditor({ card: offer.card, initialVariant: offer.variant_key, initialQuantity: 1 })
    : null

  const refreshMutation = useMutation({
    mutationFn: () => refreshShop(shopId),
    onSuccess: () => {
      toast.success('Full shop refresh queued')
      queryClient.invalidateQueries({ queryKey: ['sync-status'] })
      queryClient.invalidateQueries({ queryKey: ['shops'] })
      queryClient.invalidateQueries({ queryKey: ['shop-offers', shopId] })
    },
    onError: err => toast.error(getApiErrorMessage(err)),
  })

  const checkNewMutation = useMutation({
    mutationFn: () => checkNewShopOffers(shopId),
    onSuccess: () => {
      toast.success('Check for new offers queued')
      queryClient.invalidateQueries({ queryKey: ['sync-status'] })
      queryClient.invalidateQueries({ queryKey: ['shops'] })
      queryClient.invalidateQueries({ queryKey: ['shop-offers', shopId] })
    },
    onError: err => toast.error(getApiErrorMessage(err)),
  })

  const rematchMutation = useMutation({
    mutationFn: () => rematchShop(shopId),
    onSuccess: result => {
      toast.success(`Matched ${result.matched} singles to your catalogue`)
      queryClient.invalidateQueries({ queryKey: ['shops'] })
      queryClient.invalidateQueries({ queryKey: ['shop-offers', shopId] })
    },
    onError: err => toast.error(getApiErrorMessage(err)),
  })

  const toggleHiddenMutation = useMutation({
    mutationFn: nextHidden => updateShop(shopId, { is_hidden: nextHidden }),
    onSuccess: updated => {
      toast.success(updated.is_hidden ? 'Shop hidden from availability & auto-refresh' : 'Shop restored to availability & auto-refresh')
      queryClient.invalidateQueries({ queryKey: ['shops'] })
      queryClient.invalidateQueries({ queryKey: ['shop-offers', shopId] })
    },
    onError: err => toast.error(getApiErrorMessage(err)),
  })

  const toggleFavoriteMutation = useMutation({
    mutationFn: nextFavorite => updateShop(shopId, { is_favorite: nextFavorite }),
    onSuccess: updated => {
      toast.success(updated.is_favorite ? `${updated.name} pinned to favourites` : `${updated.name} removed from favourites`)
      queryClient.invalidateQueries({ queryKey: ['shops'] })
      queryClient.invalidateQueries({ queryKey: ['shop-offers', shopId] })
    },
    onError: err => toast.error(getApiErrorMessage(err)),
  })

  const deleteMutation = useMutation({
    mutationFn: () => deleteShop(shopId),
    onSuccess: () => {
      toast.success('Shop removed')
      queryClient.invalidateQueries({ queryKey: ['shops'] })
      navigate('/shops')
    },
    onError: err => toast.error(getApiErrorMessage(err)),
  })

  const shop = data?.shop
  const offers = data?.offers || []
  const pages = Math.max(1, Math.ceil((data?.total || 0) / 48))

  if (isPending) {
    return <div className="mx-auto max-w-6xl py-10"><LoadingIndicator label="Loading shop offers" /></div>
  }

  if (isError || !shop) {
    return (
      <div className="mx-auto max-w-4xl space-y-4 py-8">
        <Link to="/shops" className="btn-ghost inline-flex items-center gap-1.5 text-xs">
          <ArrowLeft size={14} aria-hidden="true" /> Back to Shops
        </Link>
        <p role="alert" className="text-sm text-brand-red">{isError ? getApiErrorMessage(error) : 'Shop not found.'}</p>
        <button type="button" className="btn-ghost text-xs" onClick={() => refetch()}>Try again</button>
      </div>
    )
  }

  return (
    <div className="mx-auto max-w-6xl space-y-6 py-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link to="/shops" className="btn-ghost inline-flex items-center gap-1.5 text-xs">
          <ArrowLeft size={14} aria-hidden="true" /> All Shops
        </Link>
        <a
          href={shop.url}
          target="_blank"
          rel="noopener noreferrer"
          className="btn-ghost inline-flex items-center gap-1.5 text-xs text-blue"
        >
          Open on Cardmarket <ExternalLink size={14} aria-hidden="true" />
        </a>
      </div>

      <section className="rounded-2xl border border-border bg-bg-card p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex min-w-0 items-start gap-3.5">
            <span className="grid size-12 shrink-0 place-items-center rounded-2xl border border-border bg-bg-elevated text-green">
              <ShopIcon icon={shop.icon} size={24} />
            </span>
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-xl font-extrabold text-text-primary">{shop.name}</h1>
                {isAdmin ? (
                  <button
                    type="button"
                    aria-pressed={Boolean(shop.is_favorite)}
                    aria-label={shop.is_favorite ? `Remove ${shop.name} from favourites` : `Add ${shop.name} to favourites`}
                    title={shop.is_favorite ? 'Remove from favourites' : 'Pin as favourite'}
                    disabled={toggleFavoriteMutation.isPending}
                    onClick={() => toggleFavoriteMutation.mutate(!shop.is_favorite)}
                    className={`inline-flex size-8 items-center justify-center rounded-lg border transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-yellow ${
                      shop.is_favorite
                        ? 'border-yellow/50 bg-yellow/15 text-yellow hover:bg-yellow/25'
                        : 'border-border bg-bg-elevated text-text-muted hover:text-yellow'
                    }`}
                  >
                    <Star size={15} className={shop.is_favorite ? 'fill-current' : ''} aria-hidden="true" />
                  </button>
                ) : shop.is_favorite ? (
                  <span title="Favourite shop" className="inline-flex items-center text-yellow">
                    <Star size={15} className="fill-current" aria-hidden="true" />
                  </span>
                ) : null}
                {shop.is_hidden && <span className="badge-yellow text-[10px]"><EyeOff size={11} aria-hidden="true" /> Hidden from availability</span>}
                {shop.is_public && <span className="badge-blue text-[10px]"><Eye size={11} aria-hidden="true" /> Public</span>}
              </div>
              {shop.description && <p className="text-xs leading-relaxed text-text-secondary">{shop.description}</p>}
              <p className="flex flex-wrap items-center gap-3 text-[11px] text-text-muted">
                <span>Seller: <strong className="text-text-secondary">{shop.seller_username}</strong></span>
                <span className="inline-flex items-center gap-1"><Clock size={12} aria-hidden="true" /> Last full sync: {formatTimestamp(shop.last_synced_at)}</span>
                {isAdmin && shop.last_sync_counts && (shop.last_sync_counts.new > 0 || shop.last_sync_counts.deactivated > 0) && (
                  <span>
                    Last change:{' '}
                    {shop.last_sync_counts.new > 0 && <strong className="text-green">+{shop.last_sync_counts.new} added</strong>}
                    {shop.last_sync_counts.new > 0 && shop.last_sync_counts.deactivated > 0 ? ' · ' : ''}
                    {shop.last_sync_counts.deactivated > 0 && <strong className="text-yellow">-{shop.last_sync_counts.deactivated} removed</strong>}
                  </span>
                )}
                {shop.last_checked_at && shop.last_checked_at !== shop.last_synced_at && (
                  <span>Checked: {formatTimestamp(shop.last_checked_at)}</span>
                )}
              </p>
            </div>
          </div>

          {isAdmin && (
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" className="btn-primary text-xs" disabled={refreshMutation.isPending} onClick={() => refreshMutation.mutate()}>
                <RefreshCw size={14} className={refreshMutation.isPending ? 'animate-spin' : ''} aria-hidden="true" /> Refresh all
              </button>
              <button type="button" className="btn-ghost text-xs" disabled={checkNewMutation.isPending} onClick={() => checkNewMutation.mutate()}>
                <Sparkles size={14} aria-hidden="true" /> Check new
              </button>
              <button type="button" className="btn-ghost text-xs" onClick={() => setEditing(true)}>
                <Settings2 size={14} aria-hidden="true" /> Manage
              </button>
              <button
                type="button"
                className="btn-ghost border border-border text-xs sm:hidden"
                aria-expanded={moreActionsOpen}
                onClick={() => setMoreActionsOpen(prev => !prev)}
              >
                More <ChevronDown size={13} className={`transition-transform ${moreActionsOpen ? 'rotate-180' : ''}`} aria-hidden="true" />
              </button>
              <div className={`${moreActionsOpen ? 'flex w-full flex-wrap items-center gap-2 pt-1' : 'hidden'} sm:flex sm:w-auto sm:flex-wrap sm:items-center sm:gap-2 sm:pt-0`}>
                <button type="button" className="btn-ghost text-xs" disabled={rematchMutation.isPending} onClick={() => rematchMutation.mutate()}>
                  <CheckCircle2 size={14} aria-hidden="true" /> Re-match cards
                </button>
                <button
                  type="button"
                  className="btn-ghost text-xs"
                  disabled={toggleHiddenMutation.isPending}
                  onClick={() => toggleHiddenMutation.mutate(!shop.is_hidden)}
                >
                  {shop.is_hidden ? <Eye size={14} aria-hidden="true" /> : <EyeOff size={14} aria-hidden="true" />}
                  {shop.is_hidden ? 'Show in availability' : 'Hide from availability'}
                </button>
                <button
                  type="button"
                  className="btn-ghost text-xs text-brand-red"
                  disabled={deleteMutation.isPending}
                  onClick={async () => {
                    const ok = await confirm({
                      title: `Delete ${shop.name}?`,
                      message: 'This removes the shop and all of its stored offers from your database.',
                      confirmLabel: 'Delete shop',
                      destructive: true,
                    })
                    if (ok) deleteMutation.mutate()
                  }}
                >
                  <Trash2 size={14} aria-hidden="true" /> Delete
                </button>
              </div>
            </div>
          )}
        </div>

        {isAdmin && shop.last_sync_status === 'error' && shop.last_sync_error && (
          <p role="alert" className="rounded-xl border border-brand-red/40 bg-brand-red/10 px-3 py-2 text-xs text-brand-red-light">
            Last refresh failed: {shop.last_sync_error}
          </p>
        )}

        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div className="rounded-xl border border-border bg-bg-elevated/60 p-3">
            <dt className="text-[11px] text-text-muted">Total active offers</dt>
            <dd className="mt-1 text-lg font-extrabold tabular-nums text-text-primary">{shop.offer_counts.total.toLocaleString('en')}</dd>
          </div>
          <div className="rounded-xl border border-border bg-bg-elevated/60 p-3">
            <dt className="text-[11px] text-text-muted">Singles (prioritized)</dt>
            <dd className="mt-1 text-lg font-extrabold tabular-nums text-green">{shop.offer_counts.singles.toLocaleString('en')}</dd>
          </div>
          <div className="rounded-xl border border-border bg-bg-elevated/60 p-3">
            <dt className="text-[11px] text-text-muted">Other products</dt>
            <dd className="mt-1 text-lg font-extrabold tabular-nums text-text-primary">{shop.offer_counts.other.toLocaleString('en')}</dd>
          </div>
          <div className="rounded-xl border border-border bg-bg-elevated/60 p-3">
            <dt className="text-[11px] text-text-muted">Matched to catalogue</dt>
            <dd className="mt-1 text-lg font-extrabold tabular-nums text-blue">{shop.offer_counts.matched.toLocaleString('en')}</dd>
          </div>
        </dl>
      </section>

      <ShopSyncProgress isAdmin={isAdmin} shopId={shop.id} />

      <section className="space-y-4">
        <div className="space-y-3 rounded-2xl border border-border bg-bg-card p-3 sm:p-4" aria-label="Filter and sort shop offers">
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Offer category">
              {[
                ['all', `All (${shop.offer_counts.total})`],
                ['singles', `Singles (${shop.offer_counts.singles})`],
                ['other', `Other (${shop.offer_counts.other})`],
              ].map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={category === value}
                  onClick={() => updateParams({ category: value })}
                  className={`rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors ${
                    category === value
                      ? 'border-brand-red bg-brand-red/15 text-text-primary'
                      : 'border-border bg-bg-elevated text-text-secondary hover:text-text-primary'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="relative min-w-[12rem] flex-1">
              <Search size={14} aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-text-muted" />
              <input
                type="search"
                className="input w-full pl-9 text-xs"
                placeholder="Search by card name, number, or note..."
                aria-label="Filter by name"
                value={q}
                onChange={event => setQ(event.target.value)}
              />
            </div>

            <label className="inline-flex min-w-[11rem] flex-col text-[11px] text-text-secondary sm:flex-row sm:items-center sm:gap-2">
              <span className="shrink-0 font-semibold">Sort by</span>
              <select
                aria-label="Sort offers"
                className="select text-xs"
                value={sort}
                onChange={event => updateParams({ sort: event.target.value })}
              >
                {OFFER_SORT_OPTIONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <SearchableSelect
              label="Set (collection)"
              value={setName}
              onChange={value => updateParams({ set: value || null })}
              options={[
                { value: '', label: 'All sets' },
                ...(data?.filters?.sets || []).map(item => ({ value: item, label: item })),
              ]}
            />

            <SearchableSelect
              label="Rarity"
              value={rarity}
              onChange={value => updateParams({ rarity: value || null })}
              options={[
                { value: '', label: 'All rarities' },
                ...(data?.filters?.rarities || []).map(item => ({ value: item, label: item })),
              ]}
            />

            <SearchableSelect
              label="Language"
              value={language}
              onChange={value => updateParams({ lang: value || null })}
              options={[
                { value: '', label: 'All languages' },
                ...(data?.filters?.languages || []).map(code => ({ value: code, label: formatLanguageOption(code) })),
              ]}
            />

            <label className="block text-xs text-text-secondary">
              Min price (€)
              <input
                type="text"
                inputMode="decimal"
                maxLength={12}
                className="input mt-1 w-full text-xs"
                placeholder={data?.filters?.price_bounds?.min != null ? String(data.filters.price_bounds.min.toFixed(2)) : '0.00'}
                aria-label="Minimum price"
                value={minPrice}
                onChange={event => setMinPrice(event.target.value)}
              />
            </label>

            <label className="block text-xs text-text-secondary">
              Max price (€)
              <input
                type="text"
                inputMode="decimal"
                maxLength={12}
                className="input mt-1 w-full text-xs"
                placeholder={data?.filters?.price_bounds?.max != null ? String(data.filters.price_bounds.max.toFixed(2)) : 'Any'}
                aria-label="Maximum price"
                value={maxPrice}
                onChange={event => setMaxPrice(event.target.value)}
              />
            </label>
          </div>

          {priceBoundsInvalid && (
            <p role="alert" className="text-xs text-brand-red-light">
              Enter valid non-negative prices with minimum no greater than maximum.
            </p>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-2.5">
            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter by condition">
              <span className="mr-1 text-xs font-semibold text-text-secondary">Condition:</span>
              {CONDITION_SCALE.map(tier => {
                const selected = selectedConditions.includes(tier.code)
                const availableInShop = !data?.filters?.conditions?.length || data.filters.conditions.includes(tier.code)
                return (
                  <button
                    key={tier.code}
                    type="button"
                    aria-pressed={selected}
                    title={`${tier.code} — ${tier.name}: ${tier.summary}`}
                    onClick={() => toggleCondition(tier.code)}
                    className={`inline-flex min-h-8 items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-bold transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-brand-red ${
                      selected ? tier.activeClass : tier.badgeClass
                    } ${!availableInShop && !selected ? 'opacity-45' : ''}`}
                  >
                    <span className={`size-1.5 rounded-full ${tier.dotClass}`} aria-hidden="true" />
                    {tier.code}
                  </button>
                )
              })}
            </div>

            <div className="flex flex-wrap items-center gap-3">
              {isAdmin && (
                <label className="inline-flex items-center gap-1.5 text-xs text-text-secondary">
                  <span className="shrink-0 whitespace-nowrap font-semibold">Collection:</span>
                  <select
                    aria-label="Filter by collection ownership"
                    className="select py-1 text-xs"
                    value={ownership}
                    onChange={event => updateParams({ ownership: event.target.value })}
                  >
                    {OWNERSHIP_OPTIONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                  </select>
                </label>
              )}

              <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-text-secondary">
                <input
                  type="checkbox"
                  checked={newOnly}
                  onChange={event => updateParams({ new_only: event.target.checked ? '1' : null })}
                />
                <span>New only{shop.offer_counts.new > 0 ? ` (${shop.offer_counts.new})` : ''}</span>
              </label>

              <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-text-secondary">
                <input
                  type="checkbox"
                  checked={matchedOnly}
                  onChange={event => updateParams({ matched: event.target.checked ? '1' : null })}
                />
                Matched cards only
              </label>

              {hasActiveFilters && (
                <button type="button" className="btn-ghost px-2.5 py-1 text-xs" onClick={resetFilters}>
                  <RotateCcw size={13} aria-hidden="true" /> Clear filters
                </button>
              )}
            </div>
          </div>
        </div>

        <Pagination label="Shop offers" position="top" page={page} pages={pages} onChange={nextPage => updateParams({ page: nextPage }, { resetPage: false })} disabled={isFetching} />

        {offers.length === 0 ? (
          <div className="rounded-2xl border border-border bg-bg-card p-8 text-center text-sm text-text-muted">
            {shop.offer_counts.total === 0
              ? 'No offers stored yet. Use Refresh all to fetch current Cardmarket listings.'
              : 'No offers match the current filters.'}
          </div>
        ) : (
          <div className={`grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 ${isFetching ? 'opacity-70' : ''}`}>
            {offers.map(offer => (
              <ShopOfferCard
                key={offer.id}
                offer={offer}
                isAdmin={isAdmin}
                onInspectCard={setInspectOffer}
                onAddToCart={handleAddToCart}
              />
            ))}
          </div>
        )}

        <Pagination label="Shop offers" position="bottom" page={page} pages={pages} onChange={nextPage => updateParams({ page: nextPage }, { resetPage: false })} disabled={isFetching} />
      </section>

      {inspectOffer?.card && (
        <PublicCardDetails
          privateAccess={isAdmin}
          card={inspectOffer.card}
          initialVariantKey={inspectOffer.variant_key}
          onClose={() => setInspectOffer(null)}
        />
      )}

      {editing && (
        <ShopFormModal
          shop={shop}
          onClose={() => setEditing(false)}
          onSaved={() => {
            setEditing(false)
            queryClient.invalidateQueries({ queryKey: ['shops'] })
            queryClient.invalidateQueries({ queryKey: ['shop-offers', shopId] })
          }}
        />
      )}
    </div>
  )
}

function CrossShopSearch({ isAdmin }) {
  const cart = useShoppingCart()
  const [query, setQuery] = useState('')
  const [newOnly, setNewOnly] = useState(false)
  const [ownership, setOwnership] = useState('all')
  const [sort, setSort] = useState('price_asc')
  const [page, setPage] = useState(1)
  const [inspectOffer, setInspectOffer] = useState(null)

  const debouncedQuery = useDebouncedValue(query.trim(), 250)
  const active = Boolean(debouncedQuery || newOnly || (isAdmin && ownership !== 'all'))

  const { data, isPending, isFetching, isError, error } = useQuery({
    queryKey: ['all-shop-offers', debouncedQuery, newOnly, ownership, sort, page, isAdmin],
    queryFn: ({ signal }) => searchAllShopOffers({
      q: debouncedQuery || undefined,
      new_only: newOnly || undefined,
      ownership: isAdmin && ownership !== 'all' ? ownership : undefined,
      sort,
      page,
      page_size: 36,
    }, signal),
    enabled: active,
    placeholderData: previous => previous,
  })

  const offers = data?.offers || []
  const pages = Math.max(1, Math.ceil((data?.total || 0) / 36))
  const handleAddToCart = cart
    ? offer => cart.openEditor({ card: offer.card, initialVariant: offer.variant_key, initialQuantity: 1 })
    : null

  const clear = () => {
    setQuery('')
    setNewOnly(false)
    setOwnership('all')
    setPage(1)
  }

  return (
    <section aria-label="Search across all shops" className="space-y-3 rounded-2xl border border-border bg-bg-card p-3 sm:p-4">
      <div className="flex flex-wrap items-center gap-2.5">
        <div className="relative min-w-[14rem] flex-1">
          <Search size={14} aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-text-muted" />
          <input
            type="search"
            className="input w-full pl-9 text-xs"
            placeholder="Compare cards across all active shops..."
            aria-label="Search across all active shops"
            value={query}
            onChange={event => { setQuery(event.target.value); setPage(1) }}
          />
        </div>

        <button
          type="button"
          aria-pressed={newOnly}
          onClick={() => { setNewOnly(prev => !prev); setPage(1) }}
          className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition-colors ${
            newOnly
              ? 'border-yellow bg-yellow/20 text-yellow'
              : 'border-border bg-bg-elevated text-text-secondary hover:text-text-primary'
          }`}
        >
          <Sparkles size={12} aria-hidden="true" /> New only
        </button>

        {isAdmin && (
          <select
            aria-label="Filter cross-shop results by ownership"
            className="select py-1.5 text-xs"
            value={ownership}
            onChange={event => { setOwnership(event.target.value); setPage(1) }}
          >
            {OWNERSHIP_OPTIONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        )}

        {active && (
          <>
            <select
              aria-label="Sort cross-shop results"
              className="select py-1.5 text-xs"
              value={sort}
              onChange={event => { setSort(event.target.value); setPage(1) }}
            >
              {CROSS_SHOP_SORT_OPTIONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
            <button type="button" className="btn-ghost px-2.5 py-1.5 text-xs" onClick={clear}>
              <X size={13} aria-hidden="true" /> Clear
            </button>
          </>
        )}
      </div>

      {active && (
        <div className="space-y-3 border-t border-border pt-3">
          {isPending ? (
            <LoadingIndicator compact label="Searching active shops" />
          ) : isError ? (
            <p role="alert" className="text-xs text-brand-red">{getApiErrorMessage(error)}</p>
          ) : offers.length === 0 ? (
            <p className="py-3 text-center text-xs text-text-muted">No matching offers across active shops.</p>
          ) : (
            <>
              <div className="flex items-center justify-between gap-2 text-xs text-text-muted">
                <span>
                  <strong className="text-text-primary">{data.total.toLocaleString('en')}</strong> matching offer{data.total === 1 ? '' : 's'} across active shops
                </span>
                {isFetching && <LoadingIndicator compact label="Updating results" />}
              </div>
              <div className={`grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 ${isFetching ? 'opacity-70' : ''}`}>
                {offers.map(offer => (
                  <ShopOfferCard
                    key={`${offer.shop_id}-${offer.id}`}
                    offer={offer}
                    isAdmin={isAdmin}
                    showShop
                    onInspectCard={setInspectOffer}
                    onAddToCart={handleAddToCart}
                  />
                ))}
              </div>
              <Pagination label="Cross-shop offers" position="bottom" page={page} pages={pages} onChange={setPage} disabled={isFetching} />
            </>
          )}
        </div>
      )}

      {inspectOffer?.card && (
        <PublicCardDetails
          privateAccess={isAdmin}
          card={inspectOffer.card}
          initialVariantKey={inspectOffer.variant_key}
          onClose={() => setInspectOffer(null)}
        />
      )}
    </section>
  )
}

export default function Shops() {
  const { user } = useAuth()
  const { settings } = useSettings()
  if (!user && settings.public_shops_enabled === 'false') {
    return <PublicToolDisabledNotice title="External Shops" />
  }
  return <ShopsInner />
}

function ShopsInner() {
  const { shopId } = useParams()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { user } = useAuth()
  const isAdmin = user?.role === 'admin'
  const [modalShop, setModalShop] = useState(null)

  const { data, isPending, isError, error, refetch } = useQuery({
    queryKey: ['shops', isAdmin],
    queryFn: () => getShops(),
    enabled: !shopId,
  })

  const refreshAllMutation = useMutation({
    mutationFn: () => refreshAllShops(),
    onSuccess: () => {
      toast.success('Refresh queued for all active shops')
      queryClient.invalidateQueries({ queryKey: ['sync-status'] })
      queryClient.invalidateQueries({ queryKey: ['shops'] })
    },
    onError: err => toast.error(getApiErrorMessage(err)),
  })

  const toggleFavoriteMutation = useMutation({
    mutationFn: ({ id, nextFavorite }) => updateShop(id, { is_favorite: nextFavorite }),
    onSuccess: updated => {
      toast.success(updated.is_favorite ? `${updated.name} pinned to favourites` : `${updated.name} removed from favourites`)
      queryClient.invalidateQueries({ queryKey: ['shops'] })
      queryClient.invalidateQueries({ queryKey: ['shop-offers', String(updated.id)] })
    },
    onError: err => toast.error(getApiErrorMessage(err)),
  })

  if (shopId) {
    return <ShopDetailView shopId={shopId} isAdmin={isAdmin} />
  }

  const shops = data?.shops || []
  const schedule = data?.schedule

  return (
    <div className="mx-auto max-w-6xl space-y-6 py-4">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-black tracking-tight text-text-primary">Shops</h1>
          <p className="mt-1 text-xs text-text-secondary">
            Track Cardmarket seller offers, browse all listed items, and highlight available singles across your collections and Saved Views.
          </p>
        </div>
        {isAdmin && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className="btn-ghost text-xs"
              disabled={refreshAllMutation.isPending}
              onClick={() => refreshAllMutation.mutate()}
            >
              <RefreshCw size={14} className={refreshAllMutation.isPending ? 'animate-spin' : ''} aria-hidden="true" />
              Refresh active shops
            </button>
            <button type="button" className="btn-primary text-xs" onClick={() => setModalShop({})}>
              <Plus size={15} aria-hidden="true" /> Add shop
            </button>
          </div>
        )}
      </header>

      {isAdmin && schedule && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-bg-card px-4 py-2.5 text-xs text-text-secondary">
          <span className="inline-flex items-center gap-2">
            <Clock size={14} className="text-green" aria-hidden="true" />
            Scheduled refresh: <strong className="text-text-primary">{schedule.enabled ? `Every ${schedule.amount} ${schedule.unit}` : 'Paused'}</strong>
            <span className="text-text-muted">(hidden shops are skipped automatically)</span>
          </span>
          <Link to="/settings" className="font-semibold text-blue hover:underline">
            Configure schedule
          </Link>
        </div>
      )}

      <ShopSyncProgress isAdmin={isAdmin} />

      {shops.length > 0 && <CrossShopSearch isAdmin={isAdmin} />}

      {isPending ? (
        <LoadingIndicator label="Loading shops" />
      ) : isError ? (
        <div className="space-y-2 rounded-2xl border border-border bg-bg-card p-6">
          <p role="alert" className="text-sm text-brand-red">{getApiErrorMessage(error)}</p>
          <button type="button" className="btn-ghost text-xs" onClick={() => refetch()}>Try again</button>
        </div>
      ) : shops.length === 0 ? (
        <div className="rounded-2xl border border-border bg-bg-card p-8 text-center space-y-3">
          <p className="text-sm text-text-secondary">No shops available yet.</p>
          {isAdmin && (
            <button type="button" className="btn-primary text-xs" onClick={() => setModalShop({})}>
              <Plus size={15} aria-hidden="true" /> Add your first shop
            </button>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {shops.map(shop => (
            <article key={shop.id} className={`flex flex-col justify-between gap-4 rounded-2xl border bg-bg-card p-4 transition-colors hover:border-text-muted/40 ${shop.is_favorite ? 'border-yellow/45' : 'border-border'} ${shop.is_hidden ? 'opacity-75' : ''}`}>
              <div className="space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <button
                    type="button"
                    className="flex min-w-0 flex-1 items-start gap-3 text-left"
                    onClick={() => navigate(`/shops/${shop.id}`)}
                  >
                    <span className="grid size-11 shrink-0 place-items-center rounded-xl border border-border bg-bg-elevated text-green">
                      <ShopIcon icon={shop.icon} size={22} />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5">
                        <span className="truncate text-base font-bold text-text-primary">{shop.name}</span>
                        {!isAdmin && shop.is_favorite && (
                          <Star size={13} className="shrink-0 fill-current text-yellow" aria-label="Favourite shop" />
                        )}
                      </span>
                      <span className="block truncate text-[11px] text-text-muted">{shop.seller_username}</span>
                    </span>
                  </button>
                  {isAdmin && (
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        aria-pressed={Boolean(shop.is_favorite)}
                        aria-label={shop.is_favorite ? `Remove ${shop.name} from favourites` : `Add ${shop.name} to favourites`}
                        title={shop.is_favorite ? 'Remove from favourites' : 'Pin as favourite'}
                        disabled={toggleFavoriteMutation.isPending}
                        onClick={() => toggleFavoriteMutation.mutate({ id: shop.id, nextFavorite: !shop.is_favorite })}
                        className={`btn-ghost p-2 ${shop.is_favorite ? 'text-yellow' : 'text-text-muted hover:text-yellow'}`}
                      >
                        <Star size={15} className={shop.is_favorite ? 'fill-current' : ''} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="btn-ghost p-2"
                        aria-label={`Manage ${shop.name}`}
                        title="Manage shop"
                        onClick={() => setModalShop(shop)}
                      >
                        <Settings2 size={15} aria-hidden="true" />
                      </button>
                    </div>
                  )}
                </div>

                {shop.description && (
                  <p className="line-clamp-2 text-xs leading-relaxed text-text-secondary">{shop.description}</p>
                )}

                {isAdmin && shop.last_sync_status === 'error' && shop.last_sync_error && (
                  <p role="alert" className="rounded-lg border border-brand-red/40 bg-brand-red/10 px-2.5 py-1.5 text-[11px] text-brand-red-light">
                    Last refresh failed: {shop.last_sync_error}
                  </p>
                )}

                <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                  {shop.is_hidden && <span className="badge-yellow"><EyeOff size={10} aria-hidden="true" /> Hidden</span>}
                  {shop.is_public && <span className="badge-blue"><Eye size={10} aria-hidden="true" /> Public</span>}
                  {shop.offer_counts.new > 0 && (
                    <Link
                      to={`/shops/${shop.id}?new_only=1&sort=newest`}
                      title="View newly added offers"
                      className="inline-flex items-center gap-1 rounded-md border border-yellow/50 bg-yellow/15 px-2 py-0.5 font-bold text-yellow transition-colors hover:bg-yellow/25 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-yellow"
                    >
                      <Sparkles size={10} aria-hidden="true" /> {shop.offer_counts.new} new
                    </Link>
                  )}
                  <span className="rounded-md border border-border bg-bg-elevated px-2 py-0.5 font-semibold text-green">
                    {shop.offer_counts.singles} singles
                  </span>
                  <span className="rounded-md border border-border bg-bg-elevated px-2 py-0.5 font-semibold text-text-secondary">
                    {shop.offer_counts.total} total
                  </span>
                  <span className="rounded-md border border-border bg-bg-elevated px-2 py-0.5 font-semibold text-blue">
                    {shop.offer_counts.matched} matched
                  </span>
                </div>
              </div>

              <div className="flex items-center justify-between gap-2 border-t border-border pt-3 text-[11px]">
                <span className="truncate text-text-muted">{formatTimestamp(shop.last_synced_at)}</span>
                <div className="flex shrink-0 items-center gap-2">
                  <a
                    href={shop.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="btn-ghost px-2 py-1 text-[11px]"
                    title="Open on Cardmarket"
                    aria-label={`Open ${shop.name} on Cardmarket`}
                  >
                    <ExternalLink size={12} aria-hidden="true" />
                  </a>
                  <button
                    type="button"
                    className="btn-primary px-3 py-1 text-xs"
                    onClick={() => navigate(`/shops/${shop.id}`)}
                  >
                    Open
                  </button>
                </div>
              </div>
            </article>
          ))}
        </div>
      )}

      {modalShop !== null && (
        <ShopFormModal
          shop={modalShop.id ? modalShop : null}
          onClose={() => setModalShop(null)}
          onSaved={() => {
            setModalShop(null)
            queryClient.invalidateQueries({ queryKey: ['shops'] })
          }}
        />
      )}
    </div>
  )
}
