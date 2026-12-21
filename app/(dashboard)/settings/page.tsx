import { createClient } from '@/lib/supabase/server'
import Link from 'next/link'
import { redirect } from 'next/navigation'
import { updateSettings, updateUserCostRate } from '@/app/actions/billing'
import { getXeroStatus } from '@/lib/xero'
import XeroSettings from './XeroSettings'
import AutomationSettings from './AutomationSettings'
import { automationOn } from '@/lib/automations'

export const metadata = { title: 'Settings' }

export default async function SettingsPage({
  searchParams,
}: {
  searchParams: Promise<{ xero?: string }>
}) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')

  const { data: me } = await supabase.from('users').select('role').eq('id', user.id).single()
  if (me?.role !== 'admin') redirect('/dashboard')

  const { xero } = await searchParams

  const { data: settingsRows } = await supabase.from('app_settings').select('key, value')
  const settings: Record<string, string> = {}
  for (const r of settingsRows ?? []) settings[r.key] = r.value ?? ''

  const { data: users } = await supabase
    .from('users')
    .select('id, full_name, role, cost_rate')
    .order('full_name', { ascending: true })

  const [xeroStatus, { data: companies }] = await Promise.all([
    getXeroStatus(),
    supabase.from('companies').select('id, name, status, xero_contact_id').is('archived_at', null).order('name', { ascending: true }),
  ])

  return (
    <div className="p-8 max-w-3xl">
      <div className="mb-8">
        <h1 className="text-2xl font-bold text-gray-900">Settings</h1>
        <p className="text-gray-500 mt-1">Automations, billing rates, defaults, enquiries and Xero.</p>
      </div>

      <AutomationSettings
        initial={{
          auto_xero_contacts: automationOn(settings, 'auto_xero_contacts'),
          auto_invoicing: automationOn(settings, 'auto_invoicing'),
          auto_events_n8n: automationOn(settings, 'auto_events_n8n'),
        }}
      />

      <Link href="/settings/custom-fields" className="block bg-white rounded-xl border border-gray-200 p-6 mb-6 hover:border-gray-300 transition">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="font-semibold text-gray-900">Custom fields</h2>
            <p className="text-sm text-gray-500 mt-0.5">Fields that appear on every client or project.</p>
          </div>
          <span className="text-gray-400" aria-hidden="true">&rarr;</span>
        </div>
      </Link>

      {/* Global default rates */}
      <div className="bg-white rounded-xl border border-gray-200 p-6 mb-6">
        <h2 className="font-semibold text-gray-900 mb-1">Default rates</h2>
        <p className="text-sm text-gray-500 mb-4">
          Used when a client has no specific billable rate, and as the default internal cost rate.
        </p>
        <form action={async (formData) => { 'use server'; await updateSettings(formData) }} className="flex flex-wrap items-end gap-4">
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1.5">Default billable rate ($/hr)</label>
            <input name="default_billable_rate" type="number" step="0.01" min="0" defaultValue={settings.default_billable_rate ?? '0'} className="input w-48" />
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1.5">Default cost rate ($/hr)</label>
            <input name="default_cost_rate" type="number" step="0.01" min="0" defaultValue={settings.default_cost_rate ?? '0'} className="input w-48" />
          </div>
          <button type="submit" className="bg-[#E8611A] hover:bg-[#d45516] text-white text-sm font-semibold px-4 py-2 rounded-lg transition">
            Save defaults
          </button>
        </form>
      </div>

      {/* Per-team-member cost rates */}
      <div className="bg-white rounded-xl border border-gray-200 p-6 mb-6">
        <h2 className="font-semibold text-gray-900 mb-1">Team cost rates</h2>
        <p className="text-sm text-gray-500 mb-4">
          Notional internal cost per person ($/hr) — used for profitability, never billed to clients.
          Leave blank to use the default cost rate.
        </p>
        <div className="space-y-3">
          {(users ?? []).map(u => (
            <form key={u.id} action={async (formData) => { 'use server'; await updateUserCostRate(formData) }} className="flex items-center gap-3">
              <input type="hidden" name="user_id" value={u.id} />
              <div className="w-56">
                <div className="text-sm font-medium text-gray-900">{u.full_name}</div>
                <div className="text-xs text-gray-400 capitalize">{u.role?.replace('_', ' ')}</div>
              </div>
              <input
                name="cost_rate"
                type="number"
                step="0.01"
                min="0"
                defaultValue={u.cost_rate ?? ''}
                placeholder="Default"
                className="input w-40"
              />
              <button type="submit" className="border border-gray-200 hover:border-gray-300 text-gray-700 text-sm font-medium px-3 py-2 rounded-lg transition">
                Save
              </button>
            </form>
          ))}
        </div>
      </div>

      {/* Xero invoicing defaults */}
      <div className="bg-white rounded-xl border border-gray-200 p-6 mb-6">
        <h2 className="font-semibold text-gray-900 mb-1">Xero invoicing</h2>
        <p className="text-sm text-gray-500 mb-4">
          Used when creating draft invoices in Xero. The sales account code must exist in your
          Xero chart of accounts (Australian default is <span className="font-mono">200</span>).
          Amounts are treated as GST-exclusive (10% GST added on top).
        </p>
        <p className="text-sm text-gray-500 mb-4">
          <span className="font-medium text-gray-700">Item codes:</span> when on, a recurring charge linked to a
          catalogue item is invoiced with that item&rsquo;s code, so Xero reports sales by item. Xero refuses an
          invoice that carries a code it doesn&rsquo;t know. Turn this on only after every item code in{' '}
          <a href="/services" className="text-[#E8611A] hover:underline">Services</a> exists in Xero under
          Business → Products and services, with exactly the same code.
        </p>
        <form action={async (formData) => { 'use server'; await updateSettings(formData) }} className="flex flex-wrap items-end gap-4">
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1.5">Sales account code</label>
            <input name="xero_sales_account_code" type="text" defaultValue={settings.xero_sales_account_code ?? '200'} placeholder="200" className="input w-40" />
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1.5">Invoice due (days)</label>
            <input name="xero_invoice_due_days" type="number" min="0" step="1" defaultValue={settings.xero_invoice_due_days ?? '14'} className="input w-40" />
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1.5">Send item codes to Xero</label>
            <select name="xero_send_item_codes" defaultValue={settings.xero_send_item_codes === 'true' ? 'true' : 'false'} className="input w-40">
              <option value="false">Off</option>
              <option value="true">On</option>
            </select>
          </div>
          <button type="submit" className="bg-[#E8611A] hover:bg-[#d45516] text-white text-sm font-semibold px-4 py-2 rounded-lg transition">
            Save
          </button>
        </form>
      </div>

      {/* Enquiries */}
      <div className="bg-white rounded-xl border border-gray-200 p-6 mb-6">
        <h2 className="font-semibold text-gray-900 mb-1">Enquiries</h2>
        <p className="text-sm text-gray-500 mb-4">
          The booking page for the free 20-minute call. When you choose &ldquo;Invite to book the free
          call&rdquo; on a website enquiry, the enquirer is emailed this link. Leave it blank and the
          email says we will call them within one business day instead.
        </p>
        <form action={async (formData) => { 'use server'; await updateSettings(formData) }} className="flex flex-wrap items-end gap-4">
          <div className="grow">
            <label className="block text-sm font-medium text-gray-700 mb-1.5">Call booking link</label>
            <input name="call_booking_url" type="url" pattern="https://.*" defaultValue={settings.call_booking_url ?? ''} placeholder="https://" className="input w-full" />
          </div>
          <button type="submit" className="bg-[#E8611A] hover:bg-[#d45516] text-white text-sm font-semibold px-4 py-2 rounded-lg transition">
            Save
          </button>
        </form>
      </div>

      {/* Xero */}
      <XeroSettings
        status={xeroStatus}
        companies={(companies ?? []).map(c => ({ id: c.id, name: c.name, status: c.status, xeroContactId: c.xero_contact_id ?? null }))}
        notice={xero ?? null}
        autoInvoicingOn={automationOn(settings, 'auto_invoicing')}
      />
    </div>
  )
}
