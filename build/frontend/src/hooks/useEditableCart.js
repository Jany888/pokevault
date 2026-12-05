import { useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { getApiErrorMessage, getSharedShoppingCart, saveSharedShoppingCart } from '../api/client'
import { addCartItem, cartBuyPercent, cartItemKey, cartItems } from '../utils/shoppingCart'
import { rememberCart } from '../utils/cartHistory'

/** Replay operations against the latest revision, preserving other visitors' edits. */
export function useEditableCart(token, data) {
  const client = useQueryClient()
  const queue = useRef(Promise.resolve())
  const [pending, setPending] = useState(0)
  const [editor, setEditor] = useState(null)
  const change = (operation, options = {}) => {
    setPending(count => count + 1)
    const run = async () => {
      for (let attempt = 0; attempt < 4; attempt += 1) {
        const latest = await getSharedShoppingCart(token)
        try {
          const result = await saveSharedShoppingCart(token, { items: operation(cartItems(latest.items)), revision: latest.revision, buy_percent: options.buyPercent ?? latest.buy_percent })
          client.setQueryData(['shopping-cart-share', token], result)
          client.invalidateQueries({ queryKey: ['shared-cart-history'] })
          rememberCart(token, result)
          return result
        } catch (error) { if (error.response?.status !== 409 || attempt === 3) throw error }
      }
    }
    const result = queue.current.then(run)
    queue.current = result.catch(() => undefined)
    return result.catch(error => { toast.error(getApiErrorMessage(error)); throw error }).finally(() => setPending(count => count - 1))
  }
  return {
    token, admin: false, shared: true, sharedAvailability: data?.availability_mode === 'shared', busy: pending > 0, loading: !data,
    items: cartItems(data?.items), buyPercent: cartBuyPercent(data?.buy_percent), availabilityScope: `shared:${token}`,
    change, setBuyPercent: percent => change(items => items, { buyPercent: cartBuyPercent(percent) }),
    snapshot: async () => { await queue.current; return getSharedShoppingCart(token) },
    editor, openEditor: setEditor, closeEditor: () => setEditor(null),
    add: item => change(items => addCartItem(items, item)),
    edit: (item, existingKey) => change(items => addCartItem(items.filter(row => cartItemKey(row) !== existingKey), item)),
  }
}
