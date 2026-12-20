'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { createService, updateService, setServiceActive } from '@/app/actions/services'
import { priceLabel, priceBasis } from '@/lib/catalogue'
import type { Service } from './page'

const PRICING = [
  { value: 'fixed', label: 'One-off price' },
  { value: 'subscription', label: 'Monthly' },
  { value: 'yearly', label: 'Yearly' },
  { value: 'hourly', label: 'Hourly' },
]

const BASIS = [
  { value: 'set', label: 'Set price' },
  { value: 'from', label: 'Starting price ("from")' },
  { value: 'per_client', label: 'Set per client' },
]

// Which price field each pricing type uses, and what to call it.
const PRICE_FIELD: Record<string, { name: 'fixed_price' | 'monthly_fee' | 'yearly_fee' | 'hourly_rate'; placeholder: string }> = {
  fixed: { name: 'fixed_price', placeholder: 'Price ex GST ($)' },
  subscription: { name: 'monthly_fee', placeholder: 'Monthly fee ex GST ($)' },
  yearly: { name: 'yearly_fee', placeholder: 'Yearly fee ex GST ($)' },
  hourly: { name: 'hourly_rate', placeholder: 'Hourly rate ex GST ($)' },
}

export default function ServicesManager({ services }: { services: Service[] }) {
  const [adding, setAdding] = useState(false)
  const active = services.filter(s => s.is_active)
  const inactive = services.filter(s => !s.is_active)
  const uncoded = active.filter(s => !s.item_code).length

  return (
    <>
      <div className="flex items-center justify-between gap-4 mb-4">
        <p className="text-xs text-gray-500">
          {uncoded > 0
            ? `${uncoded} active ${uncoded === 1 ? 'service has' : 'services have'} no item code yet. A service without a code is invoiced as a plain line, with no item in Xero.`
            : 'Every active service has an item code.'}
        </p>
        <button onClick={() => setAdding(a => !a)} className="bg-[#E8611A] hover:bg-[#d45516] text-white text-sm font-semibold px-4 py-2 rounded-lg transition shrink-0">
          {adding ? 'Cancel' : '+ New service'}
        </button>
      </div>

      {adding && (
        <div className="bg-white rounded-xl border border-[#E8611A] p-5 mb-6">
          <h2 className="font-semibold text-gray-900 mb-3">New service</h2>
          <ServiceForm onDone={() => setAdding(false)} />
        </div>
      )}

      <div className="bg-white rounded-xl border border-gray-200 p-6">
        {active.length === 0 && inactive.length === 0 ? (
          <p className="text-sm text-gray-400">No services yet — add your first one.</p>
        ) : (
          <div className="divide-y divide-gray-100">
            {active.map(s => <ServiceRow key={s.id} service={s} />)}
            {inactive.length > 0 && (
              <div className="pt-4 mt-2">
                <div className="text-xs uppercase tracking-wide text-gray-400 mb-2">Inactive</div>
                {inactive.map(s => <ServiceRow key={s.id} service={s} />)}
              </div>
            )}
          </div>
        )}
      </div>
    </>
  )
}

function ServiceRow({ service }: { service: Service }) {
  const router = useRouter()
  const [isPending, startTransition] = useTransition()
  const [editing, setEditing] = useState(false)

  if (editing) {
    return (
      <div className="py-3">
        <ServiceForm service={service} onDone={() => setEditing(false)} />
      </div>
    )
  }

  return (
    <div className={`flex items-center gap-3 py-3 ${service.is_active ? '' : 'opacity-60'}`}>
      <span
        className={`font-mono text-xs w-24 shrink-0 truncate ${service.item_code ? 'text-gray-600' : 'text-amber-600'}`}
        title={service.item_code ? 'Item code, shared with Xero' : 'No item code yet'}
      >
        {service.item_code ?? 'no code'}
      </span>
      <div className="flex-1 min-w-0">
        <div className="text-sm font-medium text-gray-900">{service.name}</div>
        {service.description && <div className="text-xs text-gray-400 truncate">{service.description}</div>}
      </div>
      <span className="text-sm text-gray-700 shrink-0">{priceLabel(service)}</span>
      <button onClick={() => setEditing(true)} className="text-xs text-gray-500 hover:text-gray-800 shrink-0">Edit</button>
      <button
        onClick={() => startTransition(async () => { await setServiceActive(service.id, !service.is_active); router.refresh() })}
        disabled={isPending}
        className="text-xs text-gray-400 hover:text-gray-700 shrink-0 disabled:opacity-50"
      >
        {service.is_active ? 'Deactivate' : 'Reactivate'}
      </button>
    </div>
  )
}

