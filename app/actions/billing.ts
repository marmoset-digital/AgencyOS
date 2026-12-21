'use server'

import { createClient, createAdminClient } from '@/lib/supabase/server'
import { revalidatePath } from 'next/cache'
import { chargeCadence } from '@/lib/catalogue'
import { AUTOMATION_KEYS, switchValue } from '@/lib/automations'
import { retireQueuedEvents } from '@/lib/eventDispatcher'

async function requireAdmin() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { supabase, error: 'Not authenticated' as const }
  const { data: me } = await supabase.from('users').select('role').eq('id', user.id).single()
  if (me?.role !== 'admin') return { supabase, error: 'Admins only' as const }
  return { supabase, error: null }
}

// ── Global default rates (app_settings) ──────────────────────────────────
export async function updateSettings(formData: FormData) {
  const { error } = await requireAdmin()
  if (error) return { error }
  const supabase = await createClient()

  // Only persist the keys actually present in this form submission, so different
  // settings forms (rates vs Xero invoicing) don't clobber each other.
  const now = new Date().toISOString()
  const keys = [
    'default_billable_rate', 'default_cost_rate',
    'xero_sales_account_code', 'xero_invoice_due_days', 'xero_send_item_codes',
    'call_booking_url',
    ...AUTOMATION_KEYS,
  ]
  // Automation switches (Settings -> Automations): 'true' or 'false', nothing else.
  for (const k of AUTOMATION_KEYS) {
    if (formData.get(k) !== null) formData.set(k, switchValue(formData.get(k)))
  }
  // Switching "Send events to n8n" from off to on: first take everything recorded while it
  // was off out of the queue, so only what happens from now on is sent. If that fails, the
  // switch is not turned on.
  if (formData.get('auto_events_n8n') === 'true') {
    const { data: was } = await supabase.from('app_settings').select('value').eq('key', 'auto_events_n8n').maybeSingle()
    if (was?.value !== 'true') {
      const r = await retireQueuedEvents()
      if (r.error) return { error: `Could not clear the held-back events, so nothing was switched on: ${r.error}` }
    }
  }
  // On or off, nothing else. Xero rejects an invoice line whose item code it doesn't know,
  // so this stays off until the catalogue's codes exist in Xero.
  const sendCodes = formData.get('xero_send_item_codes')
  if (sendCodes !== null) formData.set('xero_send_item_codes', String(sendCodes) === 'true' ? 'true' : 'false')
  // The booking link goes into emails to enquirers, so it must be a full https address
  // (or blank, which means "we'll call you" is sent instead).
  const booking = formData.get('call_booking_url')
  if (booking !== null) {
    const url = String(booking).trim()
    if (url && !/^https:\/\/\S+$/i.test(url)) return { error: 'The booking link must start with https://' }
    formData.set('call_booking_url', url)
  }
  const rows = keys
    .filter(k => formData.get(k) !== null)
    .map(k => ({ key: k, value: String(formData.get(k) ?? ''), updated_at: now }))
  if (rows.length) {
    const { error: e } = await supabase.from('app_settings').upsert(rows, { onConflict: 'key' })
    if (e) return { error: e.message }
  }

  revalidatePath('/settings')
  revalidatePath('/invoices')
}

// ── Per-team-member cost rate (needs admin client: RLS allows self-update only) ──
export async function updateUserCostRate(formData: FormData) {
  const { error } = await requireAdmin()
  if (error) return { error }

  const userId = formData.get('user_id') as string
  const raw = (formData.get('cost_rate') as string) ?? ''
  const rate = raw === '' ? null : parseFloat(raw)

  const admin = await createAdminClient()
  const { error: e } = await admin.from('users').update({ cost_rate: rate }).eq('id', userId)
  if (e) return { error: e.message }

  revalidatePath('/settings')
  revalidatePath('/invoices')
}

