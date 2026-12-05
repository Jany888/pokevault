import { useId } from 'react'
import { rangeState } from '../../utils/cardRanges'

export default function CardRangeFilter({ label, from, to, onFromChange, onToChange, kind = 'price' }) {
  const id = useId()
  const { valid, active } = rangeState(from, to, kind)
  return <fieldset className="min-w-0 space-y-1 rounded-xl border border-border bg-bg-card p-3">
    <legend className="px-1 text-xs font-semibold text-text-secondary">{label}</legend>
    <div className="grid grid-cols-2 gap-2">
      {[['From', from, onFromChange], ['To', to, onToChange]].map(([name, value, onChange]) => <label key={name} className="min-w-0 text-xs text-text-muted">{name}
        <input className="input mt-1 w-full min-w-0" aria-label={`${label} ${name.toLowerCase()}`} inputMode={kind === 'price' ? 'decimal' : 'text'} maxLength={kind === 'price' ? 14 : 30} value={value ?? ''} placeholder="Any" aria-invalid={!valid} aria-describedby={!valid ? id : undefined} onChange={event => onChange(event.target.value)} />
      </label>)}
    </div>
    {!valid && <p id={id} role="alert" className="pt-1 text-xs text-brand-red">{kind === 'price' ? 'Use non-negative amounts, with From no greater than To.' : 'Use printed card numbers, with From no greater than To.'}</p>}
    {valid && active && kind === 'price' && <p className="pt-1 text-[11px] text-text-muted">Includes both endpoints. Unknown prices are excluded.</p>}
    {kind === 'number' && <p className="pt-1 text-[11px] text-text-muted">Printed numbers, for example 001 or TG01.</p>}
  </fieldset>
}
