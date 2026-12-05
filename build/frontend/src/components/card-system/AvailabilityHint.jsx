import HelpTooltip from '../ui/HelpTooltip'

export default function AvailabilityHint({ sources = [], cardName = 'card' }) {
  if (!sources.length) return null
  return <HelpTooltip label={`Availability for ${cardName}`} symbol="!" tone="availability">
    <p className="mb-1 font-bold">Available copies</p>
    <ul className="space-y-1">
      {sources.map(source => <li key={`${source.list_id}:${source.variant_key}`} className="break-words">
        <strong>{source.list_type === 'collection' ? 'Collection' : source.is_trade_binder ? 'Trade Binder' : 'Binder'}: {source.list_name}</strong> · {source.variant} · {source.quantity} available
      </li>)}
    </ul>
    <p className="mt-2 text-text-muted">Ownership stays separate until you update it.</p>
  </HelpTooltip>
}
