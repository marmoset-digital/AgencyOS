'use client'

import { useState, useTransition, type ChangeEvent } from 'react'
import { useRouter } from 'next/navigation'
import { setProjectBillHours } from '@/app/actions/projects'

// Whether hours on this project are billed to the client. Off for fixed-price work,
// which is most of it. Changing it changes figures in Agency OS only: nothing is
// invoiced or sent by this.
export default function BillHoursSelect({ projectId, billHours }: { projectId: string; billHours: boolean }) {
  const router = useRouter()
  const [current, setCurrent] = useState(billHours)
  const [err, setErr] = useState<string | null>(null)
  const [pending, startTransition] = useTransition()

  function onChange(e: ChangeEvent<HTMLSelectElement>) {
    const next = e.target.value === 'true'
    const prev = current
    setCurrent(next)
    setErr(null)
    startTransition(async () => {
      const res = await setProjectBillHours(projectId, next)
      if (res?.error) {
        setCurrent(prev)
        setErr(res.error)
      } else {
        router.refresh()
      }
    })
  }

  return (
    <div className="mt-3 pt-3 border-t border-gray-100">
      <label htmlFor="bill-hours" className="block text-xs text-gray-400 mb-1">Bill hours to the client</label>
      <select
        id="bill-hours"
        value={current ? 'true' : 'false'}
        onChange={onChange}
        disabled={pending}
        className={`w-full rounded-md border px-2 py-1 text-xs font-medium focus:outline-none focus:ring-2 focus:ring-[#E8611A]/40 ${
          current ? 'border-green-200 bg-green-50 text-green-700' : 'border-gray-200 bg-gray-50 text-gray-600'
        } ${pending ? 'opacity-60 cursor-wait' : 'cursor-pointer'}`}
      >
        <option value="false">No</option>
        <option value="true">Yes</option>
      </select>
      <div className="text-[11px] text-gray-400 mt-1">
        {current ? 'Hours are added to Billing at the hourly rate.' : 'Hours count as internal cost only.'}
      </div>
      {err && <div className="text-[11px] text-red-600 mt-1">{err}</div>}
    </div>
  )
}
