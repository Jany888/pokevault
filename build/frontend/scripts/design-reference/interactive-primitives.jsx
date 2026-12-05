import React, { useState } from 'react'
import QuantityInput from '../../src/components/ui/QuantityInput'
import SelectionButton from '../../src/components/ui/SelectionButton'
import OwnershipButton from '../../src/components/ui/OwnershipButton'
import Checkbox from '../../src/components/ui/Checkbox'
import SearchableSelect from '../../src/components/ui/SearchableSelect'
import Pagination from '../../src/components/ui/Pagination'
import HelpTooltip from '../../src/components/ui/HelpTooltip'
import CardDisplay from '../../src/components/card-system/CardDisplay'
import Card from '../../src/components/ui/Card'
import CardSummary from '../../src/components/card-system/CardSummary'
import { card, art, notifyDemo } from './demo-data.mjs'

export const interactivePrimitiveIds = ['DS-BTN-PRIMARY', 'DS-BTN-SECONDARY', 'DS-BTN-SELECTION', 'DS-BTN-OWNERSHIP', 'DS-INPUT-TEXT', 'DS-INPUT-QUANTITY', 'DS-INPUT-CHECKBOX', 'DS-INPUT-SELECT', 'DS-HELP-TOOLTIP', 'DS-NAV-PAGINATION', 'DS-NAV-TABS', 'DS-CARD-GRID', 'DS-PATTERN-FILTERS', 'DS-VIEW-CART', 'DS-PATTERN-MODAL']
export function InteractivePrimitive({ id, role }) {
  const [quantity, setQuantity] = useState(2), [owned, setOwned] = useState(1), [selected, setSelected] = useState(false), [checked, setChecked] = useState(true), [value, setValue] = useState('en'), [page, setPage] = useState(2), [tab, setTab] = useState('Overview'), [saved, setSaved] = useState(false), [text, setText] = useState('')
  const row = children => <div className="flex flex-wrap items-center gap-3">{children}</div>
  switch (id) {
    case 'DS-BTN-PRIMARY': return row(<><button className="btn-primary" onClick={() => setSaved(!saved)}>{saved ? 'Saved in demo ✓' : 'Save changes'}</button><button className="btn-primary-sm" onClick={() => notifyDemo('Add action previewed')}>Add card</button><button className="btn-primary" disabled>Saving…</button></>)
    case 'DS-BTN-SECONDARY': return row(<><button className="btn-secondary" onClick={() => notifyDemo('Cancelled in preview')}>Cancel</button><button className="btn-secondary-sm" onClick={() => notifyDemo('Export is disabled in this preview')}>Export</button><button className="btn-ghost" onClick={() => setSelected(!selected)}>{selected ? 'Details selected ✓' : 'View details →'}</button></>)
    case 'DS-BTN-SELECTION': return row(<><SelectionButton label="Select" selected={selected} onClick={() => setSelected(!selected)} /><SelectionButton label="Partial" mixed={!selected} selected={selected} onClick={() => setSelected(!selected)} /><SelectionButton label="Selected" selected={!selected} onClick={() => setSelected(!selected)} /></>)
    case 'DS-BTN-OWNERSHIP': return row(<>{[0, 1, 3].map((initial, index) => <OwnershipButton key={index} label={`Ownership ${initial} of 3`} ownedQuantity={index === 0 ? selected ? 3 : 0 : index === 1 ? owned : selected ? 0 : 3} requiredQuantity={3} onChange={index === 1 ? setOwned : () => setSelected(!selected)} disabled={role === 'guest'} />)}</>)
    case 'DS-INPUT-QUANTITY': return row(<><QuantityInput value={quantity} min={0} max={99} label="Demo quantity" onChange={setQuantity} disabled={role === 'guest'} /><QuantityInput value={quantity} size="sm" label="Small quantity" onChange={setQuantity} disabled={role === 'guest'} /></>)
    case 'DS-INPUT-CHECKBOX': return row(<><Checkbox aria-label="Unchecked example" checked={!checked} onChange={() => setChecked(!checked)} /><Checkbox aria-label="Checked example" checked={checked} onChange={() => setChecked(!checked)} /><Checkbox disabled aria-label="Disabled checkbox" /></>)
    case 'DS-INPUT-SELECT': return <SearchableSelect label="Card language" value={value} options={[{ value: 'en', label: 'English' }, { value: 'ja', label: 'Japanese' }]} onChange={setValue} />
    case 'DS-NAV-PAGINATION': return <Pagination page={page} pages={12} label="Demo cards" onChange={setPage} />
    case 'DS-NAV-TABS': return <nav className="flex gap-4 border-b border-border">{['Overview', 'Cards', 'History'].map(label => <button key={label} className={tab === label ? 'border-b-2 border-brand-red py-3 text-brand-red' : 'py-3 text-text-secondary'} onClick={() => setTab(label)}>{label}</button>)}</nav>
    case 'DS-HELP-TOOLTIP': return row(<>Collection value <HelpTooltip label="About collection value">Prices use the selected currency.</HelpTooltip></>)
    case 'DS-CARD-GRID': return <div className="mx-auto w-44"><CardDisplay card={card} image={art} alt="Demo card artwork" selected={selected} onSelect={() => setSelected(!selected)} /></div>
    case 'DS-VIEW-CART': return <div className="space-y-3"><h3 className="font-bold">Shopping cart</h3><Card variant="solid"><CardSummary card={card} price="€12.50" /><div className="mt-3"><QuantityInput value={quantity} min={1} label="Cart demo quantity" onChange={setQuantity} /></div></Card><div className="flex justify-between text-sm"><b>Total</b><b className="text-green">€{(quantity * 12.5).toFixed(2)}</b></div><button className="btn-primary w-full" onClick={() => setSaved(!saved)}>{saved ? 'Reviewed in preview ✓' : role === 'admin' ? 'Record purchase' : 'Review cart'}</button></div>
    case 'DS-PATTERN-MODAL': return selected ? <button className="btn-secondary" onClick={() => setSelected(false)}>Reopen content preview</button> : <Card variant="solid"><h3 className="text-lg font-bold">Card details</h3><p className="my-3 text-sm text-text-secondary">Content-only composition. Use Card windows for the real modal/sheet behavior.</p><div className="flex justify-end gap-2"><button className="btn-secondary" onClick={() => setSelected(true)}>Close</button>{role === 'admin' && <button className="btn-primary" onClick={() => setSaved(!saved)}>{saved ? 'Saved in preview ✓' : 'Save changes'}</button>}</div></Card>
    default: return <div className="space-y-3"><input className="input w-full" value={text} onChange={event => setText(event.target.value)} placeholder="Search or enter a name…" aria-label="Demo text field" /><select className="select w-full" value={value} onChange={event => setValue(event.target.value)} aria-label="Demo selection"><option value="en">English</option><option value="ja">Japanese</option></select><button className="btn-secondary" onClick={() => { setText(''); setValue('en') }}>Reset filters</button></div>
  }
}
