import { useEffect, useRef, useState } from 'react'
import { Minus, Plus } from 'lucide-react'

export default function QuantityInput({ value, onChange, min = 0, max = 99, disabled = false, label, onInvalid, className = '', compact = false, size = 'default' }) {
  const [draft, setDraft] = useState(String(value))
  const committed = useRef(value)
  const input = useRef(null)
  const container = useRef(null)
  const skipBlurSave = useRef(false)
  useEffect(() => {
    if (!disabled) { setDraft(String(value)); committed.current = value }
  }, [value, disabled])

  const numericDraft = draft.trim() === '' ? NaN : Number(draft)
  const valid = Number.isInteger(numericDraft) && numericDraft >= min && numericDraft <= max
  const commit = next => {
    setDraft(String(next))
    if (next !== committed.current) { committed.current = next; onChange(next) }
  }
  const save = () => {
    if (disabled || skipBlurSave.current) return
    if (!valid) {
      setDraft(String(value))
      if (draft.trim()) onInvalid?.()
      return
    }
    commit(numericDraft)
  }
  const step = (event, amount) => {
    // Cancel label activation and compatibility mouse focus on touch browsers.
    event.preventDefault()
    event.stopPropagation()
    const active = document.activeElement
    if (active?.matches('input, textarea, [contenteditable="true"]')) {
      skipBlurSave.current = active === input.current
      active.blur()
      skipBlurSave.current = false
    }
    commit(Math.max(min, Math.min(max, (valid ? numericDraft : value) + amount)))
  }

  return <div ref={container} tabIndex={-1} onKeyUp={event => { if (event.key === 'Enter') { event.preventDefault(); event.stopPropagation() } }} className={`quantity-input flex ${size === 'sm' ? 'h-8 w-20 shrink-0 rounded-lg' : 'h-10 min-w-0 rounded-xl'} items-stretch overflow-hidden border border-border bg-bg-elevated/40 transition-colors focus-within:border-brand-red/40 focus-within:ring-2 focus-within:ring-brand-red/10 ${disabled ? 'opacity-50' : ''} ${className}`}>
    <button type="button" className={`flex ${size === 'sm' ? 'w-6' : compact ? 'w-8 sm:w-5' : 'w-8'} shrink-0 items-center justify-center border-r border-border text-text-secondary transition-colors hover:bg-brand-red/10 hover:text-brand-red focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-red/60 disabled:cursor-not-allowed disabled:opacity-30`}
      aria-label={`Decrease ${label}`} disabled={disabled || (valid ? numericDraft : value) <= min}
      onPointerDown={event => event.preventDefault()} onMouseDown={event => event.preventDefault()} onClick={event => step(event, -1)}><Minus size={15} aria-hidden="true" /></button>
    <input ref={input} type="number" inputMode="numeric" enterKeyHint="done" min={min} max={max} step="1" aria-label={label} value={draft} disabled={disabled}
      className={`quantity-input-value w-full min-w-0 bg-transparent ${compact ? 'px-1 sm:px-0 sm:text-xs' : 'px-1'} text-center text-sm font-semibold tabular-nums text-text-primary outline-hidden disabled:cursor-not-allowed`}
      onChange={event => setDraft(event.target.value)} onBlur={save}
      onKeyDown={event => {
        if (event.key === 'Enter') { event.preventDefault(); event.stopPropagation(); container.current?.focus({ preventScroll: true }) }
        if (event.key === 'Escape') { event.preventDefault(); setDraft(String(value)) }
      }} />
    <button type="button" className={`flex ${size === 'sm' ? 'w-6' : compact ? 'w-8 sm:w-5' : 'w-8'} shrink-0 items-center justify-center border-l border-border text-text-secondary transition-colors hover:bg-brand-red/10 hover:text-brand-red focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-red/60 disabled:cursor-not-allowed disabled:opacity-30`}
      aria-label={`Increase ${label}`} disabled={disabled || (valid ? numericDraft : value) >= max}
      onPointerDown={event => event.preventDefault()} onMouseDown={event => event.preventDefault()} onClick={event => step(event, 1)}><Plus size={15} aria-hidden="true" /></button>
  </div>
}
