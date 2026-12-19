import { useEffect, useRef } from 'react'
import { Check, Minus } from 'lucide-react'

export default function Checkbox({ indeterminate = false, disabled = false, className = '', ...props }) {
  const inputRef = useRef(null)
  useEffect(() => {
    if (inputRef.current) inputRef.current.indeterminate = indeterminate
  }, [indeterminate])
  const Icon = indeterminate ? Minus : Check
  return <span className={`pv-checkbox ${disabled ? 'opacity-50' : ''} ${className}`}>
    <input {...props} ref={inputRef} type="checkbox" disabled={disabled} aria-checked={indeterminate ? 'mixed' : undefined}
      className="pv-checkbox-input peer cursor-pointer appearance-none rounded-md border border-border bg-bg-elevated/50 transition-colors checked:border-brand-red checked:bg-brand-red indeterminate:border-brand-red indeterminate:bg-brand-red enabled:hover:border-brand-red/70 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-brand-red/50 focus-visible:ring-offset-2 focus-visible:ring-offset-bg disabled:cursor-not-allowed" />
    <Icon size={14} strokeWidth={3} aria-hidden="true" className="pointer-events-none absolute inset-0 m-auto text-brand-contrast opacity-0 peer-checked:opacity-100 peer-indeterminate:opacity-100" />
  </span>
}
