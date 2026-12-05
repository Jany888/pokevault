import SetReleaseDate from './SetReleaseDate'
import PriceChartingGuide from './PriceChartingGuide'

function valueText(value) {
  if (Array.isArray(value)) return value.map(valueText).filter(Boolean).join(' · ')
  if (value && typeof value === 'object') return Object.entries(value).map(([key, item]) => `${key}: ${valueText(item)}`).join(' · ')
  return value == null ? '' : String(value)
}

function Rules({ title, items }) {
  const rows = (Array.isArray(items) ? items : items ? [items] : []).filter(item => item != null)
  if (!rows.length) return null
  return <section className="space-y-2">
    <h3 className="text-sm font-bold">{title}</h3>
    {rows.map((row, index) => <div key={index} className="space-y-1 rounded-lg border border-border p-3 text-xs text-text-secondary">
      {typeof row === 'string' ? <p>{row}</p> : <>
        {row.name && <p className="font-semibold text-text-primary">{row.name}</p>}
        {Object.entries(row).filter(([key, value]) => key !== 'name' && value != null && valueText(value)).map(([key, value]) =>
          <p key={key} className="whitespace-pre-wrap break-words"><span className="font-semibold capitalize">{key.replace(/([A-Z])/g, ' $1').replaceAll('_', ' ')}: </span>{valueText(value)}</p>)}
      </>}
    </div>)}
  </section>
}

export default function CardInformation({ card, showGradedPrices = false, gradedVariant = '', gradedCondition = 'PSA 10' }) {
  const checkedValue = ['PriceCharting', 'TCGCollector'].includes(card.pricing_provider) ? card.price_quote?.price_checked_at : card.last_price_sync_success_at
  const checkedDate = checkedValue ? new Date(/(?:Z|[+-]\d{2}:\d{2})$/i.test(checkedValue) ? checkedValue : `${checkedValue}Z`) : null
  const details = [
    ['Set', card.set_ref?.name || card.set_id || 'Unknown'],
    ['Series', card.set_ref?.series], ['Set code', card.set_ref?.abbreviation],
    ['Card number', card.number == null ? 'Unknown' : `#${card.number}`],
    ['Printed set size', card.set_ref?.printed_total || null], ['Set size including extras', card.set_ref?.total || null],
    ['Language', card.lang?.toUpperCase()], ['Rarity', card.rarity], ['Category', card.supertype],
    ['Subtypes', card.subtypes], ['Types', card.types], ['HP', card.hp], ['Artist', card.artist],
    ['Stage', card.stage], ['Evolves from', card.evolve_from], ['Suffix', card.suffix],
    ['Trainer type', card.trainer_type], ['Energy type', card.energy_type], ['Regulation mark', card.regulation_mark],
    ['Retreat cost', card.retreat], ['National Pokédex', card.dex_ids],
    ['Metadata language', card.data_source_lang?.toUpperCase()], ['Artwork language', card.image_source_lang?.toUpperCase()],
  ].filter(([, value]) => value != null && valueText(value))
  return <section aria-label="Card information" className="space-y-4 border-t border-border pt-4">
    <h2 className="text-sm font-bold">Card information</h2>
    {showGradedPrices && !card.is_custom && card.id && <PriceChartingGuide key={`${card.id}:${gradedVariant}:${gradedCondition}`} card={card} initialVariant={gradedVariant} initialCondition={gradedCondition} />}
    <dl className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-3">
      {details.map(([label, value]) => <div key={label} className="min-w-0">
        <dt className="text-text-muted">{label}</dt><dd className="mt-1 whitespace-pre-wrap break-words text-text-primary">{valueText(value)}</dd>
      </div>)}
      <div><dt className="text-text-muted">Set release date</dt><dd className="mt-1"><SetReleaseDate card={card} className="text-xs" /></dd></div>
      {checkedDate && Number.isFinite(checkedDate.getTime()) && <div><dt className="text-text-muted">Price last checked</dt><dd className="mt-1 text-text-primary"><time dateTime={checkedDate.toISOString()}>{new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short' }).format(checkedDate)}</time></dd></div>}
    </dl>
    {card.card_effect && <section className="text-xs"><h3 className="mb-1 font-bold">Card effect</h3><p className="whitespace-pre-wrap break-words text-text-secondary">{card.card_effect}</p></section>}
    <Rules title="Abilities" items={card.abilities} />
    <Rules title="Attacks" items={card.attacks} />
    <Rules title="Weaknesses" items={card.weaknesses} />
    <Rules title="Resistances" items={card.resistances} />
  </section>
}
