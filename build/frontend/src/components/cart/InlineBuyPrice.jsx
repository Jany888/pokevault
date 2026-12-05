import { useEffect, useId, useRef, useState } from 'react'
import { useSettings } from '../../contexts/SettingsContext'
import { parseCartBuyPrice } from '../../utils/shoppingCart'
import { getApiErrorMessage } from '../../api/client'

const signature = (price, currency) => JSON.stringify([price, price == null ? null : currency])

export default function InlineBuyPrice({ value, currency, label, onSave, disabled = false, allowEmpty = true, placeholder = 'Not set' }) {
  const { currency: displayCurrency } = useSettings()
  const id = useId()
  const initialCurrency = currency || displayCurrency
  const [price, setPrice] = useState(value ?? '')
  const [code, setCode] = useState(initialCurrency)
  const [status, setStatus] = useState('')
  const [pending, setPending] = useState(false)
  const focused = useRef(false)
  const failed = useRef(false)
  const edited = useRef(false)
  const saved = useRef(signature(parseCartBuyPrice(value), value == null ? null : initialCurrency))
  const parsed = parseCartBuyPrice(price)
  const invalid = parsed === undefined || !allowEmpty && parsed === null
  useEffect(() => {
    if (focused.current || pending || failed.current) return
    setPrice(value ?? '')
    setCode(currency || displayCurrency)
    saved.current = signature(parseCartBuyPrice(value), currency || displayCurrency)
    edited.current = false
  }, [value, currency, displayCurrency, pending])
  const save = async () => {
    if (pending || disabled || invalid || signature(parsed, code) === saved.current && !edited.current) return
    setPending(true)
    failed.current = false
    setStatus('Saving…')
    try {
      await onSave(parsed, parsed == null ? null : code)
      saved.current = signature(parsed, code)
      edited.current = false
      setStatus('Saved')
    } catch (error) {
      failed.current = true
      setStatus(getApiErrorMessage(error) || 'Could not save; press Enter to retry')
    } finally { setPending(false) }
  }
  return <div role="group" aria-label={`${label} buy price editor`} className="min-w-0"
    onFocus={() => { focused.current = true }} onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) { focused.current = false; save() } }}>
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_4.5rem] gap-1.5">
      <label htmlFor={id} className="sr-only">{label} buy price per card</label>
      <input id={id} type="text" inputMode="decimal" maxLength={14} className="input min-h-11 min-w-0 w-full px-2 text-sm" value={price} placeholder={placeholder}
        disabled={disabled || pending} aria-invalid={invalid} onChange={event => { edited.current = true; setPrice(event.target.value); setStatus('') }}
        onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); save() } if (event.key === 'Escape') { edited.current = false; failed.current = false; setPrice(value ?? ''); setCode(initialCurrency); setStatus('') } }} />
      <label className="sr-only" htmlFor={`${id}-currency`}>{label} buy currency</label>
      <select id={`${id}-currency`} className="select min-h-11 min-w-0 w-full pl-2 text-xs" value={code} disabled={disabled || pending}
        onChange={event => { edited.current = true; setCode(event.target.value); setStatus('') }}>{[...new Set([displayCurrency, 'EUR', initialCurrency, code])].map(code => <option key={code}>{code}</option>)}</select>
    </div>
    <p className={`min-h-4 pt-0.5 text-[10px] ${invalid ? 'text-brand-red' : 'text-text-muted'}`} aria-live="polite">{invalid ? 'Enter a valid price (up to 4 decimals).' : status || 'Enter or leave the field to save'}</p>
  </div>
}
