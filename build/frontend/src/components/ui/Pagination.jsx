import { ChevronLeft, ChevronRight } from 'lucide-react'

export default function Pagination({ page, pages, onChange, disabled = false, label = 'Results', previousLabel = 'Previous page', nextLabel = 'Next page', position = 'bottom', children }) {
  const total = Math.max(1, pages || 1)
  if (position === 'top' && total <= 1) return null
  const suffix = position === 'top' ? ' (top)' : ''
  return <nav aria-label={`${label} pagination ${position}`} className="flex items-center justify-between gap-3 rounded-xl border border-border bg-bg-card/50 px-2 py-2 text-xs text-text-muted">
    <button type="button" className="btn-ghost p-2" aria-label={previousLabel + suffix} disabled={disabled || page <= 1} onClick={() => onChange(page - 1)}><ChevronLeft size={17} aria-hidden="true" /></button>
    {children || <span className="tabular-nums" aria-live="polite">{page} / {total}</span>}
    <button type="button" className="btn-ghost p-2" aria-label={nextLabel + suffix} disabled={disabled || page >= total} onClick={() => onChange(page + 1)}><ChevronRight size={17} aria-hidden="true" /></button>
  </nav>
}
