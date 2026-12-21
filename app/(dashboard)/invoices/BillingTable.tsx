'use client'

import { useState, useTransition, Fragment } from 'react'
import { updateCompanyBillableRate, addRecurringCharge, updateRecurringCharge, toggleRecurringCharge, deleteRecurringCharge } from '@/app/actions/billing'
import { createXeroDraftInvoice, setAutoInvoice } from '@/app/actions/xero'
import { cataloguePrice, chargeCadence, isOffCataloguePrice, priceLabel, type CatalogueItem } from '@/lib/catalogue'

export interface RecurringCharge {
  id: string
  company_id: string
  description: string
  amount: number
  cadence: 'monthly' | 'yearly'
  start_date: string
  active: boolean
  service_id: string | null
}

// A catalogue item as the billing table needs it (inactive ones included, so a charge linked
// to a retired item still shows its code).
export type ChargeService = CatalogueItem & { is_active: boolean }

export interface BillingRow {
  companyId: string
  name: string
  recurring: number
  billableMinutes: number
  billableRate: number
  billableRateOverridden: boolean
  billableAmount: number
  amountToInvoice: number
  internalCost: number
  xeroLinked: boolean
  autoInvoice: boolean
}

function ordinal(n: number) {
  const s = ['th', 'st', 'nd', 'rd'], v = n % 100
  return n + (s[(v - 20) % 10] ?? s[v] ?? s[0])
}

function money(n: number) {
  return '$' + n.toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}
function hrs(mins: number) {
  return (mins / 60).toLocaleString('en-AU', { maximumFractionDigits: 2 }) + 'h'
}

interface Props {
  rows: BillingRow[]
  chargesByCompany: Record<string, RecurringCharge[]>
  services: ChargeService[]
  defaultBillableRate: number
  month: string
  autoInvoicingOn: boolean // Settings -> Automations -> Auto-invoicing
}

interface PushResult { ok: boolean; msg: string; invoiceId?: string }

