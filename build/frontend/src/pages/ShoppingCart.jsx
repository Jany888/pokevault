import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { useMutation, useQuery } from '@tanstack/react-query'
import { Camera, Check, History, Plus, QrCode, Search, ShoppingBag, ShoppingCart, Trash2, ZoomIn } from 'lucide-react'
import toast from 'react-hot-toast'
import { getApiErrorMessage, getSharedShoppingCart, quoteShoppingCart } from '../api/client'
import { ShoppingCartScope, useShoppingCart } from '../contexts/ShoppingCartContext'
import { useEditableCart } from '../hooks/useEditableCart'
import { rememberCart } from '../utils/cartHistory'
import { useConfirmDialog } from '../contexts/ConfirmDialogContext'
import { useSettings } from '../contexts/SettingsContext'
import { CART_BUY_PERCENTAGES, cartBuyPercent, cartItemKey, cartItems, cartAvailableQuantity } from '../utils/shoppingCart'
import { resolveChecklistImageUrl } from '../utils/imageUrl'
import { useDetailSequence } from '../hooks/useDetailSequence'
import PublicCardDetails from '../components/checklists/PublicCardDetails'
import { useCartAvailability } from '../hooks/useCartAvailability'
import ChecklistNav from '../components/checklists/ChecklistNav'
import CataloguePicker from '../components/checklists/CataloguePicker'
import CartShareModal from '../components/cart/CartShareModal'
import CardSummary from '../components/card-system/CardSummary'
import QuantityInput from '../components/ui/QuantityInput'
import Modal from '../components/ui/Modal'
import PriceValue from '../components/PriceValue'
import ImageZoomOverlay from '../components/ImageZoomOverlay'
import InlineBuyPrice from '../components/cart/InlineBuyPrice'
import { useCardSelection } from '../hooks/useCardSelection'
import SelectionToolbar from '../components/card-system/SelectionToolbar'
import SelectionButton from '../components/ui/SelectionButton'
import LoadingImage from '../components/ui/LoadingImage'
import LoadingIndicator from '../components/ui/LoadingIndicator'
import PageContainer from '../components/ui/PageContainer'
import PageHeader from '../components/ui/PageHeader'
const CartPurchaseModal = lazy(() => import('../components/cart/CartPurchaseModal'))
const CartPurchaseHistory = lazy(() => import('../components/cart/CartPurchaseHistory'))
const CartHistory = lazy(() => import('../components/cart/CartHistory'))
const CartItemEditor = lazy(() => import('../components/cart/CartItemEditor'))
const UnifiedCardScanner = lazy(() => import('../components/UnifiedCardScanner'))

