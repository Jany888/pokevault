import { CheckCircle2, Circle, MinusCircle } from 'lucide-react'

export default function SelectionButton({ selected = false, mixed = false, onClick, disabled = false, label = 'Select', children, compact = false, className = '' }) {
  const Icon = selected ? CheckCircle2 : mixed ? MinusCircle : Circle
  return <button type="button" aria-label={label} aria-pressed={mixed && !selected ? 'mixed' : selected} disabled={disabled}
    onClick={onClick} className={`ownership-button ${compact ? 'min-h-9 justify-center px-2' : 'min-h-11'} ${className}`}
    data-ownership={selected ? 'owned' : mixed ? 'partial' : 'missing'}>
    <Icon size={16} aria-hidden="true" className="shrink-0" />{!compact && <span>{children || label}</span>}
  </button>
}
