import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { getApiErrorMessage, setVariantPrice } from '../../api/client'
import { useSettings } from '../../contexts/SettingsContext'
import Modal from '../ui/Modal'
import LoadingIndicator from '../ui/LoadingIndicator'

export default function VariantPriceEditor({ variant, onClose }) {
  const { currency } = useSettings()
  const manual = variant.price_quote?.price_provider === 'Manual'
  const [amount, setAmount] = useState(manual ? variant.price_quote.source_amount : '')
  const [code, setCode] = useState(manual ? variant.price_quote.source_currency : currency)
  const client = useQueryClient()
  const save = useMutation({ mutationFn: value => setVariantPrice(variant.variant_id, { amount: value, currency: code }),
    onSuccess: async () => { await client.invalidateQueries(); onClose() }, onError: error => toast.error(getApiErrorMessage(error)) })
  const valid = amount !== '' && Number.isFinite(Number(amount)) && Number(amount) >= 0 && Number(amount) <= 999999999
  return <Modal isOpen title={`${variant.name} price`} size="sm" onClose={save.isPending ? undefined : onClose}>
    <form className="space-y-4 p-4" onSubmit={event => { event.preventDefault(); if (valid) save.mutate(Number(amount)) }}>
      <p className="text-xs text-text-secondary">A manual price applies to this exact card variant. Fetched prices stay saved and continue updating.</p>
      <div className="grid grid-cols-[minmax(0,1fr)_6rem] gap-2">
        <label className="text-xs">Manual price<input className="input mt-1 w-full" inputMode="decimal" type="number" min="0" max="999999999" step="0.01" value={amount} onChange={event => setAmount(event.target.value)} /></label>
        <label className="text-xs">Currency<select className="select mt-1 w-full" value={code} onChange={event => setCode(event.target.value)}>{[...new Set(['EUR', 'USD', 'JPY', currency, code])].map(item => <option key={item}>{item}</option>)}</select></label>
      </div>
      <div className="flex flex-wrap gap-2"><button className="btn-primary" disabled={!valid || save.isPending}>Save price</button><button type="button" className="btn-ghost" disabled={save.isPending || !manual} onClick={() => save.mutate(null)}>Use fetched price</button></div>
      {save.isPending && <LoadingIndicator compact label="Saving price" />}
    </form>
  </Modal>
}
