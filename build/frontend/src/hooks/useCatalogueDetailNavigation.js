import { useEffect, useRef, useState } from 'react'
import toast from 'react-hot-toast'

/** Continue through server-paginated search results without closing the dialog. */
export function useCatalogueDetailNavigation({ cards, data, page, pageSize, setPage, fetching, error }) {
  const [card, setCard] = useState(null)
  const [pending, setPending] = useState(null)
  const position = useRef(0)
  const loadedPage = data?.page || page
  const loadedSize = data?.page_size || pageSize
  const total = data?.total || 0
  const currentIndex = cards.findIndex(item => item.id === card?.id)
  const index = currentIndex < 0 ? position.current : (loadedPage - 1) * loadedSize + currentIndex
  const open = item => {
    const local = cards.findIndex(row => row.id === item.id)
    position.current = Math.max(0, (loadedPage - 1) * loadedSize + local)
    setPending(null)
    setCard(item)
  }
  const move = delta => {
    if (fetching || pending) return
    const nextIndex = index + delta
    if (nextIndex < 0 || nextIndex >= total) return
    const targetPage = Math.floor(nextIndex / pageSize) + 1
    const localIndex = nextIndex % pageSize
    position.current = index
    if (loadedPage === targetPage && cards[localIndex]) {
      position.current = nextIndex
      setCard(cards[localIndex])
    } else {
      setPending({ page: targetPage, index: localIndex, globalIndex: nextIndex, previousPage: page })
      setPage(targetPage)
    }
  }
  useEffect(() => {
    if (!pending || fetching) return
    if (error) {
      setPage(pending.previousPage)
      setPending(null)
      toast.error('Could not load the next cards. Your current card is still open.')
    } else if (data?.page === pending.page) {
      const next = cards[pending.index]
      if (next) { position.current = pending.globalIndex; setCard(next) }
      setPending(null)
    }
  }, [pending, fetching, error, data, cards, setPage])
  return {
    card, open, close: () => { setCard(null); setPending(null) },
    navigation: card ? { index, total, busy: fetching || Boolean(pending), previous: index > 0 ? () => move(-1) : null, next: index < total - 1 ? () => move(1) : null } : null,
  }
}
