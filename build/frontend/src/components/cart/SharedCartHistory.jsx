import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ExternalLink, Trash2 } from 'lucide-react'
import toast from 'react-hot-toast'
import { deleteSharedCart, getApiErrorMessage, getSharedCartHistory, getSharedCartHistoryDetail } from '../../api/client'
import { useConfirmDialog } from '../../contexts/ConfirmDialogContext'
import LoadingIndicator from '../ui/LoadingIndicator'
import LoadingImage from '../ui/LoadingImage'
import PriceValue from '../PriceValue'
import { resolveChecklistImageUrl } from '../../utils/imageUrl'

const date = value => value ? new Date(value).toLocaleString('en-GB') : 'Date not recorded'

function CartDetails({ token }) {
  const { data, isPending, isError, refetch } = useQuery({ queryKey: ['shared-cart-history-detail', token], queryFn: () => getSharedCartHistoryDetail(token), retry: false })
  if (isPending) return <LoadingIndicator compact label="Loading cart details" />
  if (isError) return <div><p role="alert" className="text-sm text-brand-red">Could not load cart details.</p><button className="btn-ghost" onClick={() => refetch()}>Try again</button></div>
  return <div className="space-y-3">
    <dl className="flex flex-wrap gap-x-6 gap-y-3 text-xs">
      <div><dt className="text-text-muted">Current market estimate</dt><dd className="mt-1 font-bold text-green"><PriceValue quote={data.total_quote} /></dd></div>
      <div><dt className="text-text-muted">Cart buy estimate · {data.buy_percent}%</dt><dd className="mt-1 font-bold text-yellow"><PriceValue quote={data.purchase_total_quote} /></dd></div>
    </dl>
    {data.unpriced_quantity > 0 && <p className="text-xs text-text-muted">{data.unpriced_quantity} copies have no market estimate.</p>}
    <p className="text-xs text-text-muted">Prices reflect the current catalogue. Opening this link keeps your saved admin cart separate.</p>
    {!data.expired && <a className="btn-ghost inline-flex min-h-11" href={`/cart/share/${encodeURIComponent(token)}`} target="_blank" rel="noreferrer"><ExternalLink size={14} /> Open shared cart</a>}
    <ul className="space-y-2" aria-label="Shared cart cards">
      {data.items.map((row, index) => <li key={index} className="grid min-w-0 grid-cols-[3rem_minmax(0,1fr)] items-start gap-3 rounded-xl border border-border bg-bg-elevated/30 p-3 sm:grid-cols-[3rem_minmax(0,1fr)_auto]">
        {row.card ? <LoadingImage src={resolveChecklistImageUrl(row)} alt={row.card.name} className="h-16 w-12 object-contain" loading="lazy" /> : <div className="h-16 w-12" />}
        <div className="min-w-0 space-y-1"><p className="break-words text-sm font-bold">{row.card?.name || row.card_id}</p><p className="text-xs text-text-secondary">#{row.card?.number || '—'} · {row.card?.lang?.toUpperCase()} · {row.quantity} copies</p><p className="break-words text-xs text-text-muted">{row.card?.set_ref?.name}</p><p className="break-words text-xs text-yellow">{row.variant || row.variant_key} · {row.kind === 'raw' ? 'RAW (ungraded)' : `${row.company} ${Number(row.grade)}${row.special !== 'standard' ? ` ${row.special}` : ''}`}</p>{row.error && <p className="text-xs text-brand-red">{row.error}</p>}</div>
        <dl className="col-start-2 space-y-2 text-xs sm:col-start-3 sm:text-right"><div><dt className="text-text-muted">Market / card</dt><dd className="font-bold text-green"><PriceValue quote={row.price_quote} /></dd></div><div><dt className="text-text-muted">Buy / card</dt><dd className="font-semibold text-yellow"><PriceValue quote={row.purchase_price_quote || row.buy_price_quote} /></dd></div></dl>
      </li>)}
    </ul>
  </div>
}

