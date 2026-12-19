// Internal team notifications for client-initiated events (proposal decisions, new tickets,
// approval decisions), sent via the Emailit HTTP API (v2) with plain fetch — no SDK dependency.
// Fire-and-forget: this NEVER throws into the calling server action, so a failed notification
// email can't break a client's accept / ticket / approval.
//
// Env:
//   EMAILIT_API_KEY  — an Emailit API key (Emailit → API Keys, scope: sending, domain marmoset.com.au)
//   NOTIFY_EMAIL     — where alerts go (optional; defaults to admin@marmoset.com.au)

const FROM = 'Marmoset Agency OS <support@marmoset.com.au>'
const APP = 'https://app.marmoset.com.au'
const ENDPOINT = 'https://api.emailit.com/v2/emails'

// Low-level send to a specific address via the Emailit HTTP API. Fire-and-forget:
// never throws into the caller.
export async function sendEmail(to: string, subject: string, html: string): Promise<void> {
  await deliver(
    to,
    subject,
    `${html}<p style="margin-top:16px;color:#888;font-size:12px">Marmoset Agency OS · <a href="${APP}/dashboard">${APP}/dashboard</a></p>`,
  )
}

// Client-facing send: no internal dashboard footer (clients cannot log in to Agency OS).
// Returns whether Emailit accepted it, so automation callers can report a failed send.
// Still never throws.
export async function sendClientEmail(to: string, subject: string, html: string): Promise<boolean> {
  return deliver(to, subject, html)
}

async function deliver(to: string, subject: string, html: string): Promise<boolean> {
  try {
    const key = process.env.EMAILIT_API_KEY
    if (!key) return false // not configured — silently skip
    const res = await fetch(ENDPOINT, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ from: FROM, to, subject, html }),
    })
    return res.ok
  } catch {
    // best-effort only — never surface to the caller
    return false
  }
}

// Team notification → the configured NOTIFY_EMAIL (defaults to admin@).
export async function notifyTeam(subject: string, html: string): Promise<void> {
  await sendEmail(process.env.NOTIFY_EMAIL || 'admin@marmoset.com.au', subject, html)
}

// Convenience builder for the proposal-decision email.
export function proposalDecisionEmail(who: string, accepted: boolean, companyId: string | null, comment?: string) {
  // `who` and `comment` are typed by the client on the public page, so escape them.
  const subject = `${accepted ? '✅ Proposal accepted' : '✏️ Changes requested'} — ${who}`
  const html =
    `<p><strong>${esc(who)}</strong> ${accepted ? 'accepted a proposal' : 'requested changes to a proposal'}.</p>` +
    (comment ? `<blockquote style="color:#444">“${esc(comment)}”</blockquote>` : '') +
    `<p><a href="${APP}/clients/${companyId ?? ''}">Open the client in Agency OS →</a></p>`
  return { subject, html }
}