function ServiceForm({ service, onDone }: { service?: Service; onDone: () => void }) {
  const router = useRouter()
  const [isPending, startTransition] = useTransition()
  const [pricing, setPricing] = useState(service?.pricing_type ?? 'fixed')
  const [basis, setBasis] = useState<string>(service ? priceBasis(service) : 'set')
  const [error, setError] = useState<string | null>(null)

  function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault()
    setError(null)
    const fd = new FormData(e.currentTarget)
    startTransition(async () => {
      const res = service ? await updateService(service.id, fd) : await createService(fd)
      if (res.error) { setError(res.error); return }
      onDone()
      router.refresh()
    })
  }

  const field = PRICE_FIELD[pricing]

  return (
    <form onSubmit={submit} className="space-y-2">
      <div className="flex flex-wrap gap-2">
        <input name="name" defaultValue={service?.name ?? ''} placeholder="Service name" className="input text-sm flex-1 min-w-64" />
        <input
          name="item_code"
          defaultValue={service?.item_code ?? ''}
          placeholder="Item code (e.g. WCPS)"
          maxLength={30}
          autoCapitalize="characters"
          spellCheck={false}
          className="input text-sm w-48 font-mono uppercase placeholder:normal-case placeholder:font-sans"
          title="The same code as the item in Xero. Letters, digits and dashes."
        />
      </div>
      <input name="description" defaultValue={service?.description ?? ''} placeholder="Description (optional)" className="input text-sm w-full" />
      <div className="flex flex-wrap gap-2">
        <select name="pricing_type" value={pricing} onChange={e => setPricing(e.target.value)} className="input text-sm w-40" title="How it is billed">
          {PRICING.map(p => <option key={p.value} value={p.value}>{p.label}</option>)}
        </select>
        <select name="price_basis" value={basis} onChange={e => setBasis(e.target.value)} className="input text-sm w-52" title="How the price is set">
          {BASIS.map(b => <option key={b.value} value={b.value}>{b.label}</option>)}
        </select>
        {basis !== 'per_client' && field && (
          <input
            key={field.name}
            name={field.name}
            type="number" step="0.01" min="0"
            defaultValue={service?.[field.name] ?? ''}
            placeholder={field.placeholder}
            className="input text-sm w-48"
          />
        )}
        <input name="sort_order" type="number" step="1" defaultValue={service?.sort_order ?? 0} placeholder="Sort" className="input text-sm w-20" title="Sort order" />
      </div>
      <p className="text-xs text-gray-400">
        Prices are ex GST. {basis === 'per_client'
          ? 'No price is held here: the amount is set on each client’s quote or recurring charge.'
          : basis === 'from'
            ? 'This is a starting price. The actual amount is set on each client’s quote or recurring charge.'
            : 'Changing this price does not change what existing clients are charged.'}
      </p>
      {error && <p className="text-xs text-red-600">{error}</p>}
      <div className="flex items-center gap-2">
        <button type="submit" disabled={isPending} className="bg-[#E8611A] hover:bg-[#d45516] text-white text-xs font-semibold px-4 py-2 rounded-lg transition disabled:opacity-50">
          {isPending ? 'Saving…' : (service ? 'Save changes' : 'Add service')}
        </button>
        <button type="button" onClick={onDone} className="text-xs text-gray-500 hover:text-gray-700">Cancel</button>
      </div>
    </form>
  )
}
