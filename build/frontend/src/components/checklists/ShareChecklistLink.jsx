import { useEffect, useRef, useState } from 'react'
import { Check, Copy } from 'lucide-react'
import Modal from '../ui/Modal'
import ChecklistQrCode from './ChecklistQrCode'

export default function ShareChecklistLink({ url, status, name, hidden, onClose, kind = 'binder' }) {
  const input = useRef(null)
  const [copied, setCopied] = useState(false)
  const [copyFailed, setCopyFailed] = useState(false)
  useEffect(() => { setCopied(false); setCopyFailed(false) }, [url])
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url)
      setCopied(true)
      setCopyFailed(false)
    } catch {
      input.current?.focus()
      input.current?.select()
      setCopyFailed(true)
    }
  }
  return <Modal isOpen title="Share checklist" onClose={onClose} size="md">
    <div className="space-y-4 p-4 sm:p-5">
      <div>
        <p className="break-words text-base font-bold text-text-primary">{name}</p>
        <p className="mt-1 text-sm text-text-secondary">{kind === 'graded' ? 'Owned graded cards, with the current search and sorting' : status === 'collection' ? 'Collection cards and variants, excluding hidden cards' : status === 'hidden' ? 'Hidden cards, excluded from collection completion' : status === 'for_trade' ? 'For Trade cards, with more than one owned copy of each variant' : status === 'owned' ? 'Owned cards, including partially owned cards' : status === 'missing' ? 'Missing cards, including partially owned cards' : kind === 'collection' ? 'All card variants, including hidden cards' : 'All card variants'}</p>
      </div>
      <label className="block text-xs font-semibold text-text-secondary">Share link
        <input ref={input} aria-label="Share link" type="text" readOnly value={url}
          onFocus={event => event.target.select()} className="input mt-2 w-full font-mono text-xs" />
      </label>
      <button type="button" className="btn-primary w-full" onClick={copy}>
        {copied ? <Check size={16} /> : <Copy size={16} />} {copied ? 'Link copied' : 'Copy link'}
      </button>
      <p role="status" className="text-xs text-text-secondary">{copyFailed ? 'Copy the selected link using your browser’s copy command.' : kind === 'graded' ? 'The link includes the current card search and sorting.' : copied ? 'The link includes the selected ownership filter and card search.' : 'Opening this link shows the same ownership filter and card search.'}</p>
      <p className={`rounded-lg border p-3 text-xs ${hidden ? 'border-yellow/40 text-yellow' : 'border-border text-text-secondary'}`}>
        {hidden ? kind === 'graded' ? 'This graded collection is private. Use its eye toggle to publish it for guests.' : 'This binder is hidden from guests. Use its eye toggle in Binders to allow guests to open the link.' : 'Guests can view this checklist. Editing requires administrator login.'}
      </p>
      <ChecklistQrCode url={url} name={name} />
    </div>
  </Modal>
}
