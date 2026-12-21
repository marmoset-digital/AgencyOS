// Automation switches. Each thing Agency OS does by itself that reaches outside Agency OS
// (Xero, n8n) has a switch in Settings -> Automations, stored in app_settings.
//
// Rule: an automation runs only when its setting is exactly 'true'. A missing row, a blank
// value or a failed read all mean OFF, so nothing can start by accident. Buttons a person
// presses ("Create draft in Xero", "Sync invoices now", linking a client to a Xero contact)
// are not automations and are not gated here.
import type { SupabaseClient } from '@supabase/supabase-js'

export const AUTOMATIONS = [
  {
    key: 'auto_xero_contacts',
    label: 'Write clients to Xero',
    off: 'Saving a client or its contacts changes nothing in Xero. Link a client to its Xero contact by hand, below.',
    on: 'Saving an active client that isn’t linked creates a contact in Xero (or links the one with the same name). Saving a linked client, or changing its contacts, overwrites that Xero contact’s name, email and phone. An accepted proposal does the same for the new client.',
  },
  {
    key: 'auto_invoicing',
    label: 'Auto-invoicing',
    off: 'No invoice is created unless you press “Create draft in Xero” for a client.',
    on: 'Each morning, a draft invoice is created in Xero for every client ticked “Auto-invoice” whose recurring charge is due that day.',
  },
  {
    key: 'auto_events_n8n',
    label: 'Send events to n8n',
    off: 'Events are still recorded here, but nothing is sent to n8n. Anything recorded while this is off is never sent, even after you switch it on.',
    on: 'n8n is told within a minute when a client or project is created, a proposal is sent, accepted or declined, an invoice is paid, or a website enquiry arrives.',
  },
] as const

export type AutomationKey = (typeof AUTOMATIONS)[number]['key']

export const AUTOMATION_KEYS: readonly AutomationKey[] = AUTOMATIONS.map(a => a.key)

// Only the exact string 'true' is on.
export function automationOn(settings: Record<string, string | null | undefined>, key: AutomationKey): boolean {
  return settings[key] === 'true'
}

// What a settings form sent, as the value to store: 'true' or 'false', nothing else.
export function switchValue(raw: unknown): 'true' | 'false' {
  return String(raw) === 'true' ? 'true' : 'false'
}

// Read one switch from the database. Any problem reading it counts as off.
export async function isAutomationOn(db: SupabaseClient, key: AutomationKey): Promise<boolean> {
  try {
    const { data, error } = await db.from('app_settings').select('value').eq('key', key).maybeSingle()
    if (error) return false
    return data?.value === 'true'
  } catch {
    return false
  }
}

// Why a step was skipped, for server actions that report it.
export const AUTOMATION_OFF = 'automation_off' as const