export default function BillingTable({ rows, chargesByCompany, services, defaultBillableRate, month, autoInvoicingOn }: Props) {
  const serviceById = new Map(services.map(s => [s.id, s]))
  const [expanded, setExpanded] = useState<string | null>(null)
  const [isPending, startTransition] = useTransition()
  const [pushing, setPushing] = useState<string | null>(null)
  const [pushResult, setPushResult] = useState<Record<string, PushResult>>({})
  const [autoState, setAutoState] = useState<Record<string, boolean>>(
    Object.fromEntries(rows.map(r => [r.companyId, r.autoInvoice]))
  )

  function toggleAuto(companyId: string) {
    const next = !autoState[companyId]
    setAutoState(prev => ({ ...prev, [companyId]: next }))
    startTransition(async () => { await setAutoInvoice(companyId, next) })
  }

  // Billing days for a client = day-of-month of each active MONTHLY charge's start date.
  function billingDays(companyId: string): number[] {
    const days = new Set<number>()
    for (const c of chargesByCompany[companyId] ?? []) {
      if (c.active && c.cadence === 'monthly' && c.start_date) days.add(Number(c.start_date.slice(8, 10)))
    }
    return [...days].sort((a, b) => a - b)
  }

  function createDraft(companyId: string) {
    setPushing(companyId)
    setPushResult(prev => { const n = { ...prev }; delete n[companyId]; return n })
    startTransition(async () => {
      const r = await createXeroDraftInvoice(companyId, month)
      setPushing(null)
      if (r?.error) setPushResult(prev => ({ ...prev, [companyId]: { ok: false, msg: r.error! } }))
      else setPushResult(prev => ({ ...prev, [companyId]: {
        ok: true,
        msg: `Draft created${r?.total != null ? ` — ${money(r.total)} (inc GST)` : ''}.`,
        invoiceId: r?.invoiceId,
      } }))
    })
  }

  return (
    <div className="bg-white rounded-xl border border-gray-200 overflow-hidden">
      {rows.length === 0 ? (
        <div className="py-12 text-center text-gray-400 text-sm">
          No active clients, recurring charges, or billable time this month.
        </div>
      ) : (
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-gray-100 bg-gray-50 text-left">
              <th className="px-5 py-3 font-medium text-gray-500">Client</th>
              <th className="px-4 py-3 font-medium text-gray-500 text-right">Recurring</th>
              <th className="px-4 py-3 font-medium text-gray-500 text-right" title="Hours on projects set to bill hours to the client, plus single entries marked billable in the Timesheet.">Billable hours</th>
              <th className="px-4 py-3 font-medium text-gray-500 text-right" title="Billable hours at the client's hourly rate.">Billable $</th>
              <th className="px-4 py-3 font-medium text-gray-500 text-right">To invoice</th>
              <th className="px-4 py-3 font-medium text-gray-500 text-right">Internal cost</th>
              <th className="px-4 py-3 w-8"></th>
            </tr>
          </thead>
          <tbody>
            {rows.map(row => {
              const charges = chargesByCompany[row.companyId] ?? []
              const isOpen = expanded === row.companyId
              return (
                <Fragment key={row.companyId}>
                  <tr className="border-b border-gray-50 last:border-0 hover:bg-gray-50 transition cursor-pointer" onClick={() => setExpanded(isOpen ? null : row.companyId)}>
                    <td className="px-5 py-3.5 font-medium text-gray-900">{row.name}</td>
                    <td className="px-4 py-3.5 text-right text-gray-700">{money(row.recurring)}</td>
                    <td className="px-4 py-3.5 text-right text-gray-500">{hrs(row.billableMinutes)}</td>
                    <td className="px-4 py-3.5 text-right text-gray-700">{money(row.billableAmount)}</td>
                    <td className="px-4 py-3.5 text-right font-semibold text-gray-900">{money(row.amountToInvoice)}</td>
                    <td className="px-4 py-3.5 text-right text-gray-500">{money(row.internalCost)}</td>
                    <td className="px-4 py-3.5 text-gray-400 text-xs">{isOpen ? '▾' : '▸'}</td>
                  </tr>
                  {isOpen && (
                    <tr>
                      <td colSpan={7} className="p-0">
                        <div className="bg-gray-50 border-t border-gray-100 px-6 py-4 space-y-5">
                          {/* Create draft invoice in Xero */}
                          <div>
                            <div className="text-xs font-semibold text-gray-500 mb-2 uppercase tracking-wide">Invoice</div>
                            {row.xeroLinked ? (
                              <div className="flex items-center gap-3">
                                <button
                                  onClick={() => createDraft(row.companyId)}
                                  disabled={isPending || pushing === row.companyId || row.amountToInvoice <= 0}
                                  className="bg-[#E8611A] hover:bg-[#d45516] text-white text-xs font-semibold px-3 py-2 rounded-lg transition disabled:opacity-50"
                                  title={row.amountToInvoice <= 0 ? 'Nothing to invoice this month' : ''}
                                >
                                  {pushing === row.companyId ? 'Creating…' : 'Create draft in Xero'}
                                </button>
                                {pushResult[row.companyId] && (
                                  <span className={`text-xs ${pushResult[row.companyId].ok ? 'text-green-700' : 'text-red-600'}`}>
                                    {pushResult[row.companyId].msg}
                                    {pushResult[row.companyId].ok && pushResult[row.companyId].invoiceId && (
                                      <a
                                        href={`https://go.xero.com/app/invoicing/edit/${pushResult[row.companyId].invoiceId}`}
                                        target="_blank" rel="noopener noreferrer"
                                        className="ml-2 font-semibold text-[#E8611A] hover:underline"
                                      >Open in Xero →</a>
                                    )}
                                  </span>
                                )}
                              </div>
                            ) : (
                              <div className="text-xs text-gray-400">Link this client to a Xero contact (in Settings) to create invoices.</div>
                            )}

                            {/* Auto-invoice toggle */}
                            {row.xeroLinked && (
                              <label className="flex items-center gap-2 mt-3 text-sm text-gray-700 cursor-pointer select-none">
                                <input
                                  type="checkbox"
                                  checked={!!autoState[row.companyId]}
                                  onChange={() => toggleAuto(row.companyId)}
                                  disabled={isPending}
                                  className="accent-[#E8611A]"
                                />
                                Auto-invoice monthly
                                {!autoInvoicingOn && (
                                  <span className="text-xs text-gray-400">
                                    (auto-invoicing is switched off in Settings, so no draft is created by itself)
                                  </span>
                                )}
                                {autoInvoicingOn && billingDays(row.companyId).length > 0 && (
                                  <span className="text-xs text-gray-400">
                                    (drafts on the {billingDays(row.companyId).map(ordinal).join(', ')} each month)
                                  </span>
                                )}
                              </label>
                            )}
                          </div>

                          {/* Billable rate */}
                          <div>
                            <div className="text-xs font-semibold text-gray-500 mb-2 uppercase tracking-wide">Billable rate</div>
                            <form
                              action={async (fd) => { await updateCompanyBillableRate(row.companyId, (fd.get('billable_rate') as string) ?? '') }}
                              className="flex items-end gap-2"
                            >
                              <div>
                                <input
                                  name="billable_rate"
                                  type="number"
                                  step="0.01"
                                  min="0"
                                  defaultValue={row.billableRateOverridden ? row.billableRate : ''}
                                  placeholder={`Default ${money(defaultBillableRate)}/hr`}
                                  className="input w-52 text-sm"
                                />
                              </div>
                              <button type="submit" className="text-xs font-semibold text-[#E8611A] hover:text-[#d45516]">Save rate</button>
                              <span className="text-xs text-gray-400 ml-1">
                                Currently {money(row.billableRate)}/hr {row.billableRateOverridden ? '(client override)' : '(default)'}
                              </span>
                            </form>
                          </div>

                          {/* Recurring charges */}
                          <div>
                            <div className="text-xs font-semibold text-gray-500 mb-2 uppercase tracking-wide">Recurring charges</div>
                            {charges.length === 0 && <div className="text-xs text-gray-400 mb-2">No recurring charges.</div>}
                            <div className="flex flex-col gap-1.5 mb-3">
                              {charges.map(c => (
                                <ChargeRow key={c.id} charge={c} services={services} item={c.service_id ? serviceById.get(c.service_id) : undefined} />
                              ))}
                            </div>
                            <AddChargeForm companyId={row.companyId} services={services} />
                          </div>
                        </div>
                      </td>
                    </tr>
                  )}
                </Fragment>
              )
            })}
          </tbody>
        </table>
      )}
    </div>
  )
}

