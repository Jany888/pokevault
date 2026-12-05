import { useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { getOfficialCollectionValue } from '../../api/client'
import { useSettings } from '../../contexts/SettingsContext'
import PriceValue from '../PriceValue'
import LoadingIndicator from '../ui/LoadingIndicator'

export default function CollectionValueBadge({ setId }) {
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
  return <div ref={container} aria-label="Full set value" className="mt-3 inline-flex max-w-full flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-yellow/30 bg-yellow/5 px-2.5 py-1.5 text-xs" title="Estimated value of one copy of each non-hidden variant. Extra owned copies do not increase it. Hiding or restoring variants updates the value.">
    <span className="font-semibold text-text-secondary">Full set value</span>
    {isPending ? <LoadingIndicator compact label="Loading full set value" /> : isError ? <button type="button" className="text-brand-red underline" onClick={() => refetch()}>Retry value</button> : <>
      <PriceValue quote={data.complete_value_quote} amount={data.complete_value} currency={data.currency || currency} className="font-bold text-yellow" />
      {data.unpriced_complete_variants > 0 && <span className="text-[10px] text-text-muted">{data.unpriced_complete_variants} {data.unpriced_complete_variants === 1 ? 'variant' : 'variants'} unpriced</span>}
    </>}
  </div>
}
