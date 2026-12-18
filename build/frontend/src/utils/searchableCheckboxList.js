export const DEFAULT_CHECKBOX_SEARCH_THRESHOLD = 6

export function shouldShowCheckboxSearch(optionCount, threshold = DEFAULT_CHECKBOX_SEARCH_THRESHOLD) {
  return Number(optionCount || 0) >= Number(threshold || DEFAULT_CHECKBOX_SEARCH_THRESHOLD)
}

export function defaultCheckboxSearchText(item) {
  if (item == null) return ''
  if (typeof item === 'string' || typeof item === 'number') return String(item)
  return [item.label, item.name, item.title, item.code, item.id]
    .filter(value => value != null && String(value).trim() !== '')
    .join(' ')
}

export function filterCheckboxOptions(items = [], query = '', getSearchText = defaultCheckboxSearchText) {
  const needle = String(query || '').trim().toLowerCase()
  if (!needle) return items
  return items.filter(item => String(getSearchText(item) || '').toLowerCase().includes(needle))
}
