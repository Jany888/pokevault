import { X } from 'lucide-react'
import SelectionButton from '../ui/SelectionButton'

export default function SelectionToolbar({ selection, visible, children, busy = false, startActions = null }) {
  if (!selection.active) {
    const select = <button type="button" className="btn-ghost min-h-11" onClick={selection.start} disabled={!visible.length}>Select cards</button>
    return startActions ? <div className="flex min-w-0 flex-wrap items-center gap-2" aria-label="Card list actions">{startActions}{select}</div> : select
  }
  return <section aria-label="Selected card actions" aria-busy={busy} className="sticky top-16 z-40 flex min-w-0 flex-wrap items-center gap-2 rounded-xl border border-brand-red/40 bg-bg-card p-3 shadow-lg">
    <span role="status" className="mr-1 text-sm font-bold">{selection.count} selected</span>
    {startActions}
    <SelectionButton label="Select visible" selected={selection.visibleSelected(visible)} mixed={visible.some(([key]) => selection.has(key))}
      disabled={!visible.length || busy} onClick={() => selection.selectVisible(visible)}>{selection.visibleSelected(visible) ? 'Clear visible' : 'Select visible'}</SelectionButton>
    {children}
    <button type="button" className="btn-ghost ml-auto min-h-11 px-3" disabled={busy} onClick={selection.clear} aria-label="Exit selection"><X size={16} /><span>Done</span></button>
  </section>
}
