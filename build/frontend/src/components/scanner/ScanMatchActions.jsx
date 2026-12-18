import { Info, Printer, ShoppingCart } from 'lucide-react'
import toast from 'react-hot-toast'
import { useShoppingCart } from '../../contexts/ShoppingCartContext'
import { addProxyItems, loadProxyDraft, saveProxyDraft } from '../../utils/proxyBuilder'
import PriceValue from '../PriceValue'
import AvailabilityHint from '../card-system/AvailabilityHint'

export default function ScanMatchActions({ match, onOpenDetails, compact = false, showSummary = false }) {
  const cart = useShoppingCart()
  if (!match) return null

  const cardId = match.catalogue_card_id || match.id
  const canUseCatalogue = Boolean(cardId && !match.is_custom)
  const shopSources = Array.isArray(match.shop_availability) ? match.shop_availability : []

  const handleAddProxy = () => {
    if (!canUseCatalogue) return
    const current = loadProxyDraft()
    const { items: next, added, updated } = addProxyItems(current, [{
      card_id: cardId,
      variant_id: match.variant_id ?? null,
      variant_key: match.variant_key || 'normal',
      variant: match.variant || 'Normal',
      image_url: match.image_url || null,
      copies: 1,
      card: {
        id: cardId,
        name: match.name || 'Unnamed card',
        number: match.number || '',
        set_id: match.set_id || '',
        set_ref: match.set_ref || (match.set ? { id: match.set_id || '', name: match.set, abbreviation: match.set_abbreviation || null } : null),
        rarity: match.rarity || '',
        lang: match.lang || '',
        images_small: match.images_small || match.image || null,
        images_large: match.images_large || match.image_hd || match.image || null,
        image_override_url: match.image_override_url || null,
      },
    }], { incrementExisting: true })
    saveProxyDraft(next)
    toast.success(
      added
        ? `Added ${match.name || 'card'} to Proxy Generator`
        : updated
          ? `Increased ${match.name || 'card'} copies in Proxy Generator`
          : `${match.name || 'Card'} is in Proxy Generator`,
    )
  }

  const handleAddCart = () => {
    if (!cart || !canUseCatalogue) return
    cart.openEditor({
      card: {
        ...match,
        id: cardId,
        set_ref: match.set_ref || (match.set ? { id: match.set_id || '', name: match.set } : null),
      },
      initialQuantity: 1,
    })
  }

  return (
    <div className="space-y-2">
      {showSummary && (match.price_quote || shopSources.length > 0) && (
        <div className="flex flex-wrap items-center justify-center gap-2">
          {match.price_quote && (
            <PriceValue quote={match.price_quote} className="text-sm font-extrabold text-green" />
          )}
          {shopSources.length > 0 && (
            <AvailabilityHint shopSources={shopSources} cardName={match.name || 'Card'} />
          )}
        </div>
      )}

      {canUseCatalogue && (
        <div className={`flex flex-wrap items-center justify-center gap-1.5 ${compact ? 'text-[11px]' : 'text-xs'}`}>
          {onOpenDetails && (
            <button
              type="button"
              className="btn-secondary px-2.5 py-1.5 text-xs"
              onClick={() => onOpenDetails(match)}
            >
              <Info size={13} aria-hidden="true" /> Details &amp; prices
            </button>
          )}
          {cart && match.can_add_to_cart !== false && (
            <button
              type="button"
              className="btn-ghost border border-border px-2.5 py-1.5 text-xs"
              onClick={handleAddCart}
            >
              <ShoppingCart size={13} aria-hidden="true" /> Add to cart
            </button>
          )}
          <button
            type="button"
            className="btn-ghost border border-border px-2.5 py-1.5 text-xs"
            onClick={handleAddProxy}
          >
            <Printer size={13} aria-hidden="true" /> Add to proxies
          </button>
        </div>
      )}
    </div>
  )
}
