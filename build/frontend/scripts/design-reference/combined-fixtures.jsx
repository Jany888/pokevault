import React, { useState } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import CardDisplay from '../../src/components/card-system/CardDisplay'
import CardSummary, { VariantTags } from '../../src/components/card-system/CardSummary'
import LoadingImage from '../../src/components/ui/LoadingImage'
import OwnershipButton from '../../src/components/ui/OwnershipButton'
import QuantityInput from '../../src/components/ui/QuantityInput'
import AvailabilityHint from '../../src/components/card-system/AvailabilityHint'
import CartAddButton from '../../src/components/cart/CartAddButton'
import { art, card, variants, availability } from './demo-data.mjs'
import { setDemoRole } from './demo-context.mjs'

const noop = () => {}
const demoShopAvailability = [
  { offer_id: 101, shop_id: 1, shop_name: 'SpaceCardsKE', shop_slug: 'spacecardske', shop_icon: 'store', product_url: 'https://www.cardmarket.com/en/Pokemon/Products/Singles/Demo/Pikachu', variant_key: 'holo', variant_match: 'exact', quantity: 2, price: 11.5, currency: 'EUR', condition: 'NM', language: 'en', is_reverse_holo: false, is_foil: true, is_first_edition: false },
]
function ChecklistTile({ state, owned = 0, required = 1, role, sources = [], shopSources = [], variant = 'Holo' }) {
  const [ownedValue, setOwned] = useState(owned)
  const [requiredValue, setRequired] = useState(required)
  const ownership = ownedValue >= requiredValue ? 'owned' : ownedValue > 0 ? 'partial' : 'missing'
  return <article className="checklist-card card-summary-container relative flex h-full min-w-0 flex-col rounded-lg border p-2" data-ownership={ownership}>
    <button className="group relative block w-full cursor-zoom-in rounded-md" type="button" aria-label={`Enlarge demo ${variant} artwork`}><LoadingImage src={art} alt={`Pikachu ${variant} demo artwork`} className="card-grid-image" /></button>
    <CardSummary className="my-3" card={card} price={<span className="card-price-highlight">€12.50</span>} variants={[variant]} availability={sources} shopAvailability={shopSources} />
    <div className="mb-2 flex items-center gap-2 text-xs"><span className="checklist-ownership-label font-semibold">{ownership === 'owned' ? 'Owned' : ownership === 'partial' ? 'Partly owned' : 'Missing'}</span><span className="text-text-secondary">{ownedValue} / {requiredValue}</span></div>
    <div className="checklist-card-actions mt-auto border-t border-border pt-2"><CartAddButton card={card} variantKey="holo" />{role === 'admin' && <div className="mt-2 grid grid-cols-2 gap-2"><label className="text-xs text-text-secondary">Copies<QuantityInput compact value={requiredValue} min={1} label={`${state} required copies`} onChange={setRequired} /></label><label className="text-xs text-text-secondary">Owned<QuantityInput compact value={ownedValue} min={0} label={`${state} owned copies`} onChange={setOwned} /></label></div>}</div>
  </article>
}
function OwnershipGallery(role) {
  return <div className="ref-scenario-grid">{[['missing', 0, 3, 'Missing · red'], ['partial', 1, 3, 'Partly owned · orange'], ['owned', 3, 3, 'Owned · green']].map(([state, owned, required, title]) => <section key={state}><p className="ref-scenario-label">Initial state: {title}</p><ChecklistTile state={state} owned={owned} required={required} role={role} /></section>)}</div>
}
function DemoVariantRow({ variant, onSelect }) {
  const [owned, setOwned] = useState(variant.owned_quantity)
  const [selected, setSelected] = useState(false)
  return <section className="min-w-0 space-y-3 rounded-xl border border-border bg-bg-card p-3"><div className="grid grid-cols-[3rem_minmax(0,1fr)] gap-3"><LoadingImage src={art} alt={`${variant.name} thumbnail`} className="h-16 w-12 rounded object-contain" /><div><div className="mb-2 flex flex-wrap items-center gap-2"><button className="ownership-button" disabled={variant.included} aria-pressed={variant.included || selected} data-ownership={variant.included || selected ? 'owned' : 'missing'} onClick={() => { setSelected(!selected); onSelect(variant.key, !selected) }}>{variant.included ? 'Included' : selected ? 'Selected' : 'Select'}</button><VariantTags variants={[variant]} /></div><div className="flex items-center gap-2"><span className="card-price-highlight">€{variant.price.toFixed(2)}</span><AvailabilityHint sources={variant.availability} cardName={`Pikachu ${variant.name}`} /></div></div></div>{(variant.included || selected) && <div className="flex flex-wrap items-center justify-between gap-2"><OwnershipButton ownedQuantity={owned} requiredQuantity={variant.required_quantity} label={`${variant.name} ownership`} onChange={setOwned} /><QuantityInput compact value={owned} label={`${variant.name} window owned`} onChange={setOwned} /></div>}</section>
}
function SelectableComparison() {
  const [selected, setSelected] = useState(false)
  return <div className="ref-scenario-grid ref-scenario-grid-two"><section><p className="ref-scenario-label">Available to select</p><CardDisplay card={card} image={art} alt="Selectable demo card" selected={selected} onSelect={() => setSelected(!selected)} /></section><section><p className="ref-scenario-label">Unavailable · already selected</p><CardDisplay card={card} image={art} alt="Unavailable demo card" onSelect={noop} unavailableReason="Already selected" /></section></div>
}
function VariantWindow({ role, compact = false }) {
  const [choices, setChoices] = useState({})
  const choose = (key, selected) => setChoices(previous => ({ ...previous, [key]: selected }))
  return <div className="ref-window-snapshot rounded-2xl border border-border bg-bg-card"><header className="flex items-center justify-between border-b border-border px-5 py-4"><h3 className="text-base font-semibold">{compact ? 'Choose Pikachu variants' : 'Pikachu'}</h3><span className="text-text-secondary" aria-hidden="true">×</span></header><div className="space-y-4 p-4 sm:p-5">
    {!compact && <div className="grid grid-cols-[6rem_minmax(0,1fr)] items-start gap-3"><LoadingImage src={art} alt="Demo Pikachu details artwork" className="w-full rounded-md" /><CardSummary card={card} price="€12.50" variants={['Normal', 'Holo', 'Reverse Holo']} /></div>}
    {role === 'guest' ? <><label className="block text-xs text-text-secondary">Card variant<select className="select mt-1 w-full" aria-label="Guest snapshot variant"><option>Normal</option><option>Holo</option><option>Reverse Holo</option></select></label><p className="text-xs text-text-secondary">Guest card details · no ownership or variant-management controls</p><CartAddButton card={card} variantKey="normal" /></> : <>{variants.map(variant => <DemoVariantRow key={variant.key} variant={variant} onSelect={choose} />)}<button className="btn-primary w-full" disabled={!Object.values(choices).some(Boolean)} onClick={() => window.dispatchEvent(new CustomEvent('reference-demo-message', { detail: 'Selection confirmed in preview only — use Open window for the complete add flow' }))}>Add Selected Variants</button></>}
  </div></div>
}
const specifications = [
  { id: 'DS-CARD-OWNERSHIP-STATES', title: 'Checklist cards: missing, partly owned, owned', group: 'Card states', file: 'src/components/checklists/ChecklistPage.jsx', description: 'The actual checklist-card border classes: red = missing, orange = partly owned, green = owned. Ownership colors stay semantic across every theme. Admin controls disappear in guest view.', render: OwnershipGallery },
  { id: 'DS-CARD-AVAILABILITY', title: 'Missing here, available in another binder or shop', group: 'Card states', file: 'src/components/checklists/ChecklistPage.jsx', description: 'Both cards are missing in this list, so both borders stay red. The yellow ! hint means spare copies exist in your own binders; the green store icon means matching singles are in stock at a tracked shop. Availability does not automatically change ownership.', render: role => <div className="ref-scenario-grid ref-scenario-grid-two"><section><p className="ref-scenario-label">Missing · no other copies</p><ChecklistTile state="missing" role={role} /></section><section><p className="ref-scenario-label">Missing here · available in binder (!) &amp; shop</p><ChecklistTile state="missing" role={role} sources={availability} shopSources={demoShopAvailability} /></section></div> },
  { id: 'DS-CARD-UNAVAILABLE', title: 'Selectable card vs unavailable card', group: 'Card states', file: 'src/components/card-system/CardDisplay.jsx', fidelity: 'Component snapshot', description: 'The actual shared CardDisplay: a normal selectable card next to a disabled, dimmed card with its unavailable reason. This is separate from checklist ownership borders.', render: () => <SelectableComparison /> },
  { id: 'DS-WINDOW-CARD-DETAILS', title: 'Card details window: admin / guest', group: 'Card windows', file: 'src/components/checklists/VariantPicker.jsx', roleSources: { admin: 'src/components/checklists/VariantPicker.jsx', guest: 'src/components/checklists/PublicCardDetails.jsx' }, liveWindow: 'details', description: 'Open the real card-information window. Admin uses VariantPicker with card information and variants; guest uses PublicCardDetails with a variant selector and no ownership editing. The inline composition is an interactive visual overview.', render: role => <VariantWindow role={role} /> },
  { id: 'DS-WINDOW-VARIANT-PICKER', title: 'Choose variants window', group: 'Card windows', file: 'src/components/checklists/VariantPicker.jsx', roles: ['admin'], liveWindow: 'variants', description: 'Admin-only variant selection: included variants, finish tags, prices, ownership, quantities and Add Selected Variants. Open the actual React dialog to inspect the controls and select Reverse Holo; save operations are demo-only.', render: role => <VariantWindow role={role} compact /> },
  { id: 'DS-CARD-FALLBACK-STATES', title: 'Card frames: regular, data, price and artwork fallback', group: 'Card states', file: 'src/components/card-system/CardDisplay.jsx', fidelity: 'Component snapshot', description: 'These frame colors identify fallback sources, not ownership. Checklist red/green borders are shown separately in DS-CARD-OWNERSHIP-STATES.', render: () => <div className="ref-fallback-grid">{[['Regular frame', {}], ['Data fallback · purple', { data_source_lang: 'en' }], ['Price fallback · gold', { price_source_lang: 'en' }], ['Artwork fallback · blue', { image_source_lang: 'en' }]].map(([label, fallback]) => <section key={label}><p className="ref-scenario-label">{label}</p><CardDisplay card={{ ...card, ...fallback }} image={art} alt={`${label} demo card`} /></section>)}</div> },
]

export function makeCombinedFixtures() {
  return specifications.map(({ render, ...specification }) => {
    const preview = {}
    for (const role of ['admin', 'guest']) { setDemoRole(role); preview[role] = renderToStaticMarkup(render(role)) }
    return { fidelity: 'Shared-component composition', roles: ['admin', 'guest'], layout: 'wide', ...specification, preview }
  })
}

export function CombinedReference({ id, role }) {
  return specifications.find(item => item.id === id)?.render(role) || null
}
