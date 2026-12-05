import { CheckCircle2, Circle, MinusCircle } from 'lucide-react'

/** Toggle all copies while retaining the partial state from quantity edits. */
export default function OwnershipButton({ ownedQuantity = 0, requiredQuantity = 1, onChange, disabled = false, label, showCount = true, compact = false, className = '' }) {
  const required = Math.max(1, Number(requiredQuantity) || 1)
  const owned = Math.max(0, Number(ownedQuantity) || 0)
  const complete = owned >= required
  const state = complete ? 'owned' : owned > 0 ? 'partial' : 'missing'
  const Icon = complete ? CheckCircle2 : owned > 0 ? MinusCircle : Circle
  return <button type="button" className={`ownership-button ${compact ? 'ownership-button-compact' : ''} ${className}`} data-ownership={state}
    aria-label={label} aria-pressed={state === 'partial' ? 'mixed' : complete} disabled={disabled}
    title={complete ? 'Mark as missing' : owned > 0 ? 'Mark all copies as owned' : 'Mark as owned'} onClick={() => onChange(complete ? 0 : required)}>
    <Icon size={16} className="shrink-0" aria-hidden="true" />
    <span>{owned > 0 ? 'Owned' : 'Mark owned'}{showCount && owned > 0 ? ` ${owned}/${required}` : ''}</span>
  </button>
}
