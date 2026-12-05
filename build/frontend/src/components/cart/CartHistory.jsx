import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { readCartHistory, subscribeCartHistory } from '../../utils/cartHistory'
import { useShoppingCart } from '../../contexts/ShoppingCartContext'
import SharedCartHistory from './SharedCartHistory'
import Modal from '../ui/Modal'

export default function CartHistory({ onClose }) {
  const { admin } = useShoppingCart()
  const navigate = useNavigate()
  const [records, setRecords] = useState(() => readCartHistory())
  useEffect(() => subscribeCartHistory(() => setRecords(readCartHistory())), [])
  return <Modal isOpen title="Cart history" onClose={onClose} size="xl"><div className="space-y-4 p-4 sm:p-5">
    {admin ? <SharedCartHistory allowDelete={false} /> : <>
      <p className="text-xs text-text-secondary">Carts created or opened on this device. Guest carts expire 7 days after creation. Shared links keep working when their contents are cleared.</p>
      {!records.length && <p className="py-8 text-center text-text-muted">No cart links saved on this device yet.</p>}
      {records.map(record => <button type="button" key={record.token} className="flex min-h-16 w-full flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-bg-card p-3 text-left" onClick={() => { onClose(); navigate(`/cart/share/${record.token}`) }}>
        <span><span className="block text-sm font-bold">{record.editable ? 'Editable shared cart' : 'Cart snapshot'}</span><span className="mt-1 block text-xs text-text-muted">{new Date(record.created_at).toLocaleString('en-GB')} · {record.creator_type === 'admin' ? 'Admin' : 'Guest'}</span></span>
        <span className="text-xs text-text-secondary">{record.quantity} cards · {record.entry_count} entries<span className="mt-1 block text-text-muted">{record.expires_at ? `Expires ${new Date(record.expires_at).toLocaleDateString('en-GB')}` : 'Permanent'}</span></span>
      </button>)}
    </>}
  </div></Modal>
}
