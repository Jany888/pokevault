import { useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Trash2 } from 'lucide-react'
import toast from 'react-hot-toast'
import { deleteCartPurchase, deleteCartPurchaseCard, editCartPurchasePrice, editCartPurchaseQuantity, getApiErrorMessage, getCartPurchase, getCartPurchases } from '../../api/client'
import { useConfirmDialog } from '../../contexts/ConfirmDialogContext'
import Modal from '../ui/Modal'
import QuantityInput from '../ui/QuantityInput'
import LoadingIndicator from '../ui/LoadingIndicator'
import PriceValue from '../PriceValue'
import InlineBuyPrice from './InlineBuyPrice'

function PurchaseDetails({ id, edit, removeCard, busy }) {
  const { data, isPending, isError } = useQuery({ queryKey: ['cart-purchase', id], queryFn: () => getCartPurchase(id) })
  const save = (line, price, currency) => {
    return edit(revision => editCartPurchasePrice(id, { revision, line_key: line, buy_price: price, buy_currency: currency }))
  }
  if (isPending) return <LoadingIndicator compact label="Loading purchase" />
  if (isError) return <p role="alert" className="text-xs text-brand-red">Could not load this purchase.</p>
  return <div className="space-y-3">
    <div className="flex flex-wrap items-center justify-between gap-2"><span className="text-xs text-text-muted">Buy total</span><PriceValue quote={data.paid_quote} className="font-bold text-yellow" /></div>
    <p className="text-xs text-text-muted">Market prices were saved at purchase time. Changes here affect this history record only.</p>
    {data.items.map((item, index) => <article key={item.line_key} className="grid min-w-0 gap-3 rounded-xl border border-border bg-bg-elevated/30 p-3 sm:grid-cols-2">
      <div className="min-w-0"><h3 className="text-sm font-bold">{item.card.name}</h3><p className="text-xs text-text-secondary">#{item.card.number} · {item.card.lang?.toUpperCase()} · {item.quantity} copies</p><p className="mt-1 truncate text-xs text-text-muted" title={item.card.set_ref?.name}>{item.card.set_ref?.name} · {item.variant}</p><p className="mt-1 text-[10px] text-text-muted">{item.kind === 'raw' ? 'RAW' : `${item.company} ${item.grade}`} · Market / card</p><PriceValue quote={item.price_quote} className="text-xs text-green" /></div>
      <div className="min-w-0"><p className="mb-1 text-xs text-text-secondary">Buy / card{item.estimated ? ` · ${data.buy_percent}% estimate` : ''}</p><InlineBuyPrice value={item.buy_price} currency={item.buy_currency} label={`Purchase ${index + 1} ${item.card.name}`} allowEmpty={false} disabled={busy} onSave={(price, currency) => save(item.line_key, price, currency)} /><PriceValue quote={item.buy_price_quote} className="text-xs font-semibold text-yellow" /></div>
      <div className="flex min-w-0 flex-wrap items-end justify-between gap-3 sm:col-span-2"><div><p className="mb-1 text-xs text-text-muted">Quantity</p><QuantityInput label={`Purchase ${index + 1} ${item.card.name} quantity`} value={item.quantity} min={1} max={99} disabled={busy} onChange={quantity => edit(revision => editCartPurchaseQuantity(id, { revision, line_key: item.line_key, quantity })).catch(error => toast.error(getApiErrorMessage(error)))} /></div><button type="button" className="btn-ghost min-h-11 text-brand-red" aria-label={`Delete ${item.card.name} from purchase`} disabled={busy} onClick={() => removeCard(item.line_key)}><Trash2 size={15} /> Delete card</button></div>
    </article>)}
  </div>
}

