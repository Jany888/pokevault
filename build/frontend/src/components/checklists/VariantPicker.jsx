import LoadingImage from '../ui/LoadingImage'
import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Eye, EyeOff, Library, Plus, Tags, ZoomIn, Pencil } from 'lucide-react'
import toast from 'react-hot-toast'
import Modal from '../ui/Modal'
import SelectionButton from '../ui/SelectionButton'
import LoadingIndicator from '../ui/LoadingIndicator'
import OwnershipButton from '../ui/OwnershipButton'
import QuantityInput from '../ui/QuantityInput'
import { addChecklistCards, createChecklistVariant, getApiErrorMessage, getChecklistCard, getChecklistLists, saveChecklistEntry } from '../../api/client'
import { resolveCardImageUrl, resolveChecklistImageUrl } from '../../utils/imageUrl'
import { invalidateChecklistState } from '../../utils/queryInvalidation'
import ImageOverrideEditor from './ImageOverrideEditor'
import ReplaceImageButton from '../card-system/ReplaceImageButton'
import PriceValue from '../PriceValue'
import VariantPriceEditor from './VariantPriceEditor'
import CardPrice from '../CardPrice'
import { useSettings } from '../../contexts/SettingsContext'
import CardInformation from '../CardInformation'
import ImageZoomOverlay from '../ImageZoomOverlay'
import { useImagePreview } from '../../hooks/useImagePreview'
import CardSummary, { VariantTags } from '../card-system/CardSummary'
import AvailabilityHint from '../card-system/AvailabilityHint'
import DetailNavigation from '../card-system/DetailNavigation'
import { useDetailSwipe } from '../../hooks/useDetailSwipe'
import { useScopedDraft } from '../../hooks/useScopedDraft'

