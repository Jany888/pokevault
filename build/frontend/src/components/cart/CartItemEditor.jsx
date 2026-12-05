import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ShoppingCart } from 'lucide-react'
import { getCartCard, quoteShoppingCart } from '../../api/client'
import { useShoppingCart } from '../../contexts/ShoppingCartContext'
import LoadingIndicator from '../ui/LoadingIndicator'
import { useSettings } from '../../contexts/SettingsContext'
import { useDebouncedValue } from '../../hooks/useDebouncedValue'
import { cartItemKey, normalizeCartItem, parseCartBuyPrice } from '../../utils/shoppingCart'
import { resolveChecklistImageUrl } from '../../utils/imageUrl'
import Modal from '../ui/Modal'
import QuantityInput from '../ui/QuantityInput'
import PriceValue from '../PriceValue'
import CardSummary from '../card-system/CardSummary'

export const CART_COMPANIES = ['PSA', 'CGC', 'ACE', 'BGS', 'SGC', 'TAG']
export const CART_GRADES = Array.from({ length: 19 }, (_, index) => String(1 + index * .5))

export default function CartItemEditor({ card, initialVariant, initialCondition, initialQuantity = 1, existingKey, onClose }) {
  const cart = useShoppingCart()
  const { currency, settings } = useSettings()
  const existing = cart.items.find(item => cartItemKey(item) === existingKey)
  const [buyPrice, setBuyPrice] = useState(existing?.buy_price ?? '')
  const [buyCurrency, setBuyCurrency] = useState(existing?.buy_currency || currency)
  const parsedBuyPrice = parseCartBuyPrice(buyPrice)
  const deferredBuyPrice = useDebouncedValue(parsedBuyPrice, 250)
  const currencies = [...new Set([currency, 'EUR', buyCurrency])]
  const [variant, setVariant] = useState(initialVariant || '')
  const [condition, setCondition] = useState({ kind: 'raw', company: 'PSA', grade: '10', special: 'standard', ...initialCondition })
  const [quantity, setQuantity] = useState(initialQuantity)
  const { data, isPending, isError } = useQuery({ queryKey: ['cart-card', card.id, initialVariant], queryFn: () => getCartCard(card.id, { variant_hint: initialVariant }) })
  const variants = Array.isArray(data?.variants) ? data.variants : []
  const selected = variants.find(item => item.key === variant || item.name === variant) || variants.find(item => item.key === data?.selected_variant_key) || variants[0]
  const item = normalizeCartItem({ card_id: card.id, variant_key: selected?.key || '', quantity, ...condition, buy_price: parsedBuyPrice, buy_currency: buyCurrency })
  const selectedKey = cartItemKey(item)
  const already = cart.items.find(row => cartItemKey(row) === selectedKey)
  const estimatedItem = { ...item, buy_price: deferredBuyPrice ?? null, buy_currency: deferredBuyPrice != null ? buyCurrency : null }
  const { data: estimate } = useQuery({ queryKey: ['cart-estimate', estimatedItem, currency, settings.fx_rate_type, settings.cross_language_price_fallback], queryFn: () => quoteShoppingCart([estimatedItem]), enabled: Boolean(selected) && parsedBuyPrice !== undefined, placeholderData: previous => previous })
  const quoted = estimate?.items?.[0]
  return <Modal isOpen title={existingKey ? 'Edit cart card' : 'Add to shopping cart'} onClose={cart.busy ? undefined : onClose} size="md">
    <div className="space-y-4 p-4 sm:p-5">
      <div className="flex min-w-0 items-start gap-3"><img src={resolveChecklistImageUrl({ card: data || card, ...selected })} alt={card.name} className="h-36 w-24 shrink-0 rounded object-contain" /><div className="card-summary-container min-w-0 flex-1"><CardSummary card={data || card} variants={selected ? [selected] : []} price={null} /></div></div>
      <div className="min-w-0 rounded-xl border border-border bg-bg-elevated/40 p-3"><p className="mb-1 text-xs text-text-muted">Market price per card</p><PriceValue className="card-price-highlight" quote={quoted?.price_quote} /></div>
      {isPending ? <LoadingIndicator compact label="Loading card variants" /> : isError ? <p role="alert" className="text-sm text-brand-red">This card could not be loaded.</p> : !variants.length ? <p role="status" className="text-xs text-text-muted">No confirmed variants are available for this card yet.</p> : <>
        <label className="block text-xs text-text-secondary">Card variant<select className="select mt-1 w-full" value={selected?.key || ''} onChange={event => setVariant(event.target.value)}>{variants.map(value => <option key={value.key} value={value.key}>{value.name}</option>)}</select></label>
        <label className="block text-xs text-text-secondary">Card condition<select className="select mt-1 w-full" value={condition.kind} onChange={event => setCondition({ ...condition, kind: event.target.value })}><option value="raw">RAW (ungraded)</option><option value="graded">Graded</option></select></label>
        {condition.kind === 'graded' && <>
          <div className="grid grid-cols-2 gap-3"><label className="text-xs text-text-secondary">Grading company<select className="select mt-1 w-full" value={condition.company} onChange={event => setCondition({ ...condition, company: event.target.value, special: 'standard' })}>{CART_COMPANIES.map(value => <option key={value}>{value}</option>)}</select></label>
            <label className="text-xs text-text-secondary">Grade<select className="select mt-1 w-full" value={String(condition.grade)} onChange={event => setCondition({ ...condition, grade: event.target.value, special: 'standard' })}>{CART_GRADES.map(value => <option key={value}>{value}</option>)}</select></label></div>
          {Number(condition.grade) === 10 && ['CGC', 'BGS'].includes(condition.company) && <label className="block text-xs text-text-secondary">Grade distinction<select className="select mt-1 w-full" value={condition.special} onChange={event => setCondition({ ...condition, special: event.target.value })}><option value="standard">Standard 10</option>{condition.company === 'CGC' ? <option value="pristine">Pristine 10</option> : <option value="black">Black Label 10</option>}</select></label>}
        </>}
        <div><p className="mb-1 text-xs text-text-secondary">Quantity</p><QuantityInput value={quantity} min={1} max={99} label="Cart quantity" onChange={setQuantity} /></div>
        {!existingKey && already && <div className="space-y-2 rounded-xl border border-green/30 bg-green/5 p-3"><p className="text-xs font-semibold text-green">Already in your cart · {already.quantity} copies of this variant and condition</p><QuantityInput min={0} max={99} label="Existing cart copies" value={already.quantity} disabled={cart.busy} onChange={value => {
          const delta = value - already.quantity
          cart.change(rows => rows.flatMap(row => {
            if (cartItemKey(row) !== selectedKey) return [row]
            const count = Math.max(0, Math.min(99, row.quantity + delta))
            return count ? [{ ...row, quantity: count, available_quantity: Math.min(count, row.available_quantity || 0) }] : []
          })).catch(() => undefined)
        }} /><p className="text-[10px] text-text-muted">This counter changes existing copies immediately. Add to cart adds the quantity selected above.</p></div>}
        <fieldset className="min-w-0 space-y-2 rounded-xl border border-yellow/30 bg-yellow/5 p-3"><legend className="px-1 text-xs font-bold text-yellow">Your buy price · optional</legend>
          <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_6rem] items-end gap-2">
            <label className="min-w-0 text-xs text-text-secondary">Buy price per card<input type="text" inputMode="decimal" maxLength={14} className="input mt-1 min-h-11 w-full" value={buyPrice} placeholder="Not set" aria-invalid={parsedBuyPrice === undefined} aria-describedby="cart-buy-price-help" onChange={event => setBuyPrice(event.target.value)} /></label>
            <label className="min-w-0 text-xs text-text-secondary">Buy currency<select className="select mt-1 min-h-11 w-full" value={buyCurrency} onChange={event => setBuyCurrency(event.target.value)}>{currencies.map(code => <option key={code}>{code}</option>)}</select></label>
          </div>
          <p id="cart-buy-price-help" className="text-[11px] text-text-muted">For each copy on this cart line. Informational only; market prices stay unchanged. Clear the field to remove it.</p>
          {parsedBuyPrice === undefined && <p role="alert" className="text-xs text-brand-red">Enter a non-negative price with up to four decimal places.</p>}
          {parsedBuyPrice != null && parsedBuyPrice !== undefined && <div className="text-xs"><span className="text-text-muted">Buy price: </span>{parsedBuyPrice !== deferredBuyPrice ? <span className="text-text-muted">Updating…</span> : <PriceValue quote={quoted?.buy_price_quote} className="font-bold text-yellow" />}</div>}
        </fieldset>
        <div className="grid min-w-0 gap-3 rounded-xl border border-border p-3 sm:grid-cols-2">
          <div className="min-w-0"><p className="mb-1 text-xs text-text-muted">Market estimate · {quantity} copies</p><PriceValue quote={estimate?.total_quote} /></div>
          <div className="min-w-0"><p className="mb-1 text-xs text-text-muted">Buy total · {quantity} copies</p>{parsedBuyPrice !== deferredBuyPrice ? <span className="text-xs text-text-muted">Updating…</span> : <PriceValue quote={parsedBuyPrice != null ? estimate?.buy_total_quote : null} className="font-bold text-yellow" />}</div>
        </div>
        <p className="text-xs text-text-muted">RAW market estimates follow the preferred available price source; graded estimates use PriceCharting. Unpublished prices stay unknown.</p>
        <button type="button" className="btn-ghost min-h-11 w-full cart-add-button" disabled={cart.busy || cart.loading || !selected || parsedBuyPrice === undefined} onClick={async () => { try { if (existingKey) await cart.edit(item, existingKey); else await cart.add(item); onClose() } catch { /* The cart reports the save error. */ } }}><ShoppingCart size={16} /> {existingKey ? 'Save cart card' : 'Add to cart'}</button>
      </>}
    </div>
  </Modal>
}