export default function SharedCartHistory({ allowDelete = true }) {
  const client = useQueryClient()
  const confirm = useConfirmDialog()
  const [sort, setSort] = useState('newest')
  const [creator, setCreator] = useState('all')
  const [page, setPage] = useState(1)
  const [expanded, setExpanded] = useState(null)
  const { data, isPending, isError, refetch } = useQuery({ queryKey: ['shared-cart-history', page, sort, creator], queryFn: () => getSharedCartHistory({ page, sort, creator }) })
  const pages = Math.max(1, Math.ceil((data?.total || 0) / (data?.page_size || 20)))
  useEffect(() => { if (data && page > pages) setPage(pages) }, [data, page, pages])
  const remove = useMutation({ mutationFn: deleteSharedCart, onSuccess: (_, token) => {
    setExpanded(previous => previous === token ? null : previous)
    client.removeQueries({ queryKey: ['shared-cart-history-detail', token], exact: true })
    client.removeQueries({ queryKey: ['shopping-cart-share', token], exact: true })
    client.invalidateQueries({ queryKey: ['shared-cart-history'] })
    toast.success('Shared cart deleted')
  }, onError: error => toast.error(getApiErrorMessage(error)) })
  const pagination = pages > 1 && <div className="flex items-center justify-between gap-2"><button className="btn-secondary min-h-11" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button><span className="text-xs text-text-muted">{page} / {pages}</span><button className="btn-secondary min-h-11" disabled={page >= pages} onClick={() => setPage(page + 1)}>Next</button></div>
  return <section className="space-y-4" aria-label="Shared cart history">
    <div><h2 className="text-lg font-bold">Cart history</h2><p className="mt-1 text-sm text-text-secondary">Shared editable carts and QR snapshots. Guest links expire after 7 days; admin links stay until deleted in Settings → Cart history. Purchase history is available under Purchases in your shopping cart.</p><p className="mt-2 text-xs text-text-muted">Anonymous creators appear as Guest. Older snapshots only identify Admin or Guest. Clearing a cart keeps its link; deleting it in Settings disables the link and QR code.</p></div>
    <div className="flex flex-wrap gap-3">
      <label className="min-w-0 flex-1 text-xs text-text-muted sm:flex-none">Sort carts<select aria-label="Sort shared carts" className="select mt-1 w-full min-w-0 sm:w-48" value={sort} onChange={event => { setSort(event.target.value); setPage(1) }}><option value="newest">Newest first</option><option value="oldest">Oldest first</option><option value="creator_asc">Creator A–Z</option><option value="creator_desc">Creator Z–A</option></select></label>
      <label className="min-w-0 flex-1 text-xs text-text-muted sm:flex-none">Created by<select aria-label="Shared cart creator" className="select mt-1 w-full min-w-0 sm:w-40" value={creator} onChange={event => { setCreator(event.target.value); setPage(1) }}><option value="all">Everyone</option><option value="admin">Admin</option><option value="guest">Guest</option></select></label>
    </div>
    {pagination}
    {isPending ? <LoadingIndicator label="Loading cart history" /> : isError ? <div><p role="alert" className="text-sm text-brand-red">Could not load shared cart history.</p><button className="btn-ghost" onClick={() => refetch()}>Try again</button></div> : <>
      <p className="text-xs text-text-muted">{data?.total || 0} shared carts</p>
      {!data?.carts?.length && <p className="py-8 text-center text-sm text-text-muted">No shared carts found.</p>}
      {data?.carts?.map(cart => <article key={cart.token} data-shared-cart={cart.token} className="min-w-0 rounded-xl border border-border bg-bg-card p-3 sm:p-4">
        <div className="flex min-w-0 items-start gap-2"><button type="button" className="flex min-h-11 min-w-0 flex-1 flex-wrap items-start justify-between gap-3 text-left" aria-label={`Details for ${cart.creator_name} cart`} aria-expanded={expanded === cart.token} onClick={() => setExpanded(expanded === cart.token ? null : cart.token)}>
          <span className="min-w-0"><span className="break-words text-sm font-bold">{cart.creator_name}</span><span className="ml-2 rounded-md border border-border px-1.5 py-0.5 text-[10px] capitalize text-text-secondary">{cart.creator_type}</span><span className="mt-1 block text-xs text-text-muted">Created {date(cart.created_at)}</span><span className="mt-1 block text-xs text-text-secondary">{cart.entry_count} entries · {cart.quantity} cards · {(cart.storage_bytes / 1024).toFixed(1)} KB</span></span>
          <span className={`text-xs ${cart.expired ? 'text-brand-red' : 'text-text-muted'}`}><span className="mb-1 block">{cart.editable ? 'Editable shared cart' : 'Snapshot'}</span>{cart.expired ? 'Expired' : cart.expires_at ? `Expires ${date(cart.expires_at)}` : 'Permanent'}<span className="ml-2" aria-hidden="true">{expanded === cart.token ? '▴' : '▾'}</span></span>
        </button>{allowDelete && <button type="button" className="btn-ghost min-h-11 min-w-11 shrink-0 px-2 text-brand-red" aria-label={`Delete ${cart.creator_name} shared cart`} title="Delete shared cart" disabled={remove.isPending} onClick={async () => {
          if (await confirm({ title: 'Delete shared cart?', message: `Delete this shared cart by ${cart.creator_name} with ${cart.quantity} cards? Its link and QR code will stop working. This cannot be undone.`, confirmLabel: 'Delete cart', destructive: true })) remove.mutate(cart.token)
        }}><Trash2 size={16} /></button>}</div>
        {expanded === cart.token && <div className="mt-4 border-t border-border pt-4"><CartDetails token={cart.token} /></div>}
      </article>)}
    </>}
    {pagination}
  </section>
}
