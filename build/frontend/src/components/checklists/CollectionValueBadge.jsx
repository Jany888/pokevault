import { useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { getOfficialCollectionValue } from '../../api/client'
import { useSettings } from '../../contexts/SettingsContext'
import PriceValue from '../PriceValue'
import LoadingIndicator from '../ui/LoadingIndicator'

export default function CollectionValueBadge({ setId, compact = false }) {
  const container = useRef(null)
  const [visible, setVisible] = useState(false)
  const { pricePrimaryField, currency, settings } = useSettings()
  useEffect(() => {
    if (!('IntersectionObserver' in window)) { setVisible(true); return }
    const observer = new IntersectionObserver(entries => {
      setVisible(entries.some(entry => entry.isIntersecting))
    }, { rootMargin: '200px' })
    observer.observe(container.current)
    return () => observer.disconnect()
  }, [])
  const { data, isPending, isError, refetch } = useQuery({
    queryKey: ['checklists', 'collection-value', setId, pricePrimaryField, currency, settings.fx_rate_type, settings.cross_language_price_fallback, settings.preferred_price_source],
    queryFn: ({ signal }) => getOfficialCollectionValue(setId, { price_field: pricePrimaryField }, { signal }),
    enabled: visible, staleTime: 30000, retry: false,
    refetchInterval: visible ? 30000 : false,
  })

  const unpriced = data?.unpriced_complete_variants || 0
  const unpricedLabel = unpriced > 0 ? `${unpriced} ${unpriced === 1 ? 'variant' : 'variants'} unpriced` : ''
  const tooltipText = unpricedLabel
    ? `Estimated value of one copy of each non-hidden variant (${unpricedLabel}).`
    : 'Estimated value of one copy of each non-hidden variant. Extra owned copies do not increase it. Hiding or restoring variants updates the value.'

  if (compact) {
    const hasValue = !isPending && !isError && (data?.complete_value_quote?.amount != null || (data?.complete_value ?? 0) > 0)
    return <div ref={container} aria-label="Full set value" className="min-w-0 px-2.5 py-2" title={tooltipText}>
      <div className="flex items-center justify-between gap-1">
        <span className="truncate text-[10px] font-semibold uppercase tracking-wider text-text-muted">Full set</span>
        {unpriced > 0 && (
          <span className="shrink-0 rounded bg-yellow/10 px-1 py-0.5 text-[9px] font-semibold leading-none text-yellow/90 tabular-nums" title={unpricedLabel}>
            ~{unpriced}<span className="sr-only"> ({unpricedLabel})</span>
          </span>
        )}
      </div>
      <div className="mt-0.5 truncate text-xs font-bold tabular-nums">
        {isPending ? <LoadingIndicator compact label="Loading full set value" />
          : isError ? <button type="button" className="text-[11px] font-semibold text-brand-red underline" onClick={() => refetch()}>Retry</button>
            : hasValue ? <PriceValue quote={data.complete_value_quote} amount={data.complete_value} currency={data.currency || currency} className="font-bold text-yellow" />
              : <span className="font-medium text-text-muted/80">—</span>}
      </div>
    </div>
  }

  return <div ref={container} aria-label="Full set value" className="mt-3 inline-flex max-w-full flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-yellow/30 bg-yellow/5 px-2.5 py-1.5 text-xs" title={tooltipText}>
    <span className="font-semibold text-text-secondary">Full set value</span>
    {isPending ? <LoadingIndicator compact label="Loading full set value" /> : isError ? <button type="button" className="text-brand-red underline" onClick={() => refetch()}>Retry value</button> : <>
      <PriceValue quote={data.complete_value_quote} amount={data.complete_value} currency={data.currency || currency} className="font-bold text-yellow" />
      {unpriced > 0 && <span className="text-[10px] text-text-muted">{unpricedLabel}</span>}
    </>}
  </div>
}
