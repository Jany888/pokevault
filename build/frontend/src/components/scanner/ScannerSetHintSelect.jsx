import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Layers, X } from 'lucide-react'
import { getOfficialCollections } from '../../api/client'
import SearchableSelect from '../ui/SearchableSelect'

/**
 * Optional Set filter hint for both Public (/scanner) and Admin scanners.
 * Constraining visual matching to one set dramatically speeds up matching and
 * prevents cross-set false positives when opening booster boxes or packs.
 */
export default function ScannerSetHintSelect({
  value = '',
  onChange,
  language = 'auto',
  compact = false,
}) {
  const { data: collections } = useQuery({
    queryKey: ['official-collections', 'scanner-set-hint'],
    queryFn: () => getOfficialCollections(),
    staleTime: 5 * 60 * 1000,
  })

  const sets = useMemo(() => {
    const raw = Array.isArray(collections) ? collections : []
    const langFilter = language && language !== 'auto' ? String(language).toLowerCase() : ''
    const filtered = langFilter
      ? raw.filter(item => String(item.lang || 'en').toLowerCase() === langFilter)
      : raw
    const list = filtered.length ? filtered : raw
    return [...list].sort((a, b) => {
      const dateA = a.release_date || ''
      const dateB = b.release_date || ''
      if (dateA !== dateB) return dateB.localeCompare(dateA)
      return String(a.name || '').localeCompare(String(b.name || ''))
    })
  }, [collections, language])

  const options = useMemo(() => [
    { value: '', label: 'All sets (default)' },
    ...sets.map(item => {
      const abbr = item.abbreviation || item.tcg_set_id || ''
      const lang = item.lang ? String(item.lang).toUpperCase() : ''
      const suffix = [abbr, lang].filter(Boolean).join(' · ')
      return {
        value: item.id,
        label: suffix ? `${item.name} (${suffix})` : item.name,
      }
    }),
  ], [sets])

  const activeSet = useMemo(
    () => (value ? sets.find(item => item.id === value) || null : null),
    [sets, value],
  )

  return (
    <div className={compact ? 'space-y-1.5' : 'space-y-1.5 rounded-xl border border-border bg-bg-elevated/40 p-3'}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-text-secondary">
          <Layers size={13} className="text-blue" aria-hidden="true" />
          Set filter hint <span className="font-normal text-text-muted">(optional — faster &amp; more accurate for pack openings)</span>
        </span>
        {value && (
          <button
            type="button"
            onClick={() => onChange('')}
            className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-semibold text-text-secondary hover:bg-bg-elevated hover:text-text-primary"
          >
            <X size={11} aria-hidden="true" /> Clear set
          </button>
        )}
      </div>
      <SearchableSelect
        label="Limit visual search to set"
        value={value}
        onChange={next => onChange(next || '')}
        options={options}
      />
      {activeSet && (
        <p className="text-[11px] font-medium text-blue">
          Limiting visual search to <strong>{activeSet.name}</strong>
          {activeSet.abbreviation ? ` (${activeSet.abbreviation})` : ''}.
        </p>
      )}
    </div>
  )
}