export default function CartPurchaseHistory({ onClose }) {
  const client = useQueryClient()
  const confirm = useConfirmDialog()
  const queues = useRef(new Map())
  const [pending, setPending] = useState({})
  const [confirming, setConfirming] = useState(false)
  const [page, setPage] = useState(1)
  const [expanded, setExpanded] = useState(null)
  const { data, isPending, isError } = useQuery({ queryKey: ['cart-purchases', page], queryFn: () => getCartPurchases(page) })
  const pages = Math.max(1, Math.ceil((data?.total || 0) / (data?.page_size || 20)))
  useEffect(() => { if (data && !isPending && page > pages) setPage(pages) }, [data, isPending, page, pages])
  const serialize = (id, operation) => {
    setPending(previous => ({ ...previous, [id]: (previous[id] || 0) + 1 }))
    const result = (queues.current.get(id) || Promise.resolve()).then(operation)
    queues.current.set(id, result.catch(() => undefined))
    return result.finally(() => setPending(previous => ({ ...previous, [id]: Math.max(0, (previous[id] || 1) - 1) })))
  }
  const apply = (id, result) => {
    if (result.deleted) setExpanded(previous => previous === id ? null : previous)
    else client.setQueryData(['cart-purchase', id], result.purchase || result)
    client.invalidateQueries({ queryKey: ['cart-purchases'] })
  }
  const edit = (id, operation) => serialize(id, async () => {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const latest = await getCartPurchase(id)
      try { const result = await operation(latest.revision); apply(id, result); return }
      catch (error) { if (error.response?.status !== 409 || attempt === 2) throw error }
    }
  })
  const remove = (id, lineKey) => serialize(id, async () => {
    const latest = await getCartPurchase(id)
    const card = lineKey ? latest.items.find(item => item.line_key === lineKey) : null
    if (lineKey && !card) throw new Error('This card is no longer in the purchase')
    setConfirming(true)
    let accepted
    try { accepted = await confirm({ title: card ? 'Delete card from purchase?' : 'Delete purchase?',
      message: card ? `Remove ${card.card.name} (${card.quantity} copies) from purchase history?${latest.items.length === 1 ? ' This is the last card, so the purchase entry will also be deleted.' : ''}` : `Delete this purchase and its ${latest.quantity} recorded cards from history?`,
      confirmLabel: card ? 'Delete card' : 'Delete purchase', destructive: true }) }
    finally { setConfirming(false) }
    if (!accepted) return
    const result = card ? await deleteCartPurchaseCard(id, { revision: latest.revision, line_key: lineKey }) : await deleteCartPurchase(id, latest.revision)
    apply(id, result)
    toast.success(card ? 'Card removed from purchase history' : 'Purchase deleted')
  }).catch(error => {
    toast.error(getApiErrorMessage(error))
    client.invalidateQueries({ queryKey: ['cart-purchases'] })
    client.invalidateQueries({ queryKey: ['cart-purchase', id] })
  })
  const pagination = pages > 1 && <div className="flex items-center justify-between gap-2"><button className="btn-secondary min-h-11" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button><span className="text-xs text-text-muted">{page} / {pages}</span><button className="btn-secondary min-h-11" disabled={page >= pages} onClick={() => setPage(page + 1)}>Next</button></div>
  return <Modal isOpen title="Purchase history" onClose={confirming ? undefined : onClose} isObscured={confirming} size="xl"><div className="space-y-4 p-4 sm:p-5">
    <p className="text-xs text-text-secondary">Private to your admin account. Open a purchase to edit prices and quantities or remove cards. You can also delete a whole purchase.</p>
    {pagination}
    {isPending ? <LoadingIndicator label="Loading purchases" /> : isError ? <p role="alert" className="text-brand-red">Could not load purchase history.</p> : !data?.purchases?.length ? <p className="py-8 text-center text-sm text-text-muted">No purchases saved yet.</p> : data.purchases.map(purchase => <section key={purchase.id} data-purchase-id={purchase.id} className="min-w-0 rounded-xl border border-border bg-bg-card p-3">
      <div className="flex min-w-0 items-start gap-2">
      <button type="button" aria-expanded={expanded === purchase.id} className="flex min-h-11 w-full min-w-0 flex-wrap items-center justify-between gap-3 text-left" onClick={() => setExpanded(expanded === purchase.id ? null : purchase.id)}><span className="text-sm font-bold">{new Date(purchase.created_at).toLocaleString('en-GB')}<span className="mt-1 block text-xs font-normal text-text-muted">{purchase.quantity} cards · {purchase.available_only ? 'Available here' : 'Whole cart'}</span></span><span className="font-bold text-yellow"><PriceValue quote={purchase.paid_quote} /> <span aria-hidden="true">{expanded === purchase.id ? '▴' : '▾'}</span></span></button>
      <button type="button" className="btn-ghost min-h-11 min-w-11 shrink-0 px-2 text-brand-red" aria-label="Delete purchase" title="Delete purchase" disabled={Boolean(pending[purchase.id])} onClick={() => remove(purchase.id)}><Trash2 size={16} /></button></div>
      {expanded === purchase.id && <div className="mt-3 border-t border-border pt-3"><PurchaseDetails id={purchase.id} edit={operation => edit(purchase.id, operation)} removeCard={lineKey => remove(purchase.id, lineKey)} busy={Boolean(pending[purchase.id])} /></div>}
    </section>)}
    {pagination}
  </div></Modal>
}
