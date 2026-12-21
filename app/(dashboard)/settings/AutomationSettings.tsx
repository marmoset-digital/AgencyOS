'use client'

import { useState, useTransition } from 'react'
import { updateSettings } from '@/app/actions/billing'
import { AUTOMATIONS, type AutomationKey } from '@/lib/automations'

// Settings -> Automations. One switch for each thing Agency OS does by itself that reaches
// outside Agency OS. Nothing changes until Save is pressed.
export default function AutomationSettings({ initial }: { initial: Record<AutomationKey, boolean> }) {
  const [saved, setSaved] = useState(initial)
  const [draft, setDraft] = useState(initial)
  const [isPending, startTransition] = useTransition()
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null)

  const changed = AUTOMATIONS.some(a => draft[a.key] !== saved[a.key])
  const turningOn = AUTOMATIONS.filter(a => draft[a.key] && !saved[a.key])

  function save() {
    setMessage(null)
    const fd = new FormData()
    for (const a of AUTOMATIONS) fd.set(a.key, draft[a.key] ? 'true' : 'false')
    startTransition(async () => {
      const r = await updateSettings(fd)
      if (r?.error) { setMessage({ ok: false, text: r.error }); return }
      setSaved(draft)
      setMessage({ ok: true, text: 'Saved.' })
    })
  }

  return (
    <div className="bg-white rounded-xl border border-gray-200 p-6 mb-6">
      <h2 className="font-semibold text-gray-900 mb-1">Automations</h2>
      <p className="text-sm text-gray-500 mb-4">
        What Agency OS does by itself in Xero and n8n. While a switch is off, you can add and edit
        records freely and nothing leaves Agency OS. Buttons you press yourself, such as
        &ldquo;Create draft in Xero&rdquo;, work either way.
      </p>

      <div className="divide-y divide-gray-100 border-y border-gray-100">
        {AUTOMATIONS.map(a => {
          const on = draft[a.key]
          return (
            <div key={a.key} className="py-3 flex items-start gap-4">
              <div className="grow">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-medium text-gray-900">{a.label}</span>
                  <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${saved[a.key] ? 'bg-green-100 text-green-700' : 'bg-gray-100 text-gray-600'}`}>
                    {saved[a.key] ? 'On' : 'Off'}
                  </span>
                  {draft[a.key] !== saved[a.key] && <span className="text-xs text-amber-600">not saved yet</span>}
                </div>
                <p className="text-xs text-gray-500 mt-1">
                  <span className="font-medium text-gray-600">{on ? 'When on: ' : 'While off: '}</span>
                  {on ? a.on : a.off}
                </p>
              </div>
              <select
                value={on ? 'true' : 'false'}
                onChange={e => { setMessage(null); setDraft(prev => ({ ...prev, [a.key]: e.target.value === 'true' })) }}
                disabled={isPending}
                aria-label={a.label}
                className="input w-24 text-sm shrink-0"
              >
                <option value="false">Off</option>
                <option value="true">On</option>
              </select>
            </div>
          )
        })}
      </div>

      {turningOn.length > 0 && (
        <p className="text-xs text-amber-700 mt-3">
          You are about to switch on: {turningOn.map(a => a.label).join(', ')}. This starts as soon as you save.
        </p>
      )}

      <div className="flex items-center gap-3 mt-4">
        <button
          onClick={save}
          disabled={isPending || !changed}
          className="bg-[#E8611A] hover:bg-[#d45516] text-white text-sm font-semibold px-4 py-2 rounded-lg transition disabled:opacity-50"
        >
          {isPending ? 'Saving…' : 'Save'}
        </button>
        {message && <span className={`text-xs ${message.ok ? 'text-green-700' : 'text-red-600'}`}>{message.text}</span>}
      </div>
    </div>
  )
}
