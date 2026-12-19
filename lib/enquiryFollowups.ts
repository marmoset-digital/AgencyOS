import { createAdminClient } from '@/lib/supabase/server'
import { enquiryFollowupEmail, notifyTeam } from '@/lib/notify'

// Follow-up reminders for enquiries that were actioned and then went quiet.
//
// An enquiry that was "invited to book the free call" or "added as a lead" gets up to two
// reminders at admin@:
//   1st  3 business days after the decision (1 business day when it was marked urgent)
//   2nd  5 business days after the first
// A reminder is only sent while the client is still a lead at stage "new enquiry" with no
// proposal created since the decision. So moving the lead stage on (or to lost), creating a
// proposal, or archiving the client all stop the reminders. Existing active clients are
// never chased: there is no way to tell from the record that the request was handled.
//
// Run once each morning by the Coolify scheduled task `enquiry-followups`. Weekends are
// skipped; public holidays are not known, so a reminder can land on one.

const TZ = 'Australia/Melbourne'
const FIRST_AFTER = 3
const FIRST_AFTER_URGENT = 1
const SECOND_AFTER = 5
const LOOK_BACK_DAYS = 60

// Melbourne calendar date as a UTC-midnight Date, so day arithmetic ignores daylight saving.
function melbourneDay(d: Date): Date {
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(d)
  const n = (t: string) => Number(p.find(x => x.type === t)?.value)
  return new Date(Date.UTC(n('year'), n('month') - 1, n('day')))
}

const isWeekday = (utcMidnight: Date) => {
  const dow = utcMidnight.getUTCDay()
  return dow !== 0 && dow !== 6
}

// Whole business days (Monday to Friday, Melbourne dates) that have started since `from`.
// Friday -> the next Monday is 1; Friday -> the next Wednesday is 3.
export function businessDaysSince(from: Date, now: Date): number {
  const end = melbourneDay(now).getTime()
  const day = melbourneDay(from)
  let count = 0
  for (;;) {
    day.setUTCDate(day.getUTCDate() + 1)
    if (day.getTime() > end) return count
    if (isWeekday(day)) count++
  }
}

type Row = {
  id: string
  status: 'lead' | 'call_invited'
  urgent: boolean
  first_name: string | null
  last_name: string | null
  email: string
  phone: string | null
  company_name: string | null
  service_interest: string | null
  company_id: string | null
  decided_at: string | null
  followup_count: number
  last_followup_at: string | null
}

// Which reminder (1 or 2) is due for this enquiry today, if any.
export function reminderDue(row: Pick<Row, 'urgent' | 'decided_at' | 'followup_count' | 'last_followup_at'>, now: Date): 1 | 2 | null {
  if (!row.decided_at) return null
  if (row.followup_count === 0) {
    const waited = businessDaysSince(new Date(row.decided_at), now)
    return waited >= (row.urgent ? FIRST_AFTER_URGENT : FIRST_AFTER) ? 1 : null
  }
  if (row.followup_count === 1 && row.last_followup_at) {
    return businessDaysSince(new Date(row.last_followup_at), now) >= SECOND_AFTER ? 2 : null
  }
  return null
}

export async function runEnquiryFollowups(now: Date = new Date(), force = false) {
  if (!isWeekday(melbourneDay(now)) && !force) return { skipped: 'weekend' as const, checked: 0, reminded: 0 }

  const db = await createAdminClient()
  const since = new Date(now.getTime() - LOOK_BACK_DAYS * 86400000).toISOString()
  const { data, error } = await db
    .from('enquiries')
    .select('id, status, urgent, first_name, last_name, email, phone, company_name, service_interest, company_id, decided_at, followup_count, last_followup_at')
    .in('status', ['lead', 'call_invited'])
    .lt('followup_count', 2)
    .gte('decided_at', since)
    .order('decided_at', { ascending: true })
    .limit(200)
  if (error) throw new Error(error.message)

  let reminded = 0
  for (const row of (data ?? []) as Row[]) {
    const which = reminderDue(row, now)
    if (!which || !row.company_id || !row.decided_at) continue

    // Still waiting on us? Only a lead that has not moved, with no proposal since.
    const { data: company } = await db
      .from('companies').select('id, name, status, lead_stage, archived_at').eq('id', row.company_id).maybeSingle()
    if (!company || company.archived_at || company.status !== 'lead') continue
    if (company.lead_stage && company.lead_stage !== 'new_enquiry') continue
    const { count } = await db
      .from('proposals').select('id', { count: 'exact', head: true })
      .eq('company_id', row.company_id).gte('created_at', row.decided_at)
    if ((count ?? 0) > 0) continue

    // Claim the reminder first, so two overlapping runs cannot both send it.
    const { data: claimed } = await db
      .from('enquiries')
      .update({ followup_count: which, last_followup_at: now.toISOString() })
      .eq('id', row.id).eq('followup_count', which - 1)
      .select('id')
    if (!claimed?.length) continue

    const person = [row.first_name, row.last_name].filter(Boolean).join(' ') || row.email
    const mail = enquiryFollowupEmail({
      who: company.name && company.name !== person ? `${company.name} (${person})` : person,
      companyId: row.company_id,
      kind: row.status,
      urgent: row.urgent,
      second: which === 2,
      service: row.service_interest,
      phone: row.phone,
      email: row.email,
      days: businessDaysSince(new Date(row.decided_at), now),
    })
    await notifyTeam(mail.subject, mail.html)
    reminded++
  }
  return { checked: data?.length ?? 0, reminded }
}