function CartContents({ items: savedItems, change, buyPercent = 100, onBuyPercent, availabilityScope, busy = false, readOnly = false }) {
  const cart = useShoppingCart()
  const selection = useCardSelection(`cart:${availabilityScope}`)
  const confirm = useConfirmDialog()
  const removeSelected = async () => {
    if (!await confirm({ title: 'Remove selected cart cards?', message: `Remove ${selection.count} entries from this cart?`, confirmLabel: 'Remove', destructive: true })) return
    const selected = new Set(selection.items.map(cartItemKey))
    try { await change(previous => previous.filter(item => !selected.has(cartItemKey(item)))); selection.clear() }
    catch (error) { toast.error(getApiErrorMessage(error)) }
  }
  const localAvailability = useCartAvailability(availabilityScope, savedItems, { prune: !cart.sharedAvailability })
  const items = cart.sharedAvailability ? savedItems : localAvailability.items
  const setSharedCount = (key, value) => change(previous => previous.map(item => cartItemKey(item) === key ? { ...item, available_quantity: Math.max(0, Math.min(item.quantity, value(item))), available: value(item) > 0 } : item)).catch(() => undefined)
  const setAvailableQuantity = cart.sharedAvailability ? (key, count) => {
    const delta = count - (items.find(item => cartItemKey(item) === key)?.available_quantity || 0)
    return setSharedCount(key, item => (item.available_quantity || 0) + delta)
  } : localAvailability.setQuantity
  const toggle = cart.sharedAvailability ? key => setSharedCount(key, item => item.available_quantity > 0 ? 0 : 1) : localAvailability.toggle
  const markMany = cart.sharedAvailability ? (keys, available) => change(previous => previous.map(item => keys.includes(cartItemKey(item)) ? { ...item, available: available, available_quantity: available ? item.quantity : 0 } : item)).catch(() => undefined) : localAvailability.markMany
  const { currency, settings } = useSettings()
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState('all')
  const [sharing, setSharing] = useState(false)
  const [history, setHistory] = useState(false)
  const [purchase, setPurchase] = useState(null)
  const [preparingPurchase, setPreparingPurchase] = useState(false)
  const contentsRef = useRef(null)
  const { data, isPending, isError } = useQuery({
    queryKey: ['shopping-cart-quote', items, buyPercent, currency, settings.fx_rate_type, settings.cross_language_price_fallback],
    queryFn: () => quoteShoppingCart(items, buyPercent), refetchInterval: 60000, placeholderData: previous => previous,
  })
  const quoted = new Map((Array.isArray(data?.items) ? data.items : []).map(row => [row.key, row]))
  const rows = items.map(item => ({ ...quoted.get(cartItemKey(item)), ...item }))
  const filtered = rows.filter(row => (filter === 'all' || (filter === 'available' ? row.available_quantity > 0 : row.available_quantity < row.quantity)) &&
    `${row.card?.name || row.card_id} ${row.card?.set_ref?.name || ''} ${row.card?.number || ''} ${row.variant || ''} ${row.card?.lang || ''} ${row.kind === 'raw' ? 'raw ungraded' : `${row.company} ${row.grade} ${row.special}`}`.toLowerCase().includes(search.trim().toLowerCase()))
  const previewSequence = useDetailSequence(filtered.filter(row => row.card), cartItemKey, availabilityScope)
  const preview = previewSequence.selected
  const detailSequence = useDetailSequence(filtered.filter(row => row.card), cartItemKey, availabilityScope)
  const detail = detailSequence.selected
  const update = (key, patch) => {
    const delta = patch.quantity == null ? null : patch.quantity - (items.find(item => cartItemKey(item) === key)?.quantity || 1)
    return change(previous => previous.map(item => {
      if (cartItemKey(item) !== key) return item
      const quantity = cart.shared && delta != null ? Math.max(1, Math.min(99, item.quantity + delta)) : patch.quantity ?? item.quantity
      return { ...item, ...patch, quantity, available_quantity: Math.min(quantity, item.available_quantity || 0) }
    }))
  }
  const openPurchase = async () => {
    const invalidPrice = contentsRef.current?.querySelector('input[aria-invalid="true"]')
    if (invalidPrice) { invalidPrice.focus(); toast.error('Correct the buy price before confirming a purchase'); return }
    setPreparingPurchase(true)
    try {
      const snapshot = await cart.snapshot()
      const available = new Map(items.map(item => [cartItemKey(item), item.available_quantity]))
      setPurchase({ items: cartItems(snapshot.items).map(item => {
        const count = Math.min(item.quantity, available.get(cartItemKey(item)) || 0)
        return { ...item, available: count > 0, available_quantity: count }
      }), buyPercent: cartBuyPercent(snapshot.buy_percent) })
    } catch (error) { toast.error(getApiErrorMessage(error)) }
    finally { setPreparingPurchase(false) }
  }
  return <div ref={contentsRef} className="space-y-4">
    <div className="grid min-w-0 gap-3 sm:grid-cols-2" aria-label="Cart price totals">
      <div className="min-w-0 space-y-3 rounded-xl border border-border bg-bg-card p-4" aria-label="Cart market totals"><div><p className="mb-2 text-xs text-text-muted">Market estimate · {items.reduce((sum, item) => sum + item.quantity, 0)} cards</p><PriceValue className="card-price-highlight" quote={data?.total_quote} /></div>
        <div className="border-t border-border pt-2"><p className="mb-1 text-xs text-text-muted">Available here · {items.reduce((sum, item) => sum + cartAvailableQuantity(item), 0)} cards</p><PriceValue quote={data?.available_quote} className="text-sm font-bold text-green" /></div></div>
      <div className="min-w-0 space-y-3 rounded-xl border border-yellow/30 bg-bg-card p-4" aria-label="Cart buy totals"><div className="flex min-w-0 flex-wrap items-end justify-between gap-3"><div className="min-w-0"><p className="mb-2 text-xs text-text-muted">Your buy total</p><PriceValue className="text-lg font-bold text-yellow" quote={data?.purchase_total_quote} showEuro={Boolean(data?.purchase_total_quote)} unpriced="Not set" /></div>
        {readOnly ? <span className="text-xs text-text-muted">{buyPercent}% default</span> : <label className="w-24 text-xs text-text-muted">Buy at percentage<select className="select mt-1 min-h-11 w-full" value={buyPercent} disabled={busy} onChange={event => onBuyPercent?.(Number(event.target.value)).catch(() => undefined)}>{CART_BUY_PERCENTAGES.map(percent => <option key={percent} value={percent}>{percent}%</option>)}</select></label>}</div>
        <div className="border-t border-border pt-2"><p className="mb-1 text-xs text-text-muted">Buy total · available here</p><PriceValue quote={data?.available_purchase_quote} className="text-sm font-bold text-yellow" showEuro={Boolean(data?.available_purchase_quote)} unpriced="Not set" /></div><p className="text-xs text-text-muted">Blank card prices use {buyPercent}% of the combined market value. Entered prices override that estimate.</p></div>
    </div>
    {data?.purchase_unpriced_quantity > 0 && <p className="text-xs text-yellow">Enter buy prices for {data.purchase_unpriced_quantity} copies without a usable estimate.</p>}
    {data?.buy_unconverted_quantity > 0 && <p className="text-xs text-yellow">{data.buy_unconverted_quantity} copies have buy prices that could not be converted and are excluded from this currency's buy total.</p>}
    {data?.unpriced_quantity > 0 && <p className="text-xs text-yellow">{data.unpriced_quantity} copies have no estimate and are excluded from the total.</p>}
    <div className="flex flex-wrap gap-2"><label className="relative min-w-0 flex-1"><Search size={15} className="absolute left-3 top-3 text-text-muted" /><input className="input w-full pl-9" placeholder="Name, set, number, variant…" aria-label="Search cart" value={search} onChange={event => setSearch(event.target.value)} /></label>
      <select className="select w-full sm:w-48" aria-label="Cart availability" value={filter} onChange={event => setFilter(event.target.value)}><option value="all">All cards</option><option value="available">Available here</option><option value="unavailable">Still needed here</option></select>
      <button type="button" className="btn-ghost" disabled={!items.length || busy || isPending || isError} onClick={() => setSharing('snapshot')}><QrCode size={16} /> Share / download QR</button>
      {!readOnly && <button type="button" className="btn-ghost" disabled={busy} onClick={() => setSharing('editable')}><QrCode size={16} />{cart.shared ? 'Shared link / QR' : 'Share editable cart'}</button>}</div>
    {cart.admin && !readOnly && <div className="flex flex-wrap gap-2"><button type="button" className="btn-secondary min-h-11" onClick={() => setHistory(true)}><History size={16} /> Purchases</button><button type="button" className="btn-primary min-h-11" disabled={!items.length || isPending || isError || preparingPurchase} onClick={openPurchase}><ShoppingBag size={16} />{preparingPurchase ? 'Preparing…' : 'Buy'}</button></div>}
    <p className="text-xs text-text-muted">{cart.sharedAvailability ? 'Available-copy counts are shared with everyone viewing this cart. They do not change collection ownership.' : 'Mark cards you found at this shop, then filter to Available here. These marks are saved only in this browser for this cart; they are not shared, synced, or counted as owned.'}</p>
    {isError && <p role="alert" className="text-sm text-brand-red">Price estimates could not be loaded. Your cart is still saved.</p>}
    {isPending && <LoadingIndicator compact label="Loading card details and estimates" />}
    <SelectionToolbar selection={selection} visible={filtered.map(item => [cartItemKey(item), item])} busy={busy}>
      <button type="button" className="btn-ghost text-green" disabled={!selection.count} onClick={() => { markMany(selection.items.map(cartItemKey), true); selection.clear() }}>Mark available here</button>
      <button type="button" className="btn-ghost" disabled={!selection.count} onClick={() => { markMany(selection.items.map(cartItemKey), false); selection.clear() }}>Clear availability marks</button>
      {!readOnly && <button type="button" className="btn-ghost text-brand-red" disabled={!selection.count || busy} onClick={removeSelected}>Remove selected</button>}
    </SelectionToolbar>
    <div className="shopping-cart-grid grid auto-rows-fr items-stretch gap-3">{filtered.map(row => {
      const key = cartItemKey(row)
      const label = row.kind === 'raw' ? 'RAW (ungraded)' : `${row.company} ${Number(row.grade)}${row.special !== 'standard' ? ` ${row.special}` : ''}`
      return <article key={key} {...selection.bind(key, row)} style={{ WebkitTouchCallout: 'none' }} data-selected={selection.has(key) ? 'true' : undefined} data-available={row.available} className={`card-summary-container relative flex h-full min-w-0 flex-col rounded-xl ${selection.has(key) ? 'outline outline-2 outline-brand-red' : ''} border bg-bg-card p-2.5 transition-colors ${row.available ? 'border-green/50' : 'border-border'}`}>
        {selection.active && <div className="absolute left-2 top-2 z-10"><SelectionButton compact label={`Select ${row.card?.name || row.card_id}`} selected={selection.has(key)} onClick={() => selection.toggle(key, row)} /></div>}
        {row.card ? <button type="button" className="relative w-full cursor-zoom-in" aria-label={`Enlarge ${row.card.name} cart image`} onClick={() => previewSequence.open(row)}><LoadingImage className="card-grid-image" src={resolveChecklistImageUrl(row)} alt={row.card.name} loading="lazy" /><ZoomIn size={14} className="absolute bottom-1 right-1 text-text-secondary" /></button> : <div className="card-grid-image flex items-center justify-center text-text-muted"><ShoppingCart size={24} /></div>}
        <CardSummary className="my-3" onNameClick={row.card ? () => detailSequence.open(row) : undefined} card={row.card || { name: isPending ? 'Loading card…' : row.card_id }} variants={[row.variant || row.variant_key]} accessory={<span className="max-w-full truncate text-[10px] font-semibold text-yellow" title={label}>{label}</span>} price={null} />
        <dl className="cart-line-prices mb-3 min-w-0 space-y-2 rounded-lg border border-border bg-bg-elevated/40 p-2.5" aria-label={`${row.card?.name || row.card_id} cart prices`}>
          <div className="min-w-0"><dt className="mb-1 text-[10px] font-semibold text-text-muted">Market / card</dt><dd className="min-w-0"><PriceValue className="card-price-highlight" quote={row.price_quote} /></dd></div>
          <div className="min-w-0 border-t border-border pt-2"><dt className="mb-1 text-[10px] font-semibold text-text-muted">Buy / card</dt><dd className="min-w-0 space-y-1">{!readOnly && <InlineBuyPrice value={row.buy_price} currency={row.buy_currency} label={row.card?.name || row.card_id} placeholder={`${buyPercent}% of market`} disabled={busy} onSave={(price, currency) => update(key, { buy_price: price, buy_currency: currency })} />}<PriceValue className="text-sm font-bold text-yellow" quote={row.purchase_price_quote || row.buy_price_quote} showEuro={Boolean(row.purchase_price_quote || row.buy_price_quote)} unpriced="Unknown" /></dd></div>
        </dl>
        {row.error && <p className="mt-2 text-xs text-brand-red">{row.error}</p>}
        <div className="cart-line-controls mt-auto flex min-w-0 items-center gap-1.5 border-t border-border pt-3">
          {readOnly ? <p className="shrink-0 text-xs text-text-secondary">Qty: {row.quantity}</p> : <QuantityInput size="sm" label={`${row.card?.name || row.card_id} cart quantity`} value={row.quantity} min={1} max={99} disabled={busy} onChange={quantity => update(key, { quantity }).catch(() => undefined)} />}
          <button type="button" aria-pressed={row.available} aria-label={`${row.card?.name || row.card_id} available here`} onClick={() => toggle(key)} className={`cart-availability-button flex min-h-9 min-w-0 flex-1 items-center justify-center gap-1 whitespace-nowrap rounded-lg border px-1.5 py-1 text-[10px] font-bold leading-tight transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-green ${row.available ? 'border-green/50 bg-green/15 text-green' : 'border-border bg-bg-elevated/40 text-text-secondary hover:border-green/50 hover:text-green'}`}>
            <Check size={12} aria-hidden="true" className={`shrink-0 ${row.available ? 'opacity-100' : 'opacity-35'}`} /><span>Available here{row.quantity > 1 ? ` ${row.available_quantity}/${row.quantity}` : ''}</span>
          </button>
        </div>
        {row.quantity > 1 && <div className="mt-2 flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-bg-elevated/30 px-2 py-2" aria-label={`${row.card?.name || row.card_id} available copies`}>
          <span className={`text-[11px] font-semibold ${row.available_quantity > 0 && row.available_quantity < row.quantity ? 'text-yellow' : 'text-text-muted'}`}>Found {row.available_quantity} of {row.quantity}</span>
          <QuantityInput size="sm" label={`${row.card?.name || row.card_id} available quantity`} value={row.available_quantity} min={0} max={row.quantity} onChange={count => setAvailableQuantity(key, count)} />
        </div>}
        {!readOnly && <div className="card-utility-actions mt-2">
          {row.card && <button type="button" className="btn-ghost min-h-11 min-w-0 flex-1 px-2 py-2 text-xs" aria-label={`Edit ${row.card.name} cart card`} disabled={busy} onClick={() => cart.openEditor({ card: row.card, initialVariant: row.variant_key, initialCondition: { kind: row.kind, company: row.company, grade: row.grade, special: row.special }, initialQuantity: row.quantity, existingKey: key })}>Edit card</button>}
          <button type="button" className="btn-ghost card-icon-button text-red-500" title="Remove from cart" aria-label={`Remove ${row.card?.name || row.card_id} from cart`} disabled={busy} onClick={async () => {
            if (await confirm({ title: 'Remove cart card?', message: `Remove ${row.card?.name || row.card_id} · ${row.variant || row.variant_key} (${row.quantity} copies) from this cart?`, confirmLabel: 'Remove', destructive: true })) change(previous => previous.filter(item => cartItemKey(item) !== key)).catch(() => undefined)
          }}><Trash2 size={16} /></button>
        </div>}
      </article>
    })}</div>
    {!filtered.length && <p className="py-8 text-center text-sm text-text-muted">{items.length ? 'No cart cards match these filters.' : 'Your cart is empty. Add cards from a collection, binder, graded collection, or card search.'}</p>}
    {detail && <PublicCardDetails card={detail.card} cartEntry={detail} initialVariantKey={detail.variant_key} navigation={detailSequence.navigation} onClose={detailSequence.close} />}
    {preview && <ImageZoomOverlay src={resolveChecklistImageUrl(preview, 'large')} alt={preview.card.name} navigation={previewSequence.navigation} onClose={previewSequence.close} caption={<PriceValue quote={preview.price_quote} />} />}
    {sharing && <CartShareModal items={items} buyPercent={buyPercent} editable={sharing === 'editable'} token={sharing === 'editable' && cart.shared ? cart.token : undefined} onClose={() => setSharing(false)} />}
    {purchase && <Suspense fallback={<LoadingIndicator label="Loading window" />}><CartPurchaseModal {...purchase} onClose={() => setPurchase(null)} /></Suspense>}
    {history && <Suspense fallback={<LoadingIndicator label="Loading window" />}><CartPurchaseHistory onClose={() => setHistory(false)} /></Suspense>}
  </div>
}

function cartLinkTitle(error) {
  return error?.response?.status === 404 ? "Cart doesn't exist" : 'Could not open cart'
}

function CartLinkError({ error, retry }) {
  return <div className="space-y-4">
    <p role="alert" className="text-sm text-text-secondary">{error?.response?.status === 404 ? 'This shared cart was deleted, has expired, or the link is incorrect.' : 'The shared cart could not be loaded. Please try again.'} Your existing cart was not replaced.</p>
    {error?.response?.status !== 404 && <button type="button" className="btn-secondary" onClick={retry}>Try again</button>}
  </div>
}

function EditableCartContents({ token, data }) {
  const live = useEditableCart(token, data)
  const confirm = useConfirmDialog()
  const [picker, setPicker] = useState(false)
  return <ShoppingCartScope value={live}><div className="space-y-4">
    <p className="text-sm text-text-secondary">Everyone with this link can edit this cart. Your personal cart is separate. {data.expires_at ? `Expires ${new Date(data.expires_at).toLocaleDateString('en-GB')}.` : 'Saved until deleted in Settings → Cart history.'}</p>
    <div className="flex flex-wrap gap-2"><button type="button" className="btn-primary" disabled={live.busy} onClick={() => setPicker(true)}><Plus size={16} />Add cards to shared cart</button>
      <button type="button" className="btn-ghost text-brand-red" disabled={live.busy || !live.items.length} onClick={async () => {
        if (await confirm({ title: 'Clear shared cart?', message: 'Remove all cards from this shared cart for everyone? Its link, QR code and history entry will keep working.', confirmLabel: 'Clear shared cart', destructive: true })) live.change(() => [], { buyPercent: 100 }).catch(() => undefined)
      }}><Trash2 size={16} />Clear shared cart</button></div>
    <CartContents items={live.items} change={live.change} buyPercent={live.buyPercent} onBuyPercent={live.setBuyPercent} availabilityScope={live.availabilityScope} busy={live.busy} />
    {picker && <CataloguePicker selectionOnly publicCatalogue onClose={() => setPicker(false)} onSelect={card => { setPicker(false); live.openEditor({ card }) }} />}
    {live.editor && <Suspense fallback={<LoadingIndicator label="Loading cart editor" />}><CartItemEditor {...live.editor} onClose={live.closeEditor} /></Suspense>}
  </div></ShoppingCartScope>
}

function SharedCartWindow({ token, data, isPending, isFetching, isError, error, refetch, autoImportError, onClose }) {
  const cart = useShoppingCart()
  const confirm = useConfirmDialog()
  const closingConfirmRef = useRef(false)
  useEffect(() => { if (data) rememberCart(token, data) }, [token, data])
  const items = cartItems(data?.items)
  const addAll = useMutation({
    mutationFn: () => cart.mergeItems(items),
    onSuccess: () => onClose?.({ imported: true }),
  })

  const handleBackdropClose = async () => {
    if (addAll.isPending || closingConfirmRef.current) return
    if (isPending || isError) {
      onClose?.({ imported: false, data: null })
      return
    }
    closingConfirmRef.current = true
    try {
      const confirmed = await confirm({
        title: 'Close shared cart?',
        message: data?.editable
          ? 'Are you sure you want to close this shared cart? You can reopen it anytime from Cart history or the shared link.'
          : 'Are you sure you want to close this shared cart without adding its cards to your cart?',
        confirmLabel: 'Close cart',
        cancelLabel: 'Keep open',
        destructive: false,
      })
      if (confirmed) onClose?.({ imported: false, data })
    } finally {
      closingConfirmRef.current = false
    }
  }

  return <Modal
    isOpen
    title={isError ? cartLinkTitle(error) : 'Shared cart'}
    onClose={addAll.isPending ? undefined : () => onClose?.({ imported: false, data: isError ? null : data })}
    onBackdropClose={addAll.isPending ? undefined : handleBackdropClose}
    size="xl"
  >
    <div className="space-y-4 p-4 sm:p-5">{!data?.editable && !isPending && !isError && <p className="text-sm text-text-secondary">Your permanent admin cart is unchanged.</p>}
      {!data?.editable && !isPending && !isError && !isFetching && items.length > 0 && <button type="button" className="btn-ghost min-h-11 w-full sm:w-auto cart-add-button" disabled={addAll.isPending || cart.busy || cart.loading || cart.error} onClick={() => addAll.mutate()} title="Combine matching quantities and keep existing buy prices and your cart percentage."><ShoppingCart size={16} />{addAll.isPending ? 'Adding cards...' : 'Add all to my cart'}</button>}
      {(addAll.isError || autoImportError) && <p role="alert" className="text-sm text-brand-red">{addAll.isError ? (addAll.error.response ? getApiErrorMessage(addAll.error) : addAll.error.message) : autoImportError}</p>}
      {isPending ? <LoadingIndicator label="Loading shared cart" /> : isError ? <CartLinkError error={error} retry={refetch} /> : data?.editable ? <EditableCartContents token={token} data={data} /> : <CartContents items={items} buyPercent={cartBuyPercent(data?.buy_percent)} availabilityScope={`shared:${token}`} readOnly />}
    </div>
  </Modal>
}

export default function ShoppingCartPage() {
  const cart = useShoppingCart()
  const { settings } = useSettings()
  const scannerEnabled = settings.scanner_enabled === 'true'
  const { token: rawToken } = useParams()
  const token = rawToken?.trim() || ''
  const navigate = useNavigate()
  const confirm = useConfirmDialog()
  const imported = useRef(null)
  const activeTokenRef = useRef(token)
  activeTokenRef.current = token
  const [picker, setPicker] = useState(false)
  const [scannerOpen, setScannerOpen] = useState(false)
  const [cartHistory, setCartHistory] = useState(false)
  const [autoImporting, setAutoImporting] = useState(false)
  const [autoImportFailed, setAutoImportFailed] = useState({ token: null, message: '' })
  const [lastClosedShare, setLastClosedShare] = useState(null)

  const {
    data: shared,
    isPending: sharedPending,
    isError: sharedError,
    isFetching: sharedFetching,
    error: shareError,
    refetch: retryShare,
  } = useQuery({
    queryKey: ['shopping-cart-share', token],
    queryFn: () => getSharedShoppingCart(token),
    enabled: Boolean(token),
    retry: false,
    gcTime: 0,
    refetchOnMount: 'always',
    refetchOnWindowFocus: false,
    refetchInterval: query => query.state.data?.editable ? 5000 : false,
  })

  useEffect(() => {
    if (!token) {
      imported.current = null
      setAutoImporting(false)
      setAutoImportFailed({ token: null, message: '' })
      return
    }
    setLastClosedShare(null)
    if (!shared || sharedFetching || sharedError || imported.current === token || shared.editable) return

    const incomingItems = cartItems(shared.items)

    // Guest opening a read-only snapshot -> auto-import directly into session cart
    // (and still display in memory even if browser sessionStorage is blocked on mobile).
    if (!cart.admin) {
      imported.current = token
      rememberCart(token, shared)
      const { persisted } = cart.replaceGuest(shared.items, token, cartBuyPercent(shared.buy_percent))
      if (!persisted) {
        toast('Shared cart loaded for this view (browser session storage is restricted).', { icon: '⚠️' })
      }
      navigate('/cart', { replace: true })
      return
    }

    // Admin opening a read-only snapshot while their cart is EMPTY -> auto-import it directly.
    if (cart.loading || cart.error || cart.items.length > 0 || incomingItems.length === 0) return
    imported.current = token
    rememberCart(token, shared)
    setAutoImporting(true)
    const totalCopies = incomingItems.reduce((sum, item) => sum + item.quantity, 0)
    cart.mergeItems(incomingItems, {
      buyPercentWhenEmpty: cartBuyPercent(shared.buy_percent),
      toastMessage: `Imported ${totalCopies} card${totalCopies === 1 ? '' : 's'} from shared cart`,
      silent: false,
    }).then(() => {
      if (activeTokenRef.current === token) {
        setAutoImporting(false)
        navigate('/cart', { replace: true })
      }
    }).catch(error => {
      if (activeTokenRef.current === token) {
        setAutoImporting(false)
        setAutoImportFailed({
          token,
          message: error?.response ? getApiErrorMessage(error) : (error?.message || 'Could not auto-import shared cart.'),
        })
      }
    })
  }, [token, cart.admin, cart.loading, cart.error, cart.items.length, shared, sharedFetching, sharedError])

  const shouldAutoImportAdminSnapshot = Boolean(
    token
    && cart.admin
    && !sharedError
    && shared
    && !shared.editable
    && !cart.loading
    && !cart.error
    && cart.items.length === 0
    && cartItems(shared.items).length > 0
    && autoImportFailed.token !== token,
  )

  const waitingForShareDecision = Boolean(
    token
    && !sharedError
    && (
      sharedPending
      || sharedFetching && !shared
      || (!cart.admin && !shared?.editable)
      || (cart.admin && cart.loading)
      || autoImporting
      || shouldAutoImportAdminSnapshot
    ),
  )

  const showSharedWindow = Boolean(
    token
    && !waitingForShareDecision
    && (sharedError || shared?.editable || cart.admin),
  )

  const handleCloseSharedWindow = ({ imported: didImport = false, data: closedData = null } = {}) => {
    if (!didImport && closedData && token) {
      const closedItems = cartItems(closedData.items)
      setLastClosedShare({
        token,
        editable: Boolean(closedData.editable),
        count: closedItems.reduce((sum, item) => sum + item.quantity, 0),
      })
    } else {
      setLastClosedShare(null)
    }
    navigate('/cart', { replace: true })
  }

  return <PageContainer size="wide" className="pb-16">
    <ChecklistNav />
    <PageHeader
      divider
      title="Shopping cart"
      subtitle={cart.admin ? 'Your admin cart is saved permanently, including across devices and restarts.' : 'One cart for this browser session. Opening another cart link replaces it.'}
      actions={(
        <>
          <button type="button" className="btn-primary" onClick={() => setPicker(true)} disabled={cart.loading || cart.busy}><Plus size={16} /> Add cards</button>
          <button type="button" className="btn-secondary" onClick={() => setCartHistory(true)}><History size={16} />Cart history</button>
          {cart.admin && scannerEnabled && <button type="button" className="btn-secondary" onClick={() => setScannerOpen(true)}><Camera size={16} /> Scan cards</button>}
          <button type="button" className="btn-ghost text-brand-red" disabled={!cart.items.length || cart.busy} onClick={async () => { if (await confirm({ title: 'Empty shopping cart', message: 'Remove every card from this cart?', confirmLabel: 'Empty cart', destructive: true })) cart.change(() => [], { buyPercent: 100 }).catch(() => undefined) }}><Trash2 size={16} /> Empty cart</button>
        </>
      )}
    />
    {!token && lastClosedShare && (
      <div role="status" className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-bg-card px-4 py-3 text-xs text-text-secondary">
        <span>
          Closed {lastClosedShare.editable ? 'editable shared cart' : 'shared cart'}
          {lastClosedShare.count > 0 ? ` (${lastClosedShare.count} card${lastClosedShare.count === 1 ? '' : 's'})` : ''}.
        </span>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className="btn-secondary-sm text-xs"
            onClick={() => navigate(`/cart/share/${encodeURIComponent(lastClosedShare.token)}`)}
          >
            Reopen shared cart
          </button>
          <button
            type="button"
            className="btn-ghost-sm text-xs"
            onClick={() => setLastClosedShare(null)}
          >
            Dismiss
          </button>
        </div>
      </div>
    )}
    {waitingForShareDecision ? <LoadingIndicator label={autoImporting ? 'Importing shared cart' : 'Opening shared cart'} />
      : cart.loading ? <p role="status">Loading saved cart…</p> : cart.error ? <div><p role="alert" className="text-brand-red">Your saved cart could not be loaded.</p><button className="btn-ghost" onClick={() => cart.retry()}>Try again</button></div> : <CartContents items={cart.items} buyPercent={cart.buyPercent} onBuyPercent={cart.setBuyPercent} availabilityScope={cart.availabilityScope} change={cart.change} busy={cart.busy} />}
    {picker && <CataloguePicker selectionOnly publicCatalogue onClose={() => setPicker(false)} onSelect={card => { setPicker(false); cart.openEditor({ card }) }} />}
    {scannerOpen && cart.admin && scannerEnabled && <Suspense fallback={<LoadingIndicator label="Loading window" />}><UnifiedCardScanner isOpen onClose={() => setScannerOpen(false)} /></Suspense>}
    {cartHistory && <Suspense fallback={<LoadingIndicator label="Loading cart history" />}><CartHistory onClose={() => setCartHistory(false)} /></Suspense>}
    {showSharedWindow && (
      <SharedCartWindow
        key={token}
        token={token}
        data={shared}
        isPending={sharedPending}
        isFetching={sharedFetching}
        isError={sharedError}
        error={shareError}
        refetch={retryShare}
        autoImportError={autoImportFailed.token === token ? autoImportFailed.message : ''}
        onClose={handleCloseSharedWindow}
      />
    )}
  </PageContainer>
}
