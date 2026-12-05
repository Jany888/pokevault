import { useLayoutEffect, useState } from 'react'

export function catalogueColumns(width) {
  // Prefer 184px tiles plus an 8px gap; retain two columns on small phones.
  if (width < 280) return 1
  return Math.max(2, Math.min(7, Math.floor((width + 8) / 192)))
}

export function useCataloguePageSize() {
  const [container, setContainer] = useState(null)
  const [columns, setColumns] = useState(2)
  useLayoutEffect(() => {
    if (!container) return undefined
    const update = width => { if (width > 0) setColumns(catalogueColumns(width)) }
    update(container.getBoundingClientRect().width)
    const observer = new ResizeObserver(entries => update(entries[0].contentRect.width))
    observer.observe(container)
    return () => observer.disconnect()
  }, [container])
  return { containerRef: setContainer, columns, pageSize: columns * 6 }
}
