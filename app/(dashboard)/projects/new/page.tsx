import { createClient } from '@/lib/supabase/server'
import { createProject } from '@/app/actions/projects'
import Link from 'next/link'
import { PROJECT_STAGES } from '@/types'

export default async function NewProjectPage({
  searchParams,
}: {
  searchParams: Promise<{ company_id?: string }>
}) {
  const { company_id } = await searchParams
  const supabase = await createClient()

  // Fetch active companies for selector
  const { data: companies } = await supabase
    .from('companies')
    .select('id, name, status')
    .in('status', ['active_client', 'lead'])
    .is('archived_at', null)
    .order('name', { ascending: true })

  // Fetch team members for assignment
  const { data: users } = await supabase
    .from('users')
    .select('id, full_name, role')
    .order('full_name', { ascending: true })

  // Reusable project templates
  const { data: templates } = await supabase
    .from('project_templates')
    .select('id, name, description')
    .order('name', { ascending: true })

  return (
    <div className="p-8 max-w-2xl">
      <div className="mb-8">
        <Link href="/projects" className="text-sm text-gray-400 hover:text-gray-600 mb-2 inline-block">
          ← Back to Projects
        </Link>
        <h1 className="text-2xl font-bold text-gray-900">New Project</h1>
        <p className="text-gray-500 mt-1">Create a project for a client.</p>
      </div>

      <form action={createProject as any} className="bg-white rounded-xl border border-gray-200 p-6 space-y-5">
        <div className="grid grid-cols-2 gap-5">

          {/* Client */}
          <div className="col-span-2">
            <label className="block text-sm font-medium text-gray-700 mb-1.5">
              Client <span className="text-red-500">*</span>
            </label>
            <select name="company_id" required defaultValue={company_id ?? ''} className="input">
              <option value="">— Select a client —</option>
              {companies?.map(c => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>
          </div>

          {/* Template */}
          {templates && templates.length > 0 && (
            <div className="col-span-2">
              <label className="block text-sm font-medium text-gray-700 mb-1.5">Start from a template</label>
              <select name="template_id" defaultValue="" className="input w-full">
                <option value="">— none —</option>
                {templates.map(t => (
                  <option key={t.id} value={t.id}>{t.name}</option>
                ))}
              </select>
              <p className="text-xs text-gray-400 mt-1">
                Creates the template&rsquo;s tasks, with due dates counted from the start date below.
              </p>
            </div>
          )}

          {/* Project Name */}
          <div className="col-span-2">
            <label className="block text-sm font-medium text-gray-700 mb-1.5">
              Project Name <span className="text-red-500">*</span>
            </label>
            <input
              name="name"
              required
              className="input"
              placeholder="e.g. Website Redesign, SEO Retainer Q3"
            />
          </div>

          {/* Type + Stage */}
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1.5">Type</label>
            <select name="type" className="input">
              <option value="project">One-off Project</option>
              <option value="retainer">Retainer</option>
            </select>
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1.5">Stage</label>
            <select name="stage" className="input">
              {PROJECT_STAGES.map(s => (
                <option key={s.value} value={s.value}>{s.label}</option>
              ))}
            </select>
          </div>

          {/* Dates */}
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1.5">Start Date</label>
            <input name="start_date" type="date" className="input" />
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1.5">End / Due Date</label>
            <input name="end_date" type="date" className="input" />
          </div>

          {/* Assigned To */}
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1.5">Assigned To</label>
            <select name="assigned_to" className="input">
              <option value="">— Unassigned —</option>
              {users?.map(u => (
                <option key={u.id} value={u.id}>{u.full_name}</option>
              ))}
            </select>
          </div>

          {/* Retainer caps (shown always, optional) */}
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1.5">
              Monthly Hours Cap
              <span className="text-gray-400 font-normal ml-1 text-xs">(retainers)</span>
            </label>
            <input
              name="monthly_hours_cap"
              type="number"
              min="0"
              step="1"
              className="input"
              placeholder="e.g. 20"
            />
          </div>

          {/* Bill hours to the client */}
          <div className="col-span-2">
            <label className="block text-sm font-medium text-gray-700 mb-1.5">Bill hours to the client</label>
            <select name="bill_hours" defaultValue="false" className="input">
              <option value="false">No: fixed price or covered by a plan</option>
              <option value="true">Yes: bill hours at the hourly rate</option>
            </select>
            <p className="text-xs text-gray-400 mt-1.5">
              When No, time on this project counts as internal cost only and adds nothing to Billing.
            </p>
          </div>

          {/* Description */}
          <div className="col-span-2">
            <label className="block text-sm font-medium text-gray-700 mb-1.5">Description</label>
            <textarea
              name="description"
              rows={3}
              className="input resize-none"
              placeholder="Brief overview of the project scope…"
            />
          </div>
        </div>

        <div className="flex items-center gap-3 pt-2">
          <button
            type="submit"
            className="bg-[#E8611A] hover:bg-[#d45516] text-white text-sm font-semibold px-5 py-2.5 rounded-lg transition"
          >
            Create Project
          </button>
          <Link href="/projects" className="text-sm text-gray-500 hover:text-gray-700">
            Cancel
          </Link>
        </div>
      </form>
    </div>
  )
}
