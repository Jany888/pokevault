import { useQuery } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Copy, RefreshCw } from 'lucide-react'
import { getApiErrorMessage, getSharedShoppingCart, shareShoppingCart } from '../../api/client'
import { rememberCart } from '../../utils/cartHistory'
import ChecklistQrCode from '../checklists/ChecklistQrCode'
import Modal from '../ui/Modal'
import { withoutCartAvailability } from '../../utils/shoppingCart'

export default function CartShareModal({ items, buyPercent = 100, editable = false, token, onClose }) {
  const navigate = useNavigate()
  const [requestKey] = useState(() => `${Date.now()}-${Math.random()}`)
  const [copied, setCopied] = useState(false)
  const [created, setCreated] = useState(!editable || Boolean(token))
  const [availabilityMode, setAvailabilityMode] = useState('shared')
  // Deduplicate the snapshot request when React remounts effects in development.
  const share = useQuery({ queryKey: ['cart-share-create', requestKey], queryFn: () => token ? getSharedShoppingCart(token).then(data => ({ ...data, token })) : shareShoppingCart(editable && availabilityMode === 'shared' ? items : withoutCartAvailability(items), buyPercent, editable ? { editable: true, availability_mode: availabilityMode } : {}),
    enabled: created, retry: false, staleTime: Infinity, refetchOnWindowFocus: false, refetchOnReconnect: false })
  const url = share.data?.token ? new URL(`/cart/share/${share.data.token}`, window.location.origin).toString() : null
  useEffect(() => { if (share.data?.token) rememberCart(share.data.token, { ...share.data, items: share.data.items || items }) }, [share.data])
  return <Modal isOpen title={editable ? 'Editable cart link & QR code' : 'Cart link & QR code'} onClose={onClose} size="md">
    <div className="space-y-4 p-4 sm:p-5">
      {!created ? <><p className="text-sm text-text-secondary">Anyone with this link can add or remove cards, edit quantities and buy prices, and clear the shared contents. Your personal cart stays separate.</p>
        <label className="block text-xs text-text-secondary">Available-copy counter<select className="select mt-1 min-h-11 w-full" aria-label="Shared cart availability mode" value={availabilityMode} onChange={event => setAvailabilityMode(event.target.value)}><option value="shared">Shared with everyone</option><option value="device">Separate for each device</option></select></label>
        <button type="button" className="btn-primary min-h-11 w-full" onClick={() => setCreated(true)}>Create editable cart</button></> : share.isPending ? <p role="status" className="py-8 text-center text-text-muted">Creating cart link…</p> : share.isError ? <><p role="alert" className="text-sm text-brand-red">{getApiErrorMessage(share.error)}</p><button type="button" className="btn-primary" onClick={() => share.refetch()}><RefreshCw size={15} /> Try again</button></> : url && <>
        <p className="text-xs text-text-secondary">{editable ? `Everyone with the link edits the same cart. Available-copy counts are ${share.data.availability_mode === 'shared' ? 'shared with everyone' : 'separate for each device'}. Clearing it keeps its link and history entry.` : `This QR code shares cards, quantities, conditions, buy prices and the ${buyPercent}% target. Create a new code after changing them. Available here marks stay on each device and are not shared.`}</p>
        <label className="block text-xs text-text-secondary">Cart link<input className="input mt-1 w-full text-xs" aria-label="Cart link" value={url} readOnly onFocus={event => event.target.select()} /></label>
        <button type="button" className="btn-primary w-full" onClick={async () => { try { await navigator.clipboard.writeText(url); setCopied(true) } catch { setCopied(false) } }}><Copy size={15} /> {copied ? 'Link copied' : 'Copy link'}</button>
        <p className="text-xs text-text-muted">{share.data.expires_at ? `Guest link expires ${new Date(share.data.expires_at).toLocaleDateString()}.` : 'This link has no automatic expiry.'} {editable ? 'Admin-created carts can be deleted in Settings → Cart history.' : 'Guests and empty admin carts import it automatically. Logged-in administrators with existing cards see a separate window so their saved cart stays unchanged.'}</p>
        {editable && <button type="button" className="btn-secondary min-h-11 w-full" onClick={() => { onClose(); navigate(`/cart/share/${share.data.token}`) }}>Open editable cart</button>}
        <ChecklistQrCode url={url} name="Shopping cart" description="Scan to open this shopping cart." filename="shopping-cart-qr.png" />
      </>}
    </div>
  </Modal>
}
