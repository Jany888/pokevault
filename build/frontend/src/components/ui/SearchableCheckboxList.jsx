import { useMemo, useState } from 'react'
import { Search, X } from 'lucide-react'
import {
  DEFAULT_CHECKBOX_SEARCH_THRESHOLD,
  defaultCheckboxSearchText,
  filterCheckboxOptions,
  shouldShowCheckboxSearch,
} from '../../utils/searchableCheckboxList'

/**
 * SearchableCheckboxList — adds an inline search bar whenever a multi-checkbox
 * option group has `minOptionsForSearch` (default: 6) or more options.
 * Filtering only hides non-matching options; checked state stays preserved.
 */
export default function SearchableCheckboxList({
  items = [],
  selectedCount = null,
  getSearchText = defaultCheckboxSearchText,
  minOptionsForSearch = DEFAULT_CHECKBOX_SEARCH_THRESHOLD,
  searchPlaceholder = 'Search options…',
  searchLabel = 'Search options',
  emptyMessage = 'No matching options.',
  className = '',
  listClassName = '',
  children,
}) {
  const [query, setQuery] = useState('')
  const showSearch = shouldShowCheckboxSearch(items.length, minOptionsForSearch)
  const effectiveQuery = showSearch ? query : ''

  const filteredItems = useMemo(
    () => filterCheckboxOptions(items, effectiveQuery, getSearchText),
    [items, effectiveQuery, getSearchText],
  )

  const isSearching = effectiveQuery.trim().length > 0

  return (
    <div className={`space-y-2 ${className}`.trim()}>
      {showSearch && (
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-0 flex-1">
            <Search
              size={13}
              aria-hidden="true"
              className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-text-muted"
            />
            <input
              type="text"
              value={query}
              onChange={event => setQuery(event.target.value)}
              placeholder={searchPlaceholder}
              aria-label={searchLabel}
              className="input w-full py-1 pl-8 pr-7 text-xs"
            />
            {isSearching && (
              <button
                type="button"
                aria-label={`Clear ${searchLabel.toLowerCase()}`}
                onClick={() => setQuery('')}
                className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-text-muted hover:bg-bg-elevated hover:text-text-primary"
              >
                <X size={12} aria-hidden="true" />
              </button>
            )}
          </div>
          {typeof selectedCount === 'number' && (
            <span className="shrink-0 text-[11px] font-medium text-text-muted">
              {selectedCount} selected
            </span>
          )}
        </div>
      )}

      {isSearching && filteredItems.length === 0 ? (
        <p className="py-3 text-center text-xs text-text-muted">{emptyMessage}</p>
      ) : listClassName ? (
        <div className={listClassName}>
          {children(filteredItems, { query: effectiveQuery, isSearching })}
        </div>
      ) : (
        children(filteredItems, { query: effectiveQuery, isSearching })
      )}
    </div>
  )
}
