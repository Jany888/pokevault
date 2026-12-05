import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { createCartPurchase, getApiErrorMessage, quoteShoppingCart } from '../../api/client'
import Modal from '../ui/Modal'
import PriceValue from '../PriceValue'
import { availableCartItems } from '../../utils/shoppingCart'

export default function CartPurchaseModal({ items, buyPercent, onClose }) {
  const [availableOnly, setAvailableOnly] = useState(items.some(item => item.available))
  const [requestId] = useState(() => Array.from(crypto.getRandomValues(new Uint8Array(16)), value => value.toString(16).padStart(2, '0')).join(''))
  const queryClient = useQueryClient()
  const selected = availableOnly ? availableCartItems(items) : items
  const { data, isPending, isError, isFetching } = useQuery({ queryKey: ['purchase-preview', selected, buyPercent], queryFn: () => quoteShoppingCart(selected, buyPercent) })
  const save = useMutation({ mutationFn: () => createCartPurchase({ request_id: requestId, items, buy_percent: buyPercent, available_only: availableOnly, expected_total: String(data.purchase_total_quote.amount), expected_currency: data.purchase_total_quote.currency }),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['cart-purchases'] }); toast.success('Purchase saved to history'); onClose() },
    onError: error => { toast.error(getApiErrorMessage(error)); queryClient.invalidateQueries({ queryKey: ['purchase-preview'] }) } })
  return <Modal isOpen title="Confirm purchase" onClose={save.isPending ? undefined : onClose} size="md">
    <div className="space-y-4 p-4 sm:p-5">
      <p className="text-sm text-text-secondary">Save these cards and their buy prices to your private purchase history. Your cart and owned cards stay as they are.</p>
      <label className="block text-xs text-text-muted">Cards to record<select className="select mt-1 min-h-11 w-full" value={availableOnly ? 'available' : 'all'} disabled={save.isPending} onChange={event => setAvailableOnly(event.target.value === 'available')}><option value="all">All cards</option><option value="available">Available here only</option></select></label>
      <div className="rounded-xl border border-border bg-bg-card p-4"><p className="mb-2 text-xs text-text-muted">{selected.reduce((sum, item) => sum + item.quantity, 0)} cards · Buy total</p><PriceValue quote={data?.purchase_total_quote} className="text-xl font-bold text-yellow" /></div>
      {data?.purchase_unpriced_quantity > 0 && <p role="alert" className="text-xs text-yellow">Enter buy prices for {data.purchase_unpriced_quantity} copies without an estimate before saving.</p>}
      {isError && <p role="alert" className="text-xs text-brand-red">The purchase total could not be loaded. Please try again.</p>}
      <p className="text-xs text-text-muted">Prices use your entered amounts; blank prices use {buyPercent}% of market. You can edit every buy price later in History.</p>
      <div className="flex flex-wrap gap-2"><button type="button" className="btn-secondary min-h-11 flex-1" disabled={save.isPending} onClick={onClose}>Cancel</button><button type="button" className="btn-primary min-h-11 flex-1" disabled={save.isPending || isPending || isFetching || isError || !selected.length || data?.purchase_unpriced_quantity > 0 || data?.purchase_total_quote?.amount == null} onClick={() => save.mutate()}>{save.isPending ? 'Saving…' : 'Confirm purchase'}</button></div>
    </div>
  </Modal>
}
