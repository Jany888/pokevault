import { ArrowLeftRight } from 'lucide-react'

export default function TradeBinderBadge({ className = '' }) {
  return <span className={`badge-yellow gap-1 border border-yellow/30 ${className}`} title="Every recorded copy is owned and available to supply matching cards needed in other lists.">
    <ArrowLeftRight size={12} aria-hidden="true" /> Trade Binder
  </span>
}
