import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Bookmark } from 'lucide-react'
import toast from 'react-hot-toast'
import { useSavedViews } from '../../hooks/useSavedViews'
import { getApiErrorMessage } from '../../api/client'
import Modal from '../ui/Modal'
import LoadingIndicator from '../ui/LoadingIndicator'

export default function SaveViewButton({ definition, name = '', disabled = false, onOpenChange }) {
  const store = useSavedViews()
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
  const [title, setTitle] = useState(name)
  const [busy, setBusy] = useState(false)
  const changeOpen = value => { setOpen(value); onOpenChange?.(value) }
  return <>
    <button type="button" className="btn-ghost min-h-11" disabled={disabled} title="Save these filters and sorting as a live view" onClick={() => { setTitle(name); changeOpen(true) }}><Bookmark size={16} aria-hidden="true" /> Save view</button>
    {open && <Modal isOpen title="Save live view" onClose={busy ? undefined : () => changeOpen(false)} size="sm"><form className="space-y-4 p-4 sm:p-5" onSubmit={async event => {
      event.preventDefault(); if (!title.trim()) return
      setBusy(true)
      try { const view = await store.save({ name: title.trim(), definition }); changeOpen(false); navigate(`/views/${view.id}`) }
      catch (error) { toast.error(error.response ? getApiErrorMessage(error) : error.message) }
      finally { setBusy(false) }
    }}>
      <label className="block text-xs text-text-secondary">View name<input autoFocus className="input mt-1 w-full" value={title} maxLength={80} required onChange={event => setTitle(event.target.value)} /></label>
      <p className="text-xs text-text-muted">{store.admin ? 'Saved to your account across devices and restarts.' : 'Kept for this browser session, like your cart.'} Matching cards update as your data changes. Saving does not change ownership.</p>
      <button type="submit" className="btn-primary w-full" disabled={!title.trim() || busy}>{busy ? <LoadingIndicator compact label="Saving view" /> : 'Save live view'}</button>
    </form></Modal>}
  </>
}
