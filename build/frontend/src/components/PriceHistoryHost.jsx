import { lazy, Suspense, useEffect, useState } from 'react'

const PriceHistoryModal = lazy(() => import('./PriceHistoryModal'))

// One modal for all catalogue prices, including prices inside card dialogs.
export default function PriceHistoryHost() {
  const [quote, setQuote] = useState(null)
  useEffect(() => {
    const open = event => setQuote(event.detail)
    window.addEventListener('catalogue-price-history', open)
    return () => window.removeEventListener('catalogue-price-history', open)
  }, [])
  return quote && <Suspense fallback={null}><PriceHistoryModal quote={quote} onClose={() => setQuote(null)} /></Suspense>
}
