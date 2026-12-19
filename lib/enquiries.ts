import { randomBytes } from 'crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { computeTotals, headlineValue, normaliseContent } from '@/lib/proposalPricing'
import { callInviteEmail, proposalSentEmail, sendClientEmail } from '@/lib/notify'
import { siteOrigin } from '@/lib/publicUrl'

// Core logic for the enquiry -> proposal automation (step 8). Called from the
// /api/intake and /api/automation routes with the SERVICE-ROLE client, so it does
// not depend on a signed-in user. Every write here is idempotent by a natural key,
// because n8n delivers at-least-once and may repeat a call.

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped schema, as in lib/events.ts
type Db = SupabaseClient<any, any, any>

export interface EnquiryInput {
  source: string
  formId: string | null
  entryId: string | null
  firstName: string | null
  lastName: string | null
  email: string
  phone: string | null
  companyName: string | null
  website: string | null
  serviceInterest: string | null
  message: string | null
  raw: Record<string, unknown>
}

const clean = (v: unknown, max = 500): string | null => {
  if (v === null || v === undefined) return null
  const s = String(v).trim()
  return s ? s.slice(0, max) : null
}

// People type bare domains ("yourbusiness.com.au"), so the form field is plain text.
// Add https:// when it is a bare web address. Anything else (a sentence, "none yet")
// is kept as typed.
export function normaliseWebsite(v: unknown): string | null {
  const s = clean(v, 300)
  if (!s) return null
  if (/^https?:\/\//i.test(s)) return s
  if (/^(\/\/)?[a-z0-9][a-z0-9.-]*\.[a-z]{2,}(:\d+)?([/?#]\S*)?$/i.test(s)) {
    return `https://${s.replace(/^\/\//, '')}`
  }
  return s
}

// Map a form submission onto our fields. The Gravity Forms webhook feed is set up to
// send these exact keys (see APPLY.md); a single "name" field is split as a fallback.
export function parseSubmission(body: Record<string, unknown>, source = 'website'): EnquiryInput | { error: string } {
  const email = clean(body.email, 254)?.toLowerCase() ?? null
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { error: 'A valid email is required.' }

  let firstName = clean(body.first_name, 100)
  let lastName = clean(body.last_name, 100)
  const full = clean(body.name, 200)
  if (!firstName && !lastName && full) {
    const parts = full.split(/\s+/)
    firstName = parts.shift() ?? null
    lastName = parts.join(' ') || null
  }

  return {
    source,
    formId: clean(body.form_id, 50),
    entryId: clean(body.entry_id, 50),
    firstName,
    lastName,
    email,
    phone: clean(body.phone, 50),
    companyName: clean(body.company, 200),
    website: normaliseWebsite(body.website),
    serviceInterest: clean(body.service, 200),
    message: clean(body.message, 8000),
    raw: body,
  }
}

function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, (m) => `\\${m}`)
}

async function findContactByEmail(db: Db, email: string) {
  const { data } = await db
    .from('contacts')
    .select('id, company_id, first_name')
    .ilike('email', escapeLike(email))
    .limit(1)
    .maybeSingle()
  return data as { id: string; company_id: string; first_name: string | null } | null
}

// Store an enquiry. Links it to an existing client when the email matches a contact,
// but never creates a company: that happens on approval. A repeated webhook (same
// form + entry id) returns the existing row instead of a duplicate.
export async function recordEnquiry(db: Db, input: EnquiryInput): Promise<{ id: string; duplicate: boolean } | { error: string }> {
  if (input.entryId) {
    const { data: existing } = await db
      .from('enquiries')
      .select('id')
      .eq('source', input.source)
      .eq('form_id', input.formId ?? '')
      .eq('entry_id', input.entryId)
      .maybeSingle()
    if (existing) return { id: existing.id, duplicate: true }
  }

  const match = await findContactByEmail(db, input.email)

  const { data, error } = await db
    .from('enquiries')
    .insert({
      source: input.source,
      form_id: input.formId ?? (input.entryId ? '' : null),
      entry_id: input.entryId,
      first_name: input.firstName,
      last_name: input.lastName,
      email: input.email,
      phone: input.phone,
      company_name: input.companyName,
      website: input.website,
      service_interest: input.serviceInterest,
      message: input.message,
      raw: input.raw,
      company_id: match?.company_id ?? null,
      contact_id: match?.id ?? null,
    })
    .select('id')
    .single()

  if (error) {
    // Lost a race with a concurrent retry of the same entry: return the winner.
    if (error.code === '23505' && input.entryId) {
      const { data: winner } = await db
        .from('enquiries').select('id')
        .eq('source', input.source).eq('form_id', input.formId ?? '').eq('entry_id', input.entryId)
        .maybeSingle()
      if (winner) return { id: winner.id, duplicate: true }
    }
    return { error: error.message }
  }
  return { id: data.id, duplicate: false }
}

export const ENQUIRY_STATUSES = [
  'new', 'spam', 'poor_fit', 'declined', 'approved', 'proposal_sent', 'lead', 'call_invited',
] as const
export type EnquiryStatus = (typeof ENQUIRY_STATUSES)[number]
export const isEnquiryStatus = (s: unknown): s is EnquiryStatus =>
  typeof s === 'string' && (ENQUIRY_STATUSES as readonly string[]).includes(s)

// Outcomes that mean someone has acted on the enquiry. A late or repeated automation
// call must never undo one of these.
const ACTED: readonly string[] = ['proposal_sent', 'lead', 'call_invited']

export const ENQUIRY_ROUTES = ['book_call', 'lead', 'urgent'] as const

// Record the AI triage and/or a human decision on an enquiry.
export async function updateEnquiry(
  db: Db,
  id: string,
  patch: {
    status?: EnquiryStatus
    aiVerdict?: string | null
    aiSummary?: string | null
    aiModel?: string | null
    aiRoute?: string | null
    decidedBy?: string | null
  },
): Promise<{ ok: true } | { error: string; status?: number }> {
  const row: Record<string, unknown> = {}
  if (patch.status) row.status = patch.status
  if (patch.aiVerdict !== undefined || patch.aiSummary !== undefined) {
    row.ai_verdict = clean(patch.aiVerdict, 50)
    row.ai_summary = clean(patch.aiSummary, 4000)
    row.ai_model = clean(patch.aiModel, 100)
    row.triaged_at = new Date().toISOString()
  }
  if (patch.aiRoute !== undefined) {
    const route = clean(patch.aiRoute, 30)
    row.ai_route = route && (ENQUIRY_ROUTES as readonly string[]).includes(route) ? route : null
  }
  if (patch.decidedBy !== undefined) {
    row.decided_by = clean(patch.decidedBy, 200)
    row.decided_at = new Date().toISOString()
  }
  if (!Object.keys(row).length) return { error: 'Nothing to update.', status: 400 }

  // Never move an enquiry backwards once someone has acted on it (proposal sent, added
  // as a lead, invited to a call). The decision fields stay as they were too.
  const { data: current } = await db.from('enquiries').select('status').eq('id', id).maybeSingle()
  if (!current) return { error: 'Enquiry not found.', status: 404 }
  if (ACTED.includes(current.status) && row.status && row.status !== current.status) {
    delete row.status
    delete row.decided_by
    delete row.decided_at
    if (!Object.keys(row).length) return { ok: true }
  }

  const { error } = await db.from('enquiries').update(row).eq('id', id)
  if (error) return { error: error.message }
  return { ok: true }
}

// --- Shared by every "act on this enquiry" path --------------------------------------

type EnquiryRow = {
  id: string
  source: string
  first_name: string | null
  last_name: string | null
  email: string
  phone: string | null
  company_name: string | null
  website: string | null
  service_interest: string | null
  message: string | null
  company_id: string | null
  contact_id: string | null
  status: string
  decided_by: string | null
  decided_at: string | null
}

const enquirerName = (e: EnquiryRow) => [e.first_name, e.last_name].filter(Boolean).join(' ')

// The note that lands on the client record, so the enquiry is readable in Agency OS.
function enquiryNote(e: EnquiryRow, at = new Date()): string {
  const date = at.toLocaleDateString('en-AU', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Australia/Melbourne' })
  const head = `Website enquiry, ${date}${e.service_interest ? ` (${e.service_interest})` : ''}`
  const from = enquirerName(e) ? `From ${enquirerName(e)}${e.phone ? `, ${e.phone}` : ''}` : null
  return [head + ':', from, e.message || '(no message)'].filter(Boolean).join('\n')
}

// Make sure the enquiry has a client (company) and a contact, creating them when the
// email is new. Idempotent: each id is written back to the enquiry as soon as it exists,
// so a retry after a timeout reuses it.
async function ensureClientAndContact(
  db: Db,
  enquiry: EnquiryRow,
): Promise<{ companyId: string; contactId: string; createdCompany: boolean } | { error: string }> {
  // 1. Client (company). Reuse the one linked at intake, or one found by contact email.
  let companyId: string | null = enquiry.company_id
  let contactId: string | null = enquiry.contact_id
  let createdCompany = false
  if (!companyId) {
    const match = await findContactByEmail(db, enquiry.email)
    if (match) { companyId = match.company_id; contactId = match.id }
  }
  if (!companyId) {
    const name = enquiry.company_name || enquirerName(enquiry) || enquiry.email
    const { data: company, error } = await db
      .from('companies')
      .insert({
        name,
        website: enquiry.website,
        status: 'lead',
        lead_source: enquiry.source === 'website' ? 'website' : 'other',
        lead_stage: 'new_enquiry',
        notes: enquiryNote(enquiry),
      })
      .select('id')
      .single()
    if (error) return { error: `Could not create client: ${error.message}` }
    companyId = company.id as string
    createdCompany = true
  }
  // Remember the link straight away, so a retry after a timeout reuses this client.
  await db.from('enquiries').update({ company_id: companyId }).eq('id', enquiry.id)

  // 2. Contact.
  if (!contactId) {
    const { data: primary } = await db
      .from('contacts').select('id').eq('company_id', companyId).eq('is_primary', true).limit(1).maybeSingle()
    const { data: contact, error } = await db
      .from('contacts')
      .insert({
        company_id: companyId,
        first_name: enquiry.first_name || enquiry.email.split('@')[0],
        last_name: enquiry.last_name || '',
        email: enquiry.email,
        phone: enquiry.phone,
        is_primary: !primary,
        portal_access: false,
      })
      .select('id')
      .single()
    if (error) return { error: `Could not create contact: ${error.message}` }
    contactId = contact.id as string
  }
  await db.from('enquiries').update({ contact_id: contactId }).eq('id', enquiry.id)

  return { companyId, contactId: contactId!, createdCompany }
}

// A proposal whose lines all come to $0 must never go to a client. The "Website project"
// template is priced after the call, so its lines start at $0.
export function isZeroValue(content: unknown): boolean {
  const t = computeTotals(normaliseContent(content))
  return t.once + t.monthly + t.quarterly + t.annually <= 0
}

export interface SendProposalResult {
  ok: true
  proposalId: string
  proposalNumber: string | null
  url: string
  companyId: string
  contactId: string
  emailed: boolean      // true only when THIS call sent the client email
  existing: boolean     // true when the proposal already existed (a repeated call)
}

// Approve an enquiry: make sure the client and contact exist, create the proposal from
// the named template, mark it sent (which fires proposal.sent) and email the client.
// Safe to call twice: the second call finds the proposal by enquiry_id and does nothing.
export async function sendProposalForEnquiry(
  db: Db,
  opts: { enquiryId: string; templateName: string; decidedBy?: string | null },
): Promise<SendProposalResult | { error: string; status?: number }> {
  const { data: enquiry } = await db.from('enquiries').select('*').eq('id', opts.enquiryId).maybeSingle()
  if (!enquiry) return { error: 'Enquiry not found.', status: 404 }

  // Already done? Return it without re-sending anything.
  const { data: prior } = await db
    .from('proposals')
    .select('id, title, proposal_number, token, status, company_id, contact_id')
    .eq('enquiry_id', enquiry.id)
    .maybeSingle()
  if (prior && prior.status !== 'draft') {
    return {
      ok: true, proposalId: prior.id, proposalNumber: prior.proposal_number,
      url: `${siteOrigin()}/proposal/${prior.token}`,
      companyId: prior.company_id, contactId: prior.contact_id, emailed: false, existing: true,
    }
  }

  // Check the template BEFORE creating anything, so a bad template name or a $0
  // template leaves no half-made client behind.
  let template: { id: string; name: string; content: unknown } | null = null
  if (!prior) {
    const { data } = await db
      .from('proposal_templates').select('id, name, content').eq('name', opts.templateName).maybeSingle()
    if (!data) return { error: `Proposal template "${opts.templateName}" not found.`, status: 400 }
    if (isZeroValue(data.content)) {
      return {
        error: `The "${data.name}" template totals $0, so it can't be sent automatically. ` +
          `Create the proposal by hand and set the price first.`,
        status: 422,
      }
    }
    template = data
  }

  // 1 + 2. Client and contact.
  const ensured = await ensureClientAndContact(db, enquiry as EnquiryRow)
  if ('error' in ensured) return ensured
  const { companyId, contactId } = ensured

  // 3. Proposal from the template (or finish a draft a previous attempt left behind).
  let proposal = prior
  if (!proposal && template) {
    const content = normaliseContent(template.content)
    const { data: created, error } = await db
      .from('proposals')
      .insert({
        company_id: companyId,
        contact_id: contactId,
        title: template.name,
        content,
        total_value: headlineValue(computeTotals(content)),
        status: 'draft',
        token: randomBytes(24).toString('base64url'),
        enquiry_id: enquiry.id,
        template_id: template.id,
      })
      .select('id, title, proposal_number, token, status, company_id, contact_id')
      .single()
    if (error) {
      if (error.code === '23505') {
        // A concurrent call created it first. Treat as a repeat.
        return sendProposalForEnquiry(db, opts)
      }
      return { error: `Could not create proposal: ${error.message}` }
    }
    proposal = created
  }

  // 4. Mark sent. Guarded on status so only one caller ever wins the transition and
  //    sends the email. The status change fires the proposal.sent event.
  const { data: sent } = await db
    .from('proposals')
    .update({ status: 'sent', sent_at: new Date().toISOString() })
    .eq('id', proposal!.id)
    .eq('status', 'draft')
    .select('id')
  const wonTransition = (sent?.length ?? 0) > 0

  const url = `${siteOrigin()}/proposal/${proposal!.token}`
  let emailed = false
  if (wonTransition) {
    const mail = proposalSentEmail(enquiry.first_name, proposal!.title ?? opts.templateName, url)
    emailed = await sendClientEmail(enquiry.email, mail.subject, mail.html)

    await db.from('companies')
      .update({ lead_stage: 'proposal_sent' })
      .eq('id', companyId).eq('status', 'lead')
    await db.from('enquiries')
      .update({
        status: 'proposal_sent',
        decided_by: opts.decidedBy ?? enquiry.decided_by ?? null,
        decided_at: enquiry.decided_at ?? new Date().toISOString(),
      })
      .eq('id', enquiry.id)
  }

  return {
    ok: true, proposalId: proposal!.id, proposalNumber: proposal!.proposal_number, url,
    companyId, contactId, emailed, existing: !wonTransition,
  }
}

// --- "Add as a lead" and "Invite to book the free call" ------------------------------

export interface EnquiryActionResult {
  ok: true
  status: 'lead' | 'call_invited'
  companyId: string
  contactId: string
  createdCompany: boolean   // false when the email matched an existing client
  emailed: boolean          // call invitation only: true when THIS call emailed the enquirer
  bookingLink: boolean      // call invitation only: true when the email carried a booking link
  existing: boolean         // true when this was already done (a repeated call)
}

async function bookingUrl(db: Db): Promise<string | null> {
  const { data } = await db.from('app_settings').select('value').eq('key', 'call_booking_url').maybeSingle()
  const url = clean(data?.value, 500)
  return url && /^https:\/\/\S+$/i.test(url) ? url : null
}

// Act on an enquiry without sending a proposal.
//   'lead'          the client + contact exist as a lead; nothing is sent to the enquirer.
//   'call_invited'  the same, and the enquirer is emailed an invitation to book the free
//                   20-minute call (a booking link when one is set, otherwise "we'll call you").
// Safe to call twice: only the call that wins the status change writes the note and sends
// the email.
async function actOnEnquiry(
  db: Db,
  target: 'lead' | 'call_invited',
  opts: { enquiryId: string; decidedBy?: string | null; urgent?: boolean },
): Promise<EnquiryActionResult | { error: string; status?: number }> {
  const { data } = await db.from('enquiries').select('*').eq('id', opts.enquiryId).maybeSingle()
  if (!data) return { error: 'Enquiry not found.', status: 404 }
  const enquiry = data as EnquiryRow

  if (enquiry.status === target && enquiry.company_id && enquiry.contact_id) {
    return {
      ok: true, status: target, companyId: enquiry.company_id, contactId: enquiry.contact_id,
      createdCompany: false, emailed: false, bookingLink: false, existing: true,
    }
  }
  if (ACTED.includes(enquiry.status) && enquiry.status !== target) {
    const done = enquiry.status === 'proposal_sent' ? 'a proposal has been sent'
      : enquiry.status === 'call_invited' ? 'the call invitation has been sent'
      : 'it has been added as a lead'
    return { error: `This enquiry has already been actioned: ${done}.`, status: 409 }
  }

  const ensured = await ensureClientAndContact(db, enquiry)
  if ('error' in ensured) return ensured
  const { companyId, contactId, createdCompany } = ensured

  // Guarded so only one caller wins and does the once-only work below.
  const now = new Date()
  const { data: moved } = await db
    .from('enquiries')
    .update({
      status: target,
      urgent: !!opts.urgent,
      decided_by: clean(opts.decidedBy, 200),
      decided_at: now.toISOString(),
      followup_count: 0,
      last_followup_at: null,
    })
    .eq('id', enquiry.id)
    .not('status', 'in', `(${ACTED.join(',')})`)
    .select('id')
  const won = (moved?.length ?? 0) > 0

  let emailed = false
  let bookingLink = false
  if (won) {
    // An existing client keeps its record as it is; the enquiry is added to its notes.
    if (!createdCompany) {
      // (Skipped when the note is already there, which happens if an earlier attempt
      // created the client and then timed out before the status change.)
      const { data: company } = await db.from('companies').select('notes').eq('id', companyId).maybeSingle()
      const have = clean(company?.notes, 100000) ?? ''
      const note = enquiryNote(enquiry, now)
      const already = have.includes(note) || (!!enquiry.message && have.includes(enquiry.message))
      if (!already) {
        await db.from('companies').update({ notes: [have, note].filter(Boolean).join('\n\n') }).eq('id', companyId)
      }
    }
    if (target === 'call_invited') {
      const url = await bookingUrl(db)
      bookingLink = !!url
      const mail = callInviteEmail(enquiry.first_name, url, enquiry.phone)
      emailed = await sendClientEmail(enquiry.email, mail.subject, mail.html)
    }
  }

  return { ok: true, status: target, companyId, contactId, createdCompany, emailed, bookingLink, existing: !won }
}

export const addLeadForEnquiry = (
  db: Db, opts: { enquiryId: string; decidedBy?: string | null; urgent?: boolean },
) => actOnEnquiry(db, 'lead', opts)

export const inviteToCallForEnquiry = (
  db: Db, opts: { enquiryId: string; decidedBy?: string | null },
) => actOnEnquiry(db, 'call_invited', opts)