// --- Small HTML escaper for values that appear in notification emails ------------
function esc(v: string): string {
  return v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

// Convenience builder for the new-ticket email.
export function newTicketEmail(subject: string, companyName: string, companyId: string | null, priority: string) {
  const s = `\u{1F3AB} New support ticket \u2014 ${esc(companyName)}`
  const html =
    `<p><strong>${esc(companyName)}</strong> raised a support ticket.</p>` +
    `<p><strong>Subject:</strong> ${esc(subject)}<br><strong>Priority:</strong> ${esc(priority)}</p>` +
    `<p><a href="${APP}/clients/${companyId ?? ''}">Open the client in Agency OS \u2192</a> \u00b7 ` +
    `<a href="${APP}/tickets">Support queue \u2192</a></p>`
  return { subject: s, html }
}

// Convenience builder for the approval-decision email.
export function approvalDecisionEmail(who: string, approved: boolean, title: string, companyId: string | null, comment?: string) {
  const subject = `${approved ? '\u2705 Approval granted' : '\u270F\uFE0F Changes requested'} \u2014 ${esc(title)}`
  const html =
    `<p><strong>${esc(who)}</strong> ${approved ? 'approved' : 'requested changes to'} <strong>${esc(title)}</strong>.</p>` +
    (comment ? `<blockquote style="color:#444">\u201c${esc(comment)}\u201d</blockquote>` : '') +
    `<p><a href="${companyId ? `${APP}/clients/${companyId}` : `${APP}/approvals`}">Open in Agency OS \u2192</a></p>`
  return { subject, html }
}

// Client email: "here is your proposal". Sent by the automation when an enquiry is approved
// (and usable later from the proposal page). Plain, short, one link.
export function proposalSentEmail(firstName: string | null, title: string, url: string) {
  const hello = firstName ? `Hi ${esc(firstName)},` : 'Hi,'
  const subject = `Your proposal from Marmoset: ${title}`
  const html =
    `<p>${hello}</p>` +
    `<p>Thanks for getting in touch. Here is your proposal for <strong>${esc(title)}</strong>.</p>` +
    `<p><a href="${url}" style="display:inline-block;padding:10px 18px;background:#111;color:#fff;` +
    `text-decoration:none;border-radius:6px">View your proposal</a></p>` +
    `<p>You can read it, ask for changes or accept it from that page. Just reply to this email if ` +
    `you have any questions.</p>` +
    `<p>Marmoset Digital Media</p>`
  return { subject, html }
}

// Client email: "book your free 20-minute call". Sent when a website enquiry is approved
// as "invite to book the free call". The website promises a call before any quote, so this
// carries a booking link when one is set (Settings -> Enquiries), and otherwise promises a
// call within one business day, which is what the website says.
const BRAND = '#254DA5'
const PHONE = '(03) 9017 4288'

export function callInviteEmail(firstName: string | null, bookingUrl: string | null, phone: string | null) {
  const hello = firstName ? `Hi ${esc(firstName)},` : 'Hi,'
  const subject = bookingUrl
    ? 'Book your free 20-minute website call with Marmoset'
    : 'Your website enquiry: we will call you within one business day'
  const next = bookingUrl
    ? `<p>The next step is a free 20-minute call, so we can understand what you need. After the call ` +
      `we'll send you a fixed quote and plan, with the scope, timeline and price agreed before any work starts.</p>` +
      `<p><a href="${esc(bookingUrl)}" style="display:inline-block;padding:10px 18px;background:${BRAND};color:#fff;` +
      `text-decoration:none;border-radius:6px">Book your free call</a></p>` +
      `<p>If none of the times suit, just reply to this email or call us on ${PHONE}.</p>`
    : `<p>The next step is a free 20-minute call, so we can understand what you need. ` +
      (phone
        ? `We'll call you on ${esc(phone)} within one business day. `
        : `We'll be in touch within one business day to arrange a time. `) +
      `If another time or number suits you better, just reply to this email or call us on ${PHONE}.</p>` +
      `<p>After the call we'll send you a fixed quote and plan, with the scope, timeline and price agreed ` +
      `before any work starts.</p>`
  const html =
    `<p>${hello}</p>` +
    `<p>Thanks for getting in touch with Marmoset about your website.</p>` +
    next +
    `<p>Marmoset Digital Media</p>`
  return { subject, html }
}

// Team reminder: an enquiry was actioned a few days ago and nothing has happened since.
export function enquiryFollowupEmail(o: {
  who: string
  companyId: string | null
  kind: 'call_invited' | 'lead'
  urgent: boolean
  second: boolean
  service: string | null
  phone: string | null
  email: string
  days: number
}) {
  const what = o.kind === 'call_invited'
    ? (o.second
        ? 'was invited to book the free call and there is still no proposal'
        : 'was invited to book the free call and has no proposal yet')
    : (o.second ? 'is still sitting as a new enquiry' : 'was added as a lead and is still a new enquiry')
  const subject = `${o.urgent ? 'URGENT: ' : ''}Follow up: ${o.who}${o.second ? ' (second reminder)' : ''}`
  const next = o.kind === 'call_invited'
    ? (o.second
        ? 'If the call has happened, create the proposal from the Website project template. If they never booked, phone them or mark the lead as lost.'
        : 'If they have not booked, phone them. If the call has happened, create the proposal from the Website project template.')
    : 'Phone or email them, then move the lead stage on (or mark it lost).'
  const html =
    `<p><strong>${esc(o.who)}</strong> ${what} (${o.days} business day${o.days === 1 ? '' : 's'} ago).</p>` +
    `<p>${o.service ? `Enquiry: ${esc(o.service)}<br>` : ''}` +
    `${o.phone ? `Phone: ${esc(o.phone)}<br>` : ''}Email: ${esc(o.email)}</p>` +
    `<p>${next}</p>` +
    `<p>${o.second ? 'This is the last reminder for this enquiry.' : 'You will get one more reminder if nothing changes.'} ` +
    `Reminders stop when a proposal exists or the lead stage changes.</p>` +
    (o.companyId ? `<p><a href="${APP}/clients/${o.companyId}">Open the client in Agency OS \u2192</a></p>` : '')
  return { subject, html }
}
