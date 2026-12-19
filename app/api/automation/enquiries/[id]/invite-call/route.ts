import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createAdminClient } from '@/lib/supabase/server'
import { requireAutomation } from '@/lib/sharedSecret'
import { inviteToCallForEnquiry } from '@/lib/enquiries'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// n8n calls this when the approver picks "Invite to book the free 20-minute call".
// POST /api/automation/enquiries/<id>/invite-call
//   { "decided_by": "admin@marmoset.com.au" }
// Creates the client + contact if the email is new (status lead) and emails the enquirer
// the invitation: a booking link when Settings -> Enquiries has one, otherwise "we'll call
// you within one business day". Idempotent: a repeat returns "existing": true and sends
// nothing. "emailed": false on a first call means the email did NOT go, so follow up by hand.
const Body = z.object({
  decided_by: z.string().max(200).nullable().optional(),
})

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = requireAutomation(req)
  if (denied) return denied

  const { id } = await params
  if (!z.uuid().safeParse(id).success) return NextResponse.json({ error: 'Bad enquiry id' }, { status: 400 })

  const parsed = Body.safeParse(await req.json().catch(() => ({})))
  if (!parsed.success) return NextResponse.json({ error: 'Bad request body' }, { status: 400 })

  const db = await createAdminClient()
  const result = await inviteToCallForEnquiry(db, { enquiryId: id, decidedBy: parsed.data.decided_by ?? null })
  if ('error' in result) {
    console.error('[automation/enquiries/invite-call]', result.error)
    return NextResponse.json({ error: result.error }, { status: result.status ?? 500 })
  }
  return NextResponse.json(result)
}
