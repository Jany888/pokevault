function count(value) {
  const number = Number(value)
  return Number.isFinite(number) ? Math.max(0, number) : 0
}

export function collectionProgress(ownedQuantity, requiredQuantity) {
  const required = count(requiredQuantity)
  const owned = Math.min(count(ownedQuantity), required)
  const percent = required > 0 ? owned / required * 100 : 0
  const complete = required > 0 && owned >= required
  // A nearly completed list must not display 100% until every copy is owned.
  const label = percent > 0 && percent < 0.1 ? '<0.1'
    : String(complete ? 100 : Math.min(99.9, Math.round(percent * 10) / 10))
  return { owned, required, percent, label, complete }
}

export default function CollectionProgress({ ownedQuantity, requiredQuantity, name, label = 'Collected', labelTitle, className = '' }) {
  const progress = collectionProgress(ownedQuantity, requiredQuantity)
  return <div className={`min-w-0 space-y-1.5 ${className}`}>
    <div className="flex items-center justify-between gap-2 text-xs">
      <span className="truncate font-medium text-text-secondary tabular-nums" title={labelTitle}>{label}</span>
      <span className={`shrink-0 font-bold tabular-nums ${progress.complete ? 'text-green' : 'text-text-primary'}`}>{progress.label}%</span>
    </div>
    <div role="progressbar" aria-label={`${name || 'Collection'} collection progress`}
      aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress.percent}
      aria-valuetext={`${progress.owned} of ${progress.required} copies collected (${progress.label}%)`}
      className="h-2 w-full overflow-hidden rounded-full border border-border bg-bg-elevated">
      <div className={`h-full rounded-full transition-[width] duration-300 motion-reduce:transition-none ${progress.complete ? 'bg-green' : 'bg-orange-500'}`}
        style={{ width: `${progress.percent}%` }} />
    </div>
  </div>
}
