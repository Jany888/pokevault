import LoadingImage from '../ui/LoadingImage'
import LoadingIndicator from '../ui/LoadingIndicator'
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { getCartCard, getChecklistCard } from '../../api/client'
import { resolveChecklistImageUrl } from '../../utils/imageUrl'
import Modal from '../ui/Modal'
import CardInformation from '../CardInformation'
import PriceValue from '../PriceValue'
import CartAddButton from '../cart/CartAddButton'
import ImageZoomOverlay from '../ImageZoomOverlay'
import CardSummary from '../card-system/CardSummary'
import DetailNavigation from '../card-system/DetailNavigation'
import { useDetailSwipe } from '../../hooks/useDetailSwipe'
import { useScopedDraft } from '../../hooks/useScopedDraft'

export default function PublicCardDetails({ card, onClose, navigation, initialVariantKey, cartEntry, privateAccess = false }) {
  const [variant, setVariant] = useScopedDraft(`${card.id}:${initialVariantKey || ''}`, initialVariantKey || '')
  const [zoom, setZoom] = useState(false)
  const swipe = useDetailSwipe(navigation, !zoom)
  const { data, isFetching, isError } = useQuery({ queryKey: ['public-card-details', card.id, privateAccess], queryFn: () => privateAccess ? getChecklistCard(card.id) : getCartCard(card.id) })
  const details = data || card
  const variants = details.variants || []
  const selected = variants.find(item => item.key === variant) || variants[0]
  const condition = cartEntry?.kind === 'graded' ? { kind: 'graded', company: cartEntry.company, grade: cartEntry.grade, special: cartEntry.special || 'standard' } : undefined
  const selectedQuote = condition ? selected?.key === cartEntry.variant_key ? cartEntry.price_quote : null : selected ? selected.price_quote : details.price_quote
  const entry = { card: details, ...selected }
  return <>
    <Modal isOpen title={card.name} onClose={onClose} size="lg" isObscured={zoom}>
      <div {...swipe} className="space-y-4 p-4 sm:p-5">
        <DetailNavigation navigation={navigation} />
        <button type="button" data-card-swipe-surface className="mx-auto block cursor-zoom-in" aria-label={`Enlarge ${card.name} image`} onClick={() => setZoom(true)}><LoadingImage src={resolveChecklistImageUrl(entry)} alt={card.name} className="h-48 max-w-full rounded object-contain" /></button>
        {selected && <label className="block text-xs text-text-secondary">Card variant<select className="select mt-1 w-full" value={selected.key} onChange={event => setVariant(event.target.value)}>{variants.map(item => <option key={item.key} value={item.key}>{item.name}</option>)}</select></label>}
        <CardSummary card={details} variants={selected ? [selected] : []} price={<PriceValue className="card-price-highlight" quote={selectedQuote} />} />
        {condition && <p className="text-xs font-semibold text-yellow">{condition.company} {Number(condition.grade)}{condition.special !== 'standard' ? ` ${condition.special}` : ''}</p>}
        {!details.is_custom && !selected?.is_custom && <CartAddButton card={details} variantKey={selected?.key} condition={condition} />}
        {isFetching && <LoadingIndicator compact label="Loading full card information" />}
        {isError && <p role="alert" className="text-brand-red">Full card information could not be loaded.</p>}
        <CardInformation card={details} />
      </div>
    </Modal>
    {zoom && <ImageZoomOverlay navigation={navigation} src={resolveChecklistImageUrl(entry, 'large')} alt={card.name} onClose={() => setZoom(false)} caption={<PriceValue quote={selectedQuote} />} />}
  </>
}