export default function VariantPicker({ card, listId, collection = false, onClose, onAdded, navigation, initialVariantKey, variantsOnly = false, onShowDetails, isObscured = false, tradeBinder }) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { currency, settings } = useSettings()
  const [target, setTarget] = useState('')
  const activeListId = listId || (target ? Number(target) : null)
  const scope = `${card.id}:${activeListId || ''}`
  const [choices, setChoices] = useScopedDraft(scope, {})
  const [showCustom, setShowCustom] = useScopedDraft(scope, false)
  const [customName, setCustomName] = useScopedDraft(scope, '')
  const [customPrice, setCustomPrice] = useScopedDraft(scope, '')
  const [editingPrice, setEditingPrice] = useState(null)
  const [editingImage, setEditingImage] = useState(null)
  const { preview, showPreview, closePreview } = useImagePreview()
  const { data: lists = [] } = useQuery({
    queryKey: ['checklists', 'list-targets'], queryFn: () => getChecklistLists(), enabled: !listId,
  })
  const { data, isLoading, isError } = useQuery({
    queryKey: ['checklists', 'card-options', card.id, activeListId, currency, settings.fx_rate_type, settings.cross_language_price_fallback],
    queryFn: () => getChecklistCard(card.id, { list_id: activeListId || undefined }),
  })
  const trade = tradeBinder ?? data?.is_trade_binder ?? lists.find(item => item.id === activeListId)?.is_trade_binder ?? false
  useEffect(() => {
    if (!data) return
    setChoices(previous => Object.fromEntries(data.variants.map(variant => {
      const old = previous[variant.key]
      if (trade) {
        const quantity = old?.owned_quantity || old?.required_quantity || variant.owned_quantity || variant.required_quantity || 1
        return [variant.key, { include: old?.include ?? variant.included, required_quantity: quantity, owned_quantity: quantity }]
      }
      return [variant.key, old || {
        include: variant.included,
        required_quantity: variant.required_quantity || 1,
        owned_quantity: variant.owned_quantity || 0,
      }]
    })))
  }, [data, trade])
  const updateChoice = (key, updates) => setChoices(previous => ({
    ...previous, [key]: { ...previous[key], ...updates },
  }))
  const addMutation = useMutation({
    mutationFn: () => addChecklistCards(activeListId, {
      card_ids: [card.id],
      variants: (data?.variants || []).filter(variant => !variant.included && choices[variant.key]?.include)
        .map(variant => ({ key: variant.key, required_quantity: choices[variant.key].required_quantity, owned_quantity: trade ? choices[variant.key].required_quantity : choices[variant.key].owned_quantity })),
    }),
    onSuccess: async result => {
      toast.success(`${result.added} variant${result.added === 1 ? '' : 's'} added`)
      await onAdded?.(result)
      onClose()
      await invalidateChecklistState(queryClient)
    },
    onError: error => toast.error(getApiErrorMessage(error)),
  })
  const customMutation = useMutation({
    mutationFn: () => createChecklistVariant({
      card_id: card.id, name: customName.trim(),
      price_override: customPrice === '' ? null : Number(customPrice),
    }),
    onSuccess: async variant => {
      setChoices(previous => ({ ...previous, [variant.key]: { include: true, required_quantity: 1, owned_quantity: 0 } }))
      setCustomName('')
      setCustomPrice('')
      setShowCustom(false)
      await invalidateChecklistState(queryClient)
      toast.success('Custom variant created')
    },
    onError: error => toast.error(getApiErrorMessage(error)),
  })
  const visibilityMutation = useMutation({
    mutationFn: variant => saveChecklistEntry(activeListId, variant.entry_id, { is_hidden: !variant.is_hidden }),
    onSuccess: async (_result, variant) => {
      await invalidateChecklistState(queryClient)
      toast.success(variant.is_hidden ? 'Card restored to collection' : 'Card hidden from collection')
    },
    onError: error => toast.error(getApiErrorMessage(error)),
  })
  const selected = (data?.variants || []).filter(variant => !variant.included && choices[variant.key]?.include)
  const details = { ...card, ...data }
  const activeVariant = (data?.variants || card.variants || []).find(variant => variant.key === initialVariantKey)
  const imageEntry = { card: details, ...activeVariant }
  const detailNavigation = navigation && { ...navigation, busy: navigation.busy || isLoading || addMutation.isPending || customMutation.isPending || visibilityMutation.isPending }
  const swipe = useDetailSwipe(detailNavigation, !editingImage && !editingPrice && !preview)
  const openPreview = value => showPreview({ ...value, originCardId: card.id, originVariantKey: initialVariantKey, originIndex: navigation?.index })
  const displayPreview = preview && navigation && (preview.originIndex !== navigation.index || preview.originCardId !== card.id || preview.originVariantKey !== initialVariantKey)
    ? { src: activeVariant ? resolveChecklistImageUrl(imageEntry, 'large') : resolveCardImageUrl(details, 'large'), alt: card.name, card: details, variant: activeVariant } : preview
  const allowSurplus = collection || data?.list_type === 'binder' || lists.find(item => item.id === activeListId)?.type === 'binder'

  return (
    <><Modal isOpen title={variantsOnly ? `Choose ${card.name} variants` : card.name} onClose={onClose} size={variantsOnly ? 'md' : 'lg'} isObscured={isObscured || Boolean(editingImage || editingPrice || preview)}>
      <div {...swipe} className="variant-picker min-w-0 space-y-5 p-3 sm:p-5">
        <DetailNavigation navigation={detailNavigation} />
        {!listId && <div className="flex flex-wrap gap-3">
          <select className="select w-full" aria-label="Target Binder or Deck" value={target}
            onChange={event => { setChoices({}); setTarget(event.target.value) }}>
            <option value="">Select Binder or Deck</option>
            {lists.map(item => <option key={item.id} value={item.id}>{item.type === 'deck' ? 'Deck' : item.type === 'collection' ? 'Collection' : 'Binder'}: {item.name}</option>)}
          </select>
          {(data?.set_ref?.id || card.set_ref?.id) && <button type="button" className="btn-ghost" onClick={() => {
            navigate(`/collection/${encodeURIComponent(data?.set_ref?.id || card.set_ref.id)}`)
            onClose()
          }}><Library size={16} /> Official Collection</button>}
        </div>}
        {variantsOnly && <button type="button" className="text-left text-sm font-bold text-text-primary hover:underline" onClick={onShowDetails} aria-label={`View ${card.name} card information`}>{card.name}</button>}
        {!variantsOnly && <div className="grid grid-cols-[6rem_minmax(0,1fr)] items-start gap-3 sm:grid-cols-[9rem_minmax(0,1fr)] sm:gap-4">
          <button type="button" data-card-swipe-surface className="relative shrink-0 cursor-zoom-in rounded-md" aria-label={`Enlarge ${card.name} image`}
            onClick={() => openPreview({ src: activeVariant ? resolveChecklistImageUrl(imageEntry, 'large') : resolveCardImageUrl(details, 'large'), alt: card.name, card: details })}>
            <LoadingImage src={activeVariant ? resolveChecklistImageUrl(imageEntry) : resolveCardImageUrl(details)} alt={card.name} className="aspect-[2.5/3.5] w-full rounded-md object-contain" />
            <ZoomIn size={14} className="absolute bottom-1 right-1 rounded bg-bg/80 text-text-primary" aria-hidden="true" />
          </button>
          <div className="card-summary-container min-w-0 text-sm">
            <CardSummary card={details} detail={card.rarity} price={<CardPrice card={details} className="card-price-highlight" />} />
            <div className="mt-2 flex justify-end"><ReplaceImageButton label="Replace default card image"
              onClick={() => setEditingImage({ card: data || card, hasOverride: (data || card).has_image_override })} /></div>
          </div>
        </div>}
        {!variantsOnly && <CardInformation card={details} />}
        {collection && <p className="rounded-lg border border-border bg-bg-elevated/30 p-3 text-xs text-text-secondary">Hide a variant to remove it from normal collection views and completion. Its owned copies and images stay saved. Use Hidden cards to find and restore it.</p>}
        {isLoading && <LoadingIndicator label="Loading variants" />}
        {isError && <p role="alert" className="text-brand-red">Could not load variants.</p>}
        {!isLoading && !isError && data?.variants.length === 0 && <p className="text-sm text-text-muted">No confirmed variants.</p>}
        <div className="space-y-3">
          {(data?.variants || []).map(variant => {
            const choice = choices[variant.key] || { include: false, required_quantity: 1, owned_quantity: 0 }
            return (
              <div key={variant.key} role="group" aria-label={`${variant.name} variant`} className="min-w-0 space-y-3 rounded-xl border border-border bg-bg-card p-3">
                <div className="grid grid-cols-[3rem_minmax(0,1fr)] items-start gap-3">
                  <button type="button" className="relative shrink-0 cursor-zoom-in rounded" aria-label={`Enlarge ${card.name} ${variant.name} image`}
                    onClick={() => openPreview({ src: resolveChecklistImageUrl({ image_url: variant.image_url, card: details }, 'large'), alt: `${card.name} ${variant.name}`, variant })}>
                    <LoadingImage src={variant.image_url || resolveCardImageUrl(details)} alt={`${card.name} ${variant.name}`} className="h-16 w-12 rounded object-contain" />
                    <ZoomIn size={12} className="absolute bottom-0 right-0 rounded bg-bg/80 text-text-primary" aria-hidden="true" />
                  </button>
                  <div className="min-w-0 space-y-2">
                    <div className="flex min-h-11 min-w-0 flex-wrap items-center gap-2 text-sm font-semibold">
                      <SelectionButton selected={variant.included || choice.include} disabled={variant.included || !activeListId || addMutation.isPending}
                        onClick={() => updateChoice(variant.key, { include: !choice.include })}
                        label={`Include ${variant.name}`}>{variant.included ? 'Included' : choice.include ? 'Selected' : 'Select'}</SelectionButton>
                      <VariantTags variants={[variant]} />
                    </div>
                    <AvailabilityHint sources={variant.availability} shopSources={variant.shop_availability} cardName={`${card.name} ${variant.name}`} />
                    <div className="flex flex-wrap items-center gap-2"><PriceValue amount={variant.price} quote={variant.price_quote} currency={variant.currency} className="card-price-highlight" />
                      {!variant.is_custom && variant.variant_id && <button type="button" className="btn-ghost min-h-9 min-w-9 p-2" aria-label={`Edit ${variant.name} price`} title="Set manual price or restore fetched price" onClick={() => setEditingPrice(variant)}><Pencil size={14} /></button>}
                    </div>
                  </div>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2">
                  {variant.included ? <span className="text-xs text-text-secondary">{collection && variant.is_hidden ? 'Hidden from collection' : 'Included'}</span> : !collection && !trade && <OwnershipButton compact
                    ownedQuantity={choice.owned_quantity} requiredQuantity={choice.required_quantity}
                    disabled={!choice.include || !activeListId || addMutation.isPending} label={`Already own ${variant.name}`}
                    onChange={quantity => updateChoice(variant.key, { owned_quantity: quantity })} />}
                  <ReplaceImageButton className="ml-auto" label={`Replace ${variant.name} image`}
                    onClick={() => setEditingImage({ card: data || card, variantKey: variant.key, variantName: variant.name, imageUrl: variant.image_url, hasOverride: variant.has_image_override })} />
                  {collection && variant.included && variant.entry_id && <button type="button" className="btn-ghost w-full px-3 py-2 text-xs sm:w-auto"
                    aria-label={`${variant.is_hidden ? 'Restore' : 'Hide'} ${variant.name} card ${variant.is_hidden ? 'in' : 'from'} collection`}
                    disabled={visibilityMutation.isPending || addMutation.isPending} onClick={() => visibilityMutation.mutate(variant)}>
                    {variant.is_hidden ? <Eye size={16} /> : <EyeOff size={16} />} {variant.is_hidden ? 'Restore card' : 'Hide card'}
                  </button>}
                </div>
                {choice.include && !variant.included && activeListId && (
                  <div className={`variant-picker-quantities ${collection || trade ? '' : 'grid grid-cols-1 gap-3 min-[420px]:grid-cols-2'}`}>
                    {!collection && !trade && <div className="min-w-0 space-y-1 text-xs text-text-muted"><p>Copies</p>
                      <QuantityInput min={1} max={99} value={choice.required_quantity} label="Copies" disabled={addMutation.isPending}
                        onChange={required => {
                          updateChoice(variant.key, { required_quantity: required, owned_quantity: allowSurplus ? choice.owned_quantity : Math.min(choice.owned_quantity, required) })
                        }} />
                    </div>}
                    <div className="min-w-0 space-y-1 text-xs text-text-muted"><p>{trade ? 'Copies owned' : 'Owned copies'}</p>
                      <QuantityInput min={trade ? 1 : 0} max={trade || allowSurplus ? 99 : choice.required_quantity} value={choice.owned_quantity} label="Owned copies" disabled={addMutation.isPending}
                        onChange={quantity => updateChoice(variant.key, trade ? { owned_quantity: quantity, required_quantity: quantity } : { owned_quantity: quantity })} />
                    </div>
                  </div>
                )}
              </div>
            )
          })}
        </div>
        <button type="button" className="btn-ghost" onClick={() => setShowCustom(value => !value)}>
          <Tags size={16} /> Custom variant
        </button>
        {showCustom && (
          <form className="space-y-3 border-t border-border pt-4" onSubmit={event => { event.preventDefault(); customMutation.mutate() }}>
            <label className="block text-xs text-text-muted">Variant name
              <input className="input mt-1 w-full" maxLength={100} value={customName} required onChange={event => setCustomName(event.target.value)} />
            </label>
            <label className="block text-xs text-text-muted">Unit price (EUR, optional)
              <input className="input mt-1 w-full" type="number" min="0" step="0.01" value={customPrice} onChange={event => setCustomPrice(event.target.value)} />
            </label>
            <button type="submit" className="btn-primary" disabled={!customName.trim() || customMutation.isPending}>
              <Plus size={16} /> Create Custom Variant
            </button>
          </form>
        )}
        {activeListId && <button type="button" className="btn-primary w-full" disabled={!selected.length || addMutation.isPending}
          onClick={() => addMutation.mutate()}><Plus size={16} /> Add Selected Variants</button>}
        {activeListId && onAdded && !selected.length && data?.variants.some(variant => variant.included) && <button type="button" className="btn-ghost w-full" disabled={addMutation.isPending}
          onClick={() => addMutation.mutate()}><Library size={16} /> Confirm Existing Entries</button>}
      </div>
    </Modal>{editingPrice && <VariantPriceEditor variant={editingPrice} onClose={() => setEditingPrice(null)} />}{editingImage && <ImageOverrideEditor {...editingImage} onClose={() => setEditingImage(null)} />}
      {displayPreview && <ImageZoomOverlay navigation={detailNavigation} src={displayPreview.src} alt={displayPreview.alt} onClose={closePreview}
        caption={displayPreview.variant ? <PriceValue amount={displayPreview.variant.price} quote={displayPreview.variant.price_quote} currency={displayPreview.variant.currency} /> : <CardPrice card={displayPreview.card} />} />}
    </>
  )
}
