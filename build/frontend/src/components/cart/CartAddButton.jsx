import { ShoppingCart } from 'lucide-react'
import { useState } from 'react'
import { useShoppingCart } from '../../contexts/ShoppingCartContext'
import { cartItemKey, normalizeCartItem } from '../../utils/shoppingCart'
import QuantityInput from '../ui/QuantityInput'

export default function CartAddButton({ card, variantKey, condition, compact = false, className = '' }) {
  const cart = useShoppingCart()
  const [quantity, setQuantity] = useState(1)
  if (!cart || !card?.id || card.is_custom) return null
  const target = normalizeCartItem({ card_id: card.id, variant_key: variantKey || '', ...condition })
  const key = cartItemKey(target)
  const existing = variantKey ? cart.items.find(item => cartItemKey(item) === key) : null
  const total = cart.items.filter(item => item.card_id === card.id).reduce((sum, item) => sum + item.quantity, 0)
  return <div className={`cart-quantity-action min-w-0 ${className}`} onClick={event => event.stopPropagation()}>
    <QuantityInput size="sm" label={`${card.name} ${variantKey || 'selected variant'} cart copies`} value={existing ? existing.quantity : quantity} min={existing ? 0 : 1} max={99} disabled={cart.busy || cart.loading} onChange={value => {
      if (!existing) { setQuantity(value); return }
      const delta = value - existing.quantity
      cart.change(items => items.flatMap(item => {
        if (cartItemKey(item) !== key) return [item]
        const next = Math.max(0, Math.min(99, item.quantity + delta))
        return next ? [{ ...item, quantity: next, available_quantity: Math.min(item.available_quantity || 0, next) }] : []
      })).catch(() => undefined)
    }} />
    <button type="button" className={`btn-ghost cart-add-button min-w-0 ${compact ? 'card-icon-button' : 'flex-1 px-1.5 py-2 text-xs'}`} aria-label={`Add ${card.name} to cart`} title={existing ? `${existing.quantity} in cart · edit card or use the counter to change copies` : 'Add to shopping cart'}
      onClick={() => cart.openEditor({ card, initialVariant: variantKey, initialCondition: condition, initialQuantity: existing?.quantity || quantity, existingKey: existing ? key : undefined })}><ShoppingCart size={14} className="shrink-0" />{!compact && <span>{existing ? `${existing.quantity} in cart` : 'Add to cart'}</span>}</button>
    {!variantKey && total > 0 && <span className="col-span-2 text-[10px] text-green">{total} in cart · choose variant to edit</span>}
  </div>
}
