import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createAdminClient } from '@/lib/supabase/server'
import { requireAutomation } from '@/lib/sharedSecret'
import { addLeadForEnquiry } from '@/lib/enquiries'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// n8n calls this when the approver picks "Add as a lead - I'll follow up".
// POST /api/automation/enquiries/<id>/lead
//   { "decided_by": "admin@marmoset.com.au", "urgent": false }
// Creates the client + contact if the email is new (status lead, enquiry in the notes).
// NOTHING is sent to the enquirer. Idempotent: a repeat returns "existing": true.
const Body = z.object({
  decided_by: z.string().max(200).nullable().optional(),
  urgent: z.boolean().optional(),
})

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = requireAutomation(req)
  if (denied) return denied

  const { id } = await params
  if (!z.uuid().safeParse(id).success) return NextResponse.json({ error: 'Bad enquiry id' }, { status: 400 })

  const parsed = Body.safeParse(await req.json().catch(() => ({})))
  if (!parsed.success) return NextResponse.json({ error: 'Bad request body' }, { status: 400 })

  const db = await createAdminClient()
  const result = await addLeadForEnquiry(db, {
    enquiryId: id,
    decidedBy: parsed.data.decided_by ?? null,
    urgent: parsed.data.urgent ?? false,
  })
  if ('error' in result) {
    console.error('[automation/enquiries/lead]', result.error)
    return NextResponse.json({ error: result.error }, { status: result.status ?? 500 })
  }
  return NextResponse.json(result)
}
