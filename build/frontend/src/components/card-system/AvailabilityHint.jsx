import { ExternalLink, Star, Store } from 'lucide-react'
import HelpTooltip from '../ui/HelpTooltip'
import ConditionBadge from '../shops/ConditionBadge'

function formatOfferPrice(price, currency = 'EUR') {
  if (price == null || Number.isNaN(Number(price))) return 'Price n/a'
  const num = Number(price)
  const symbol = currency === 'USD' ? '$' : currency === 'GBP' ? '£' : '€'
  return `${symbol}${num.toFixed(2)}`
}

export default function AvailabilityHint({ sources = [], shopSources = [], cardName = 'card' }) {
  const hasPersonal = Array.isArray(sources) && sources.length > 0
  const hasShops = Array.isArray(shopSources) && shopSources.length > 0
  if (!hasPersonal && !hasShops) return null

  return <span className="inline-flex shrink-0 items-center gap-1">
    {hasPersonal && <HelpTooltip label={`Availability for ${cardName}`} symbol="!" tone="availability">
      <p className="mb-1 font-bold">Available copies</p>
      <ul className="space-y-1">
        {sources.map(source => <li key={`${source.list_id}:${source.variant_key}`} className="break-words">
          <strong>{source.list_type === 'collection' ? 'Collection' : source.is_trade_binder ? 'Trade Binder' : 'Binder'}: {source.list_name}</strong> · {source.variant} · {source.quantity} available
        </li>)}
      </ul>
      <p className="mt-2 text-text-muted">Ownership stays separate until you update it.</p>
    </HelpTooltip>}
    {hasShops && <HelpTooltip label={`Shop availability for ${cardName}`} symbol={<Store size={11} aria-hidden="true" />} tone="shop" interactive>
      <p className="mb-1.5 flex items-center gap-1.5 font-bold text-green"><Store size={12} aria-hidden="true" /> Available at shops</p>
      <ul className="max-h-56 space-y-2 overflow-y-auto pr-0.5">
        {shopSources.map((offer, index) => {
          const details = [
            offer.language ? offer.language.toUpperCase() : null,
            offer.is_reverse_holo ? 'Reverse Holo' : offer.is_foil ? 'Foil' : null,
            offer.is_first_edition ? '1st Ed' : null,
          ].filter(Boolean).join(' · ')
          return <li key={offer.offer_id ?? `${offer.shop_id}:${index}`} className="rounded-lg border border-border bg-bg-card/80 p-2">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="flex items-center gap-1 truncate font-bold text-text-primary">
                  {offer.shop_is_favorite && <Star size={11} className="shrink-0 fill-current text-yellow" aria-hidden="true" />}
                  <span className="truncate">{offer.shop_name}</span>
                </p>
                <div className="mt-0.5 flex flex-wrap items-center gap-1 text-[11px] text-text-secondary">
                  {offer.condition && <ConditionBadge condition={offer.condition} />}
                  {details && <span>{details}</span>}
                </div>
              </div>
              <div className="shrink-0 text-right tabular-nums">
                <p className="font-bold text-green">{formatOfferPrice(offer.price, offer.currency)}</p>
                <p className="text-[10px] text-text-muted">{offer.quantity} in stock</p>
              </div>
            </div>
            <div className="mt-1.5 flex items-center justify-between gap-2 text-[10px]">
              <span className="text-text-muted">{offer.variant_match === 'card' ? 'Card match' : 'Exact variant'}</span>
              {offer.product_url && <a
                href={offer.product_url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 font-semibold text-blue hover:underline"
              >Open offer <ExternalLink size={10} aria-hidden="true" /></a>}
            </div>
          </li>
        })}
      </ul>
    </HelpTooltip>}
  </span>
}