// One recurring charge: its item code, what it bills, and pause / edit / delete. Editing in
// place (rather than delete and re-add) keeps the charge's invoicing history, so a price
// change can't cause a second invoice for a month already billed.
function ChargeRow({ charge: c, services, item }: { charge: RecurringCharge; services: ChargeService[]; item?: ChargeService }) {
  const [isPending, startTransition] = useTransition()
  const [editing, setEditing] = useState(false)
  const [serviceId, setServiceId] = useState(c.service_id ?? '')
  const [description, setDescription] = useState(c.description)
  const [amount, setAmount] = useState(String(c.amount))
  const [error, setError] = useState<string | null>(null)

  // Only items billed on this charge's cycle can be linked, plus the one it already has.
  const options = services.filter(s => (s.is_active && chargeCadence(s) === c.cadence) || s.id === c.service_id)
  const offPrice = item ? isOffCataloguePrice(item, Number(c.amount), c.cadence) : false

  function open() {
    setServiceId(c.service_id ?? ''); setDescription(c.description); setAmount(String(c.amount)); setError(null)
    setEditing(true)
  }
  function save(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault()
    setError(null)
    const fd = new FormData()
    fd.set('description', description)
    fd.set('amount', amount)
    fd.set('service_id', serviceId)
    startTransition(async () => {
      const r = await updateRecurringCharge(c.id, fd)
      if (r?.error) { setError(r.error); return }
      setEditing(false)
    })
  }

  if (editing) {
    return (
      <form onSubmit={save} className="space-y-1.5 py-1">
        <div className="flex flex-wrap items-center gap-2">
          <select value={serviceId} onChange={e => setServiceId(e.target.value)} className="input text-sm w-64" title="Catalogue item">
            <option value="">No catalogue item</option>
            {options.map(s => (
              <option key={s.id} value={s.id}>{s.item_code ? `${s.item_code} · ` : ''}{s.name} — {priceLabel(s)}</option>
            ))}
          </select>
          <input value={description} onChange={e => setDescription(e.target.value)} required className="input text-sm w-64" title="Description, as it appears on the invoice" />
          <input value={amount} onChange={e => setAmount(e.target.value)} type="number" step="0.01" min="0" required className="input text-sm w-32" title="Amount ex GST" />
          <span className="text-gray-400 text-xs">/{c.cadence === 'monthly' ? 'month' : 'year'}</span>
          <button type="submit" disabled={isPending} className="text-xs font-semibold text-[#E8611A] hover:text-[#d45516] disabled:opacity-50">{isPending ? 'Saving…' : 'Save'}</button>
          <button type="button" onClick={() => setEditing(false)} className="text-xs text-gray-500 hover:text-gray-700">Cancel</button>
        </div>
        <p className="text-xs text-gray-400">The new amount applies from the next invoice. Invoices already created are not changed.</p>
        {error && <p className="text-xs text-red-600">{error}</p>}
      </form>
    )
  }

  return (
    <div className="flex items-center gap-3 text-sm group/rc">
      <span
        className={`font-mono text-xs w-24 shrink-0 truncate ${item?.item_code ? 'text-gray-600' : 'text-gray-300'}`}
        title={item ? `Catalogue item: ${item.name}${item.item_code ? '' : ' (no item code yet)'}` : 'Not linked to a catalogue item: invoiced as a plain line'}
      >
        {item?.item_code ?? (item ? 'no code' : '—')}
      </span>
      <span className="text-gray-800 w-64">{c.description}</span>
      <span className="text-gray-700 w-24 text-right">{money(Number(c.amount))}</span>
      <span className="text-gray-400 text-xs w-20">/{c.cadence === 'monthly' ? 'month' : 'year'}</span>
      {offPrice && item && (
        <span className="text-xs text-amber-600" title="This client is charged a different amount from today’s catalogue price. Nothing changes unless you change the charge.">
          catalogue {priceLabel(item)}
        </span>
      )}
      <button
        onClick={() => startTransition(async () => { await toggleRecurringCharge(c.id, !c.active) })}
        disabled={isPending}
        className={`text-xs px-2 py-0.5 rounded-full font-medium ${c.active ? 'bg-green-100 text-green-700' : 'bg-gray-100 text-gray-500'}`}
      >
        {c.active ? 'Active' : 'Paused'}
      </button>
      <button onClick={open} className="text-xs text-gray-400 hover:text-gray-700">Edit</button>
      <button
        onClick={() => { if (confirm('Delete this charge?')) startTransition(async () => { await deleteRecurringCharge(c.id) }) }}
        className="text-gray-300 hover:text-red-500 text-xs opacity-0 group-hover/rc:opacity-100 transition"
      >
        ✕
      </button>
    </div>
  )
}

