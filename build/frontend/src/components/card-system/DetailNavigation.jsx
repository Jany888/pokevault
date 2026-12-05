import { ChevronLeft, ChevronRight } from 'lucide-react'
import LoadingIndicator from '../ui/LoadingIndicator'

export default function DetailNavigation({ navigation }) {
  if (!navigation || navigation.total < 2) return null
  return <nav aria-label="Card detail navigation" className="sticky top-0 z-40 flex min-w-0 items-center justify-between gap-2 rounded-xl border border-border bg-bg-card p-2 shadow-sm" data-swipe-ignore>
    <button type="button" className="btn-ghost min-h-11 shrink-0 px-3" aria-label="Previous card" disabled={!navigation.previous || navigation.busy} onClick={navigation.previous}><ChevronLeft size={18} aria-hidden="true" /><span className="hidden sm:inline">Previous</span></button>
    <span className="min-w-0 text-center text-xs text-text-secondary" aria-live="polite">{navigation.busy ? <LoadingIndicator compact label="Loading card" /> : <>{navigation.index + 1} / {navigation.total}<span className="hidden sm:inline"> cards</span></>}</span>
    <button type="button" className="btn-ghost min-h-11 shrink-0 px-3" aria-label="Next card" disabled={!navigation.next || navigation.busy} onClick={navigation.next}><span className="hidden sm:inline">Next</span><ChevronRight size={18} aria-hidden="true" /></button>
  </nav>
}
