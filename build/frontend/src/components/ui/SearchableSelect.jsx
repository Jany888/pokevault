import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { Check, ChevronDown, Search } from 'lucide-react'
import ScrollableDropdownList from './ScrollableDropdownList'

const normalize = value => String(value).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect

/**
 * Only close a dropdown on blur when focus explicitly moves to another DOM node
 * outside the dropdown container. Clicking/dragging a scrollbar blurs the search
 * input with relatedTarget === null; outside clicks are handled by the document
 * pointerdown listener instead.
 */
export function shouldCloseDropdownOnBlur(currentTarget, relatedTarget) {
  return Boolean(relatedTarget && currentTarget && !currentTarget.contains(relatedTarget))
}

function scrollOptionInsideList(listEl, optionEl, align = 'nearest') {
  if (!listEl || !optionEl) return
  const listRect = listEl.getBoundingClientRect()
  const itemRect = optionEl.getBoundingClientRect()
  const itemTop = itemRect.top - listRect.top + listEl.scrollTop
  const maxScroll = Math.max(0, listEl.scrollHeight - listEl.clientHeight)
  let nextTop = listEl.scrollTop
  if (align === 'center') {
    nextTop = Math.max(0, Math.min(maxScroll, Math.round(itemTop - (listEl.clientHeight - itemRect.height) / 2)))
  } else {
    const itemBottom = itemTop + itemRect.height
    if (itemTop < listEl.scrollTop) {
      nextTop = Math.max(0, Math.round(itemTop))
    } else if (itemBottom > listEl.scrollTop + listEl.clientHeight) {
      nextTop = Math.min(maxScroll, Math.round(itemBottom - listEl.clientHeight))
    }
  }
  if (nextTop !== listEl.scrollTop) {
    listEl.scrollTop = nextTop
    listEl.dispatchEvent(new Event('scroll'))
  }
}

export default function SearchableSelect({ value, options, onChange, label, searchPlaceholder, disabled = false, className = '', triggerClassName = '' }) {
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const [active, setActive] = useState(0)
  const root = useRef(null), trigger = useRef(null), input = useRef(null), listRef = useRef(null), activeSource = useRef('open')
  const id = useId()
  const filtered = options.filter(option => !option.value || normalize(option.label).includes(normalize(search.trim())))
  const selected = options.find(option => option.value === value)
  const close = (focus = false) => { setOpen(false); setSearch(''); if (focus) trigger.current?.focus() }
  const choose = option => { onChange(option.value); close(true) }

  useIsomorphicLayoutEffect(() => {
    if (!open) return
    const selectedIndex = options.findIndex(option => option.value === value)
    activeSource.current = 'open'
    setActive(selectedIndex >= 0 ? selectedIndex : 0)
    input.current?.focus({ preventScroll: true })
    const listEl = listRef.current
    const selectedEl = listEl?.querySelector('[aria-selected="true"]')
    if (listEl && selectedEl) {
      scrollOptionInsideList(listEl, selectedEl, 'center')
    }
  }, [open])

  useEffect(() => {
    if (!open) return undefined
    const outside = event => { if (!root.current?.contains(event.target)) close() }
    document.addEventListener('pointerdown', outside)
    return () => document.removeEventListener('pointerdown', outside)
  }, [open])
  useEffect(() => { if (disabled) close() }, [disabled])
  useEffect(() => {
    if (open && activeSource.current === 'keyboard') {
      const listEl = listRef.current
      const activeEl = listEl?.querySelector('[data-active="true"]')
      scrollOptionInsideList(listEl, activeEl, 'nearest')
    }
  }, [active, open])
  return <div
    ref={root}
    className={`relative min-w-0 ${className}`}
    onBlur={event => {
      if (shouldCloseDropdownOnBlur(event.currentTarget, event.relatedTarget)) close()
    }}
  >
    <button ref={trigger} type="button" className={`select select-no-arrow flex w-full items-center justify-between gap-2 text-left ${triggerClassName}`} aria-label={label}
      aria-haspopup="listbox" aria-expanded={open} aria-controls={`${id}-options`} disabled={disabled} onClick={() => setOpen(!open)}
      onKeyDown={event => { if (['ArrowDown', 'ArrowUp'].includes(event.key)) { event.preventDefault(); setOpen(true) } }}>
      <span className="min-w-0 truncate">{selected?.label || options[0]?.label}</span><ChevronDown size={15} className="shrink-0 text-text-secondary" />
    </button>
    {open && <div className="absolute right-0 top-full z-50 mt-1 rounded-xl border border-border bg-bg-card p-2 shadow-xl" style={{ width: 'max(100%, min(20rem, calc(100vw - 2rem)))' }}>
      <div className="relative"><Search size={15} className="pointer-events-none absolute left-3 top-3.5 text-text-muted" />
        <input ref={input} type="search" className="input w-full pl-9" placeholder={searchPlaceholder || `Search ${label.toLowerCase()}…`} aria-label={`Search ${label.toLowerCase()}`} role="combobox" aria-autocomplete="list"
          aria-expanded={open} aria-controls={`${id}-options`} aria-activedescendant={filtered[active] ? `${id}-option-${active}` : undefined} value={search}
          onChange={event => {
            setSearch(event.target.value)
            activeSource.current = 'keyboard'
            setActive(0)
            if (listRef.current) {
              listRef.current.scrollTop = 0
              listRef.current.dispatchEvent(new Event('scroll'))
            }
          }} onKeyDown={event => {
            if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(true) }
            if (event.key === 'Tab') { close() }
            if (['ArrowDown', 'ArrowUp'].includes(event.key)) {
              event.preventDefault()
              activeSource.current = 'keyboard'
              setActive(previous => Math.max(0, Math.min(filtered.length - 1, previous + (event.key === 'ArrowDown' ? 1 : -1))))
            }
            if (event.key === 'Enter') { event.preventDefault(); if (filtered[active]) choose(filtered[active]) }
          }} />
      </div>
      <ScrollableDropdownList id={`${id}-options`} role="listbox" ariaLabel={label} listRef={listRef} className="mt-2" listClassName="max-h-60">
        {filtered.map((option, index) => <button id={`${id}-option-${index}`} type="button" tabIndex={-1} role="option" aria-selected={value === option.value} key={option.value} data-active={index === active}
          className={`flex min-h-11 w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-xs ${index === active ? 'bg-bg-elevated text-text-primary' : 'text-text-secondary'} ${value === option.value ? 'font-bold text-brand-red' : ''}`}
          onMouseEnter={() => { activeSource.current = 'mouse'; setActive(index) }} onMouseDown={event => event.preventDefault()} onClick={() => choose(option)}>
          <span className="min-w-0 flex-1 break-words">{option.label}</span>{value === option.value && <Check size={14} className="shrink-0" />}
        </button>)}
        {filtered.every(option => !option.value) && search.trim() && <p className="p-3 text-xs text-text-muted">No matching options.</p>}
      </ScrollableDropdownList>
    </div>}
  </div>
}