// Add a recurring charge. Picking a catalogue item fills in the description, the amount (when
// the catalogue holds one) and the billing cycle, and links the charge to that item so its
// code goes to Xero. "No catalogue item" still works, for a one-off arrangement.
function AddChargeForm({ companyId, services }: { companyId: string; services: ChargeService[] }) {
  const [isPending, startTransition] = useTransition()
  const [serviceId, setServiceId] = useState('')
  const [description, setDescription] = useState('')
  const [amount, setAmount] = useState('')
  const [cadence, setCadence] = useState<'monthly' | 'yearly'>('monthly')
  const [startDate, setStartDate] = useState('')
  const [error, setError] = useState<string | null>(null)

  const options = services.filter(s => s.is_active && chargeCadence(s) !== null)
  const picked = options.find(s => s.id === serviceId)

  function pick(id: string) {
    setServiceId(id)
    setError(null)
    const s = options.find(x => x.id === id)
    if (!s) return
    setDescription(s.name)
    const p = cataloguePrice(s)
    setAmount(p != null ? String(p) : '')
    setCadence(chargeCadence(s) ?? 'monthly')
  }

  function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault()
    setError(null)
    const fd = new FormData()
    fd.set('company_id', companyId)
    fd.set('description', description)
    fd.set('amount', amount)
    fd.set('cadence', cadence)
    if (startDate) fd.set('start_date', startDate)
    if (serviceId) fd.set('service_id', serviceId)
    startTransition(async () => {
      const r = await addRecurringCharge(fd)
      if (r?.error) { setError(r.error); return }
      setServiceId(''); setDescription(''); setAmount(''); setCadence('monthly'); setStartDate('')
    })
  }

  return (
    <form onSubmit={submit} className="space-y-2">
      <div className="flex flex-wrap items-end gap-2">
        {options.length > 0 && (
          <select value={serviceId} onChange={e => pick(e.target.value)} className="input text-sm w-64" title="Catalogue item">
            <option value="">No catalogue item</option>
            {options.map(s => (
              <option key={s.id} value={s.id}>{s.item_code ? `${s.item_code} · ` : ''}{s.name} — {priceLabel(s)}</option>
            ))}
          </select>
        )}
        <input value={description} onChange={e => setDescription(e.target.value)} required placeholder="Description (as it appears on the invoice)" className="input text-sm w-64" />
        <input value={amount} onChange={e => setAmount(e.target.value)} type="number" step="0.01" min="0" required placeholder="Amount ex GST" className="input text-sm w-32" />
        <select
          value={cadence}
          onChange={e => setCadence(e.target.value === 'yearly' ? 'yearly' : 'monthly')}
          disabled={!!picked}
          className="input text-sm w-32 disabled:opacity-60"
          title={picked ? 'Set by the catalogue item' : 'Billing cycle'}
        >
          <option value="monthly">Monthly</option>
          <option value="yearly">Yearly</option>
        </select>
        <input value={startDate} onChange={e => setStartDate(e.target.value)} type="date" className="input text-sm w-40" title="Start date (yearly: sets the billing month)" />
        <button type="submit" disabled={isPending} className="bg-[#E8611A] hover:bg-[#d45516] text-white text-xs font-semibold px-3 py-2 rounded-lg transition disabled:opacity-50">
          {isPending ? 'Adding…' : '+ Add charge'}
        </button>
      </div>
      {picked && cataloguePrice(picked) == null && (
        <p className="text-xs text-gray-500">{picked.name} is priced per client, so enter this client’s amount.</p>
      )}
      {error && <p className="text-xs text-red-600">{error}</p>}
    </form>
  )
}
