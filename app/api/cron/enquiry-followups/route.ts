import { NextRequest, NextResponse } from 'next/server'
import { runEnquiryFollowups } from '@/lib/enquiryFollowups'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 60

// Cron: once each morning (Coolify scheduled task `enquiry-followups`, 22:00 UTC, which is
// 9am Melbourne in summer and 8am in winter). Sends `Authorization: Bearer $CRON_SECRET`.
// Reminds admin@ about enquiries that were invited to a call or added as a lead and have
// not moved since. Weekends are skipped inside runEnquiryFollowups.
export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET
  const auth = req.headers.get('authorization')
  if (!secret || auth !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  try {
    // ?force=1 runs on a weekend too, for testing.
    const force = req.nextUrl.searchParams.get('force') === '1'
    const result = await runEnquiryFollowups(new Date(), force)
    return NextResponse.json({ ok: true, ...result })
  } catch (e) {
    return NextResponse.json({ ok: false, error: e instanceof Error ? e.message : 'failed' }, { status: 500 })
  }
}
