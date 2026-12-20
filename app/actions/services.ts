'use server'

import { createClient } from '@/lib/supabase/server'
import { revalidatePath } from 'next/cache'
import { PRICING_TYPES, PRICE_BASES, normaliseItemCode, itemCodeProblem } from '@/lib/catalogue'

type Result = { ok?: true; error?: string }
type Supabase = Awaited<ReturnType<typeof createClient>>

function num(fd: FormData, key: string): number | null {
  const v = String(fd.get(key) ?? '').trim()
  if (!v) return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

function readService(fd: FormData) {
  const name = String(fd.get('name') ?? '').trim()
  const pricing_type = String(fd.get('pricing_type') ?? 'fixed')
  const price_basis = String(fd.get('price_basis') ?? 'set')
  // "Set per client" means the catalogue holds no price: the amount sits on the client's
  // quote or recurring charge.
  const priced = price_basis !== 'per_client'
  return {
    name,
    description: String(fd.get('description') ?? '').trim() || null,
    item_code: normaliseItemCode(fd.get('item_code')),
    pricing_type,
    price_basis,
    fixed_price: priced && pricing_type === 'fixed' ? num(fd, 'fixed_price') : null,
    monthly_fee: priced && pricing_type === 'subscription' ? num(fd, 'monthly_fee') : null,
    yearly_fee: priced && pricing_type === 'yearly' ? num(fd, 'yearly_fee') : null,
    hourly_rate: priced && pricing_type === 'hourly' ? num(fd, 'hourly_rate') : null,
    sort_order: num(fd, 'sort_order') ?? 0,
  }
}

function problem(s: ReturnType<typeof readService>): string | null {
  if (!s.name) return 'Give the service a name.'
  if (!(PRICING_TYPES as readonly string[]).includes(s.pricing_type)) return 'Pick a pricing type.'
  if (!(PRICE_BASES as readonly string[]).includes(s.price_basis)) return 'Pick how the price is set.'
  return itemCodeProblem(s.item_code)
}

// Postgres unique violation on services_item_code_key.
function saveError(error: { code?: string; message: string }, code: string | null): string {
  if (error.code === '23505') return `The item code ${code ?? ''} is already used by another service. Each code belongs to one service.`
  return error.message
}

// A code that has reached an invoice must not change: Xero's history and reports hang off it.
// True when the code appears on any invoice line we hold, or a charge linked to the service
// has been invoiced.
async function codeHasBeenInvoiced(supabase: Supabase, serviceId: string, code: string): Promise<boolean> {
  const { count: onInvoices } = await supabase
    .from('invoices')
    .select('id', { count: 'exact', head: true })
    .contains('line_items', JSON.stringify([{ ItemCode: code }]))
  if ((onInvoices ?? 0) > 0) return true
  const { count: onCharges } = await supabase
    .from('recurring_charges')
    .select('id', { count: 'exact', head: true })
    .eq('service_id', serviceId)
    .not('last_invoiced_period', 'is', null)
  return (onCharges ?? 0) > 0
}

export async function createService(formData: FormData): Promise<Result> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'Not signed in.' }

  const s = readService(formData)
  const bad = problem(s)
  if (bad) return { error: bad }

  const { error } = await supabase.from('services').insert({ ...s, is_active: true })
  if (error) return { error: saveError(error, s.item_code) }
  revalidatePath('/services')
  revalidatePath('/invoices')
  return { ok: true }
}

export async function updateService(id: string, formData: FormData): Promise<Result> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'Not signed in.' }

  const s = readService(formData)
  const bad = problem(s)
  if (bad) return { error: bad }

  const { data: current } = await supabase.from('services').select('item_code').eq('id', id).single()
  const oldCode = current?.item_code ?? null
  if (oldCode && oldCode !== s.item_code && await codeHasBeenInvoiced(supabase, id, oldCode)) {
    return { error: `The item code ${oldCode} has already been invoiced, so it can’t be changed or removed. To retire this service, deactivate it and add a new one with a new code.` }
  }

  const { error } = await supabase.from('services').update(s).eq('id', id)
  if (error) return { error: saveError(error, s.item_code) }
  revalidatePath('/services')
  revalidatePath('/invoices')
  return { ok: true }
}

export async function setServiceActive(id: string, active: boolean): Promise<Result> {
  const supabase = await createClient()
  const { error } = await supabase.from('services').update({ is_active: active }).eq('id', id)
  if (error) return { error: error.message }
  revalidatePath('/services')
  revalidatePath('/invoices')
  return { ok: true }
}
