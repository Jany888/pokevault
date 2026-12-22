import LoadingIndicator from '../components/ui/LoadingIndicator'
import { createContext, lazy, Suspense, useContext, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { getAdminShoppingCart, getApiErrorMessage, resolveCartSelection, saveAdminShoppingCart } from '../api/client'
import { useAuth } from './AuthContext'
import { addCartItem, mergeCartItems, cartBuyPercent, cartItemKey, cartItems, guestCartScope, GUEST_CART_SCOPE_KEY, readGuestBuyPercent, readGuestCart, withoutCartAvailability, writeGuestCart } from '../utils/shoppingCart'

const ShoppingCartContext = createContext(null)
const CartItemEditor = lazy(() => import('../components/cart/CartItemEditor'))

export function ShoppingCartProvider({ children }) {
  const { user } = useAuth()
  const admin = user?.role === 'admin'
  const [guestItems, setGuestItems] = useState(() => readGuestCart(window.sessionStorage))
  const [guestBuyPercent, setGuestBuyPercent] = useState(() => readGuestBuyPercent(window.sessionStorage))
  const guestBuyPercentRef = useRef(guestBuyPercent)
  const [guestScope, setGuestScope] = useState(() => guestCartScope(window.sessionStorage))
  const guestItemsRef = useRef(guestItems)
  const [editor, setEditor] = useState(null)
  const [pending, setPending] = useState(0)
  const queue = useRef(Promise.resolve())
  const changeError = useRef(null)
  const queryClient = useQueryClient()
  const queryKey = ['shopping-cart', user?.id || 'guest']
  const { data, isPending, isError, refetch } = useQuery({ queryKey, queryFn: getAdminShoppingCart, enabled: admin, refetchOnWindowFocus: true })
  const items = admin ? cartItems(data?.items) : guestItems
  const replaceGuest = (next, sharedToken, buyPercent = guestBuyPercentRef.current) => {
    const normalized = withoutCartAvailability(next)
    const cleanPercent = cartBuyPercent(buyPercent)
    let persisted = true
    try {
      writeGuestCart(window.sessionStorage, normalized, cleanPercent)
      if (sharedToken) {
        const scope = `shared:${sharedToken}`
        window.sessionStorage.setItem(GUEST_CART_SCOPE_KEY, scope)
        setGuestScope(scope)
      }
    } catch {
      persisted = false
      if (sharedToken) setGuestScope(`shared:${sharedToken}`)
    }
    guestItemsRef.current = normalized
    guestBuyPercentRef.current = cleanPercent
    setGuestBuyPercent(cleanPercent)
    setGuestItems(normalized)
    return { persisted }
  }
  const change = (operation, options = {}) => {
    setPending(value => value + 1)
    const run = async () => {
      if (!admin) {
        const current = guestItemsRef.current
        const nextPercent = options.buyPercent ?? (options.buyPercentWhenEmpty != null && current.length === 0 ? options.buyPercentWhenEmpty : guestBuyPercentRef.current)
        replaceGuest(operation(current), undefined, nextPercent)
        return
      }
      // Apply the user's operation to the latest saved cart, not a stale tab.
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const current = await getAdminShoppingCart()
        const currentItems = cartItems(current.items)
        const nextPercent = options.buyPercent ?? (options.buyPercentWhenEmpty != null && currentItems.length === 0 ? options.buyPercentWhenEmpty : current.buy_percent)
        try {
          const result = await saveAdminShoppingCart({ items: withoutCartAvailability(operation(currentItems)), revision: current.revision || 0, buy_percent: cartBuyPercent(nextPercent) })
          queryClient.setQueryData(queryKey, result)
          return
        } catch (error) {
          if (error.response?.status !== 409 || attempt === 2) throw error
        }
      }
    }
    const result = queue.current.then(run)
    queue.current = result.then(() => { changeError.current = null }, error => { changeError.current = error })
    return result.catch(error => { toast.error(error.response ? getApiErrorMessage(error) : error.message || 'Cart could not be saved'); throw error }).finally(() => setPending(value => value - 1))
  }
  const value = {
    items: withoutCartAvailability(items), availabilityScope: admin ? `admin:${user.id}` : guestScope, admin, busy: pending > 0, loading: admin && isPending, error: admin && isError, retry: refetch,
    buyPercent: admin ? cartBuyPercent(data?.buy_percent) : guestBuyPercent,
    setBuyPercent: percent => change(previous => previous, { buyPercent: cartBuyPercent(percent) }),
    snapshot: async () => {
      await queue.current
      if (changeError.current) throw changeError.current
      return admin ? getAdminShoppingCart() : { items: guestItemsRef.current, buy_percent: guestBuyPercentRef.current }
    },
    change, replaceGuest, openEditor: setEditor, editorOpen: Boolean(editor),
    add: async item => { await change(previous => addCartItem(previous, item)); toast.success('Added to cart') },
    mergeItems: async (incoming, options = {}) => {
      setPending(value => value + 1)
      let saving = false
      try {
        const additions = mergeCartItems([], incoming)
        // Validate every exact official printing/finish/grade before any save,
        // including in guest sessions and when a shared card was removed later.
        const resolved = await resolveCartSelection(additions.map(({ card_id, variant_key, kind, company, grade, special }) => ({ card_id, variant_key, kind, company, grade, special })))
        const expected = new Set(additions.map(cartItemKey))
        if (!Array.isArray(resolved) || new Set(resolved.map(cartItemKey)).size !== expected.size || resolved.some(item => !expected.has(cartItemKey(item)))) throw new Error('Some cards could not be validated. Your cart was not changed.')
        saving = true
        await change(
          previous => mergeCartItems(previous, additions),
          options.buyPercentWhenEmpty != null ? { buyPercentWhenEmpty: cartBuyPercent(options.buyPercentWhenEmpty) } : {},
        )
        const totalQty = additions.reduce((sum, item) => sum + item.quantity, 0)
        if (!options.silent) {
          toast.success(options.toastMessage || `${totalQty} cards added to your cart`)
        }
      } catch (error) {
        if (!saving && !options.silent) toast.error(error.response ? getApiErrorMessage(error) : error.message)
        throw error
      } finally { setPending(value => value - 1) }
    },
    addSelection: async selected => {
      setPending(value => value + 1)
      try {
        const resolved = await resolveCartSelection(selected)
        await change(previous => resolved.reduce((items, item) => addCartItem(items, item), previous))
        toast.success(`${resolved.length} selected cards added to cart`)
      } finally { setPending(value => value - 1) }
    },
    edit: async (item, existingKey) => { await change(previous => addCartItem(previous.filter(row => cartItemKey(row) !== existingKey), item)); toast.success('Cart updated') },
  }
  return <ShoppingCartContext.Provider value={value}>
    {children}
    {editor && <Suspense fallback={<LoadingIndicator label="Loading cart editor" />}><CartItemEditor {...editor} onClose={() => setEditor(null)} /></Suspense>}
  </ShoppingCartContext.Provider>
}

export const useShoppingCart = () => useContext(ShoppingCartContext)
export const ShoppingCartScope = ShoppingCartContext.Provider