// ── Per-client billable rate override ────────────────────────────────────
export async function updateCompanyBillableRate(companyId: string, raw: string) {
  const supabase = await createClient()
  const rate = raw === '' ? null : parseFloat(raw)
  const { error } = await supabase.from('companies').update({ billable_rate: rate }).eq('id', companyId)
  if (error) return { error: error.message }
  revalidatePath('/invoices')
}

// ── Recurring charges (monthly retainers + yearly fees) ──────────────────
export async function addRecurringCharge(formData: FormData) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'Not authenticated' }

  const companyId = formData.get('company_id') as string
  const description = (formData.get('description') as string || '').trim()
  const amount = parseFloat(formData.get('amount') as string)
  const cadence = (formData.get('cadence') as string) || 'monthly'
  const startDate = formData.get('start_date') as string
  const serviceId = String(formData.get('service_id') ?? '').trim()

  if (!companyId || !description || isNaN(amount)) {
    return { error: 'Description and a valid amount are required' }
  }
  if (amount < 0) return { error: 'The amount can’t be negative' }
  if (cadence !== 'monthly' && cadence !== 'yearly') return { error: 'Pick monthly or yearly' }

  const payload: Record<string, unknown> = { company_id: companyId, description, amount, cadence }
  if (startDate) payload.start_date = startDate

  // Linked to a catalogue item: the charge then carries that item's code to Xero. The charge
  // keeps its own amount, so a later catalogue price change does not alter it.
  if (serviceId) {
    const { data: service } = await supabase
      .from('services').select('id, name, pricing_type').eq('id', serviceId).maybeSingle()
    if (!service) return { error: 'That catalogue item no longer exists' }
    const expected = chargeCadence(service)
    if (!expected) return { error: `${service.name} is not a monthly or yearly item, so it can’t be a recurring charge` }
    if (expected !== cadence) return { error: `${service.name} is billed ${expected} in the catalogue. Change the charge to ${expected}, or pick another item` }
    payload.service_id = service.id
  }

  const { error } = await supabase.from('recurring_charges').insert(payload)
  if (error) return { error: error.message }
  revalidatePath('/invoices')
}

// Change a charge in place: what it's called on the invoice, its amount, and the catalogue
// item it bills. The billing cycle and start date stay as they are, and so does the charge's
// invoicing history, so editing can't cause a second invoice for a month already billed.
export async function updateRecurringCharge(id: string, formData: FormData) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'Not authenticated' }

  const description = String(formData.get('description') ?? '').trim()
  const amount = parseFloat(String(formData.get('amount') ?? ''))
  const serviceId = String(formData.get('service_id') ?? '').trim()
  if (!description || isNaN(amount)) return { error: 'Description and a valid amount are required' }
  if (amount < 0) return { error: 'The amount can’t be negative' }

  const { data: charge } = await supabase.from('recurring_charges').select('id, cadence').eq('id', id).maybeSingle()
  if (!charge) return { error: 'That charge no longer exists' }

  let service_id: string | null = null
  if (serviceId) {
    const { data: service } = await supabase
      .from('services').select('id, name, pricing_type').eq('id', serviceId).maybeSingle()
    if (!service) return { error: 'That catalogue item no longer exists' }
    if (chargeCadence(service) !== charge.cadence) {
      return { error: `${service.name} isn’t billed ${charge.cadence} in the catalogue, so it can’t be linked to this ${charge.cadence} charge` }
    }
    service_id = service.id
  }

  const { error } = await supabase.from('recurring_charges').update({ description, amount, service_id }).eq('id', id)
  if (error) return { error: error.message }
  revalidatePath('/invoices')
}

export async function toggleRecurringCharge(id: string, active: boolean) {
  const supabase = await createClient()
  const { error } = await supabase.from('recurring_charges').update({ active }).eq('id', id)
  if (error) return { error: error.message }
  revalidatePath('/invoices')
}

export async function deleteRecurringCharge(id: string) {
  const supabase = await createClient()
  const { error } = await supabase.from('recurring_charges').delete().eq('id', id)
  if (error) return { error: error.message }
  revalidatePath('/invoices')
}
