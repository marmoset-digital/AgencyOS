import { createClient } from '@/lib/supabase/server'
import { notFound } from 'next/navigation'
import Link from 'next/link'
import ArchiveButton from '@/components/ArchiveButton'
import SaveAsTemplateButton from '@/components/SaveAsTemplateButton'
import TaskBoard from './TaskBoard'
import RecurringTemplates from './RecurringTemplates'
import ProjectTeam from './ProjectTeam'
import ClientData, { type ResourceLink, type CustomField } from '@/components/ClientData'
import type { FieldDefinition } from '@/app/actions/customFields'
import ApprovalRequester, { type ApprovalContact, type ApprovalItem, type ApprovalLink } from '@/components/ApprovalRequester'
import StageSelect from './StageSelect'
import BillHoursSelect from './BillHoursSelect'
import type { Subtask } from '@/types/subtask'
import type { TaskComment } from '@/types/comment'
import type { RecurringTemplate } from '@/types/recurring'
import { generateDueForProject } from '@/lib/recurring'

function formatMinutes(m: number) {
  if (!m) return '0m'
  const h = Math.floor(m / 60)
  const mm = m % 60
  return h ? (mm ? `${h}h ${mm}m` : `${h}h`) : `${mm}m`
}

interface Person { id: string; full_name: string; role?: string | null }

export default async function ProjectDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams: Promise<{ task?: string }>
}) {
  const { id } = await params
  const { task: taskParam } = await searchParams
  const supabase = await createClient()

  // ── Wave 0: mutually independent ─────────────────────────────────────────
  const [{ data: { user } }, { data: project }, { data: templates }] = await Promise.all([
    supabase.auth.getUser(),
    supabase
      .from('projects')
      .select(`
        *,
        companies:company_id ( id, name, status, website ),
        assigned_user:assigned_to ( id, full_name, role )
      `)
      .eq('id', id)
      .single(),
    supabase
      .from('recurring_task_templates')
      .select('*')
      .eq('project_id', id)
      .order('created_at', { ascending: true }),
  ])

  if (!project) notFound()

  // Generate due recurring tasks BEFORE reading tasks so new ones show up now.
  // Templates are already loaded above, so this costs nothing when none are due.
  try {
    await generateDueForProject(supabase, id, user?.id ?? null, (templates ?? []) as RecurringTemplate[])
  } catch {
    // never let recurring generation break the page
  }

  // ── Wave 1: everything needing only id / user / project ──────────────────
  const [
    { data: tasks },
    { data: users },
    { data: memberRows },
    { data: links },
    { data: fields },
    { data: contacts },
    { data: approvalRows },
    { data: timeLogs },
    { data: activeTimer },
    { data: fieldDefs },
  ] = await Promise.all([
    supabase.from('tasks').select(`*, assignee:assignee_id ( id, full_name )`).eq('project_id', id).order('created_at', { ascending: true }),
    supabase.from('users').select('id, full_name, role').order('full_name', { ascending: true }),
    supabase.from('project_members').select('user:user_id ( id, full_name, role )').eq('project_id', id),
    supabase.from('resource_links').select('id, label, url').eq('entity_type', 'project').eq('entity_id', id).order('created_at', { ascending: true }),
    supabase.from('custom_fields').select('id, label, value, definition_id').eq('entity_type', 'project').eq('entity_id', id).order('created_at', { ascending: true }),
    supabase.from('contacts').select('id, first_name, last_name, is_primary').eq('company_id', project.company_id).order('is_primary', { ascending: false }),
    supabase.from('approvals').select('id, token, title, status, task_id, contact_id, signed_name, decision_comment, decided_at').eq('project_id', id).order('created_at', { ascending: true }),
    supabase.from('time_logs').select('id, task_id, duration_minutes, is_billable').eq('project_id', id),
    supabase.from('active_timers').select('*').eq('user_id', user?.id ?? '00000000-0000-0000-0000-000000000000').maybeSingle(),
    supabase.from('custom_field_definitions').select('id, entity_type, label, field_type, options, required, sort_order').eq('entity_type', 'project').order('sort_order', { ascending: true }).order('created_at', { ascending: true }),
  ])

  const members = (((memberRows ?? []) as unknown as { user: Person | Person[] | null }[])
    .map(r => (Array.isArray(r.user) ? r.user[0] : r.user))
    .filter(Boolean)) as Person[]

  // Assignee/mention list = the project's team (members + manager). Fallback to all
  // users if the project has no team set yet, so tasks are always assignable.
  const assigneeMap = new Map<string, Person>()
  for (const m of members) assigneeMap.set(m.id, m)
  if (project.assigned_user) assigneeMap.set(project.assigned_user.id, project.assigned_user as Person)
  let assigneeList = [...assigneeMap.values()]
  if (assigneeList.length === 0) assigneeList = (users ?? []) as Person[]

  const taskIds = (tasks ?? []).map(t => t.id)

  // ── Wave 2: needs taskIds ────────────────────────────────────────────────
  const subtasksByTask: Record<string, Subtask[]> = {}
  const commentsByTask: Record<string, TaskComment[]> = {}
  if (taskIds.length > 0) {
    const [{ data: subtasks }, { data: comments }] = await Promise.all([
      supabase.from('subtasks').select('*').in('task_id', taskIds).order('sort_order', { ascending: true }).order('created_at', { ascending: true }),
      supabase.from('comments').select('*, author:author_id ( full_name )').eq('entity_type', 'task').in('entity_id', taskIds).order('created_at', { ascending: true }),
    ])
    for (const st of (subtasks ?? []) as Subtask[]) {
      (subtasksByTask[st.task_id] ??= []).push(st)
    }
    for (const c of (comments ?? []) as TaskComment[]) {
      (commentsByTask[c.entity_id] ??= []).push(c)
    }
  }

  const approvalsByTask: Record<string, ApprovalItem[]> = {}
  const projectApprovals: ApprovalItem[] = []
  for (const a of (approvalRows ?? []) as (ApprovalItem & { task_id: string | null })[]) {
    if (a.task_id) (approvalsByTask[a.task_id] ??= []).push(a)
    else projectApprovals.push(a)
  }

  // Aggregate time
  const minutesByTask: Record<string, number> = {}
  let totalMinutes = 0
  let billableMinutes = 0
  for (const log of timeLogs ?? []) {
    if (log.task_id) {
      minutesByTask[log.task_id] = (minutesByTask[log.task_id] ?? 0) + log.duration_minutes
    }
    totalMinutes += log.duration_minutes
    if (log.is_billable) billableMinutes += log.duration_minutes
  }

  // Stats
  const totalTasks = tasks?.length ?? 0
  const doneTasks = tasks?.filter(t => t.status === 'done').length ?? 0
  const progress = totalTasks > 0 ? Math.round((doneTasks / totalTasks) * 100) : 0

  const formattedStart = project.start_date
    ? new Date(project.start_date).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' })
    : null
  const formattedEnd = project.end_date
    ? new Date(project.end_date).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' })
    : null

  return (
    <div className="p-8">
      {/* Breadcrumb */}
      <div className="flex items-center gap-2 text-sm text-gray-400 mb-5">
        <Link href="/projects" className="hover:text-gray-600">Projects</Link>
        <span>/</span>
        {project.companies && (
          <>
            <Link href={`/clients/${project.companies.id}`} className="hover:text-gray-600">
              {project.companies.name}
            </Link>
            <span>/</span>
          </>
        )}
        <span className="text-gray-700 font-medium">{project.name}</span>
      </div>

      {/* Header */}
      <div className="flex items-start justify-between mb-6">
        <div className="flex-1">
          <div className="flex items-center gap-3 mb-1">
            <h1 className="text-2xl font-bold text-gray-900">{project.name}</h1>
            <StageSelect projectId={id} stage={project.stage} />
            <span className="px-2.5 py-1 rounded-full text-xs font-medium bg-gray-100 text-gray-600 capitalize">
              {project.type === 'retainer' ? '🔁 Retainer' : '📌 One-off'}
            </span>
          </div>
          {project.description && (
            <p className="text-gray-500 text-sm">{project.description}</p>
          )}
        </div>

        <div className="flex items-center gap-2 ml-4">
          <Link
            href={`/projects/${id}/edit`}
            className="border border-gray-200 hover:border-gray-300 text-gray-600 hover:text-gray-900 text-sm font-medium px-4 py-2 rounded-lg transition"
          >
            Edit
          </Link>
          <SaveAsTemplateButton projectId={id} projectName={project.name} />
          <ArchiveButton kind="project" id={id} archived={!!project.archived_at} name={project.name} />
        </div>
      </div>

      {/* Meta cards */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-4 mb-8">
        <div className="bg-white rounded-xl border border-gray-200 p-4">
          <div className="text-xs text-gray-400 mb-1">Client</div>
          <div className="font-medium text-gray-900 text-sm">
            {project.companies ? (
              <Link href={`/clients/${project.companies.id}`} className="text-[#E8611A] hover:underline">
                {project.companies.name}
              </Link>
            ) : '—'}
          </div>
        </div>

        <div className="bg-white rounded-xl border border-gray-200 p-4">
          <div className="text-xs text-gray-400 mb-1">Manager</div>
          <div className="font-medium text-gray-900 text-sm">
            {project.assigned_user?.full_name ?? <span className="text-gray-400">Unassigned</span>}
          </div>
        </div>

        <div className="bg-white rounded-xl border border-gray-200 p-4">
          <div className="text-xs text-gray-400 mb-1">Timeline</div>
          <div className="font-medium text-gray-900 text-sm">
            {formattedStart && formattedEnd
              ? `${formattedStart} → ${formattedEnd}`
              : formattedEnd
                ? `Due ${formattedEnd}`
                : formattedStart
                  ? `Started ${formattedStart}`
                  : <span className="text-gray-400">No dates set</span>}
          </div>
        </div>

        <div className="bg-white rounded-xl border border-gray-200 p-4">
          <div className="text-xs text-gray-400 mb-2">Progress</div>
          <div className="flex items-center gap-2">
            <div className="flex-1 bg-gray-100 rounded-full h-2">
              <div
                className="bg-[#E8611A] h-2 rounded-full transition-all"
                style={{ width: `${progress}%` }}
              />
            </div>
            <span className="text-sm font-semibold text-gray-700">{progress}%</span>
          </div>
          <div className="text-xs text-gray-400 mt-1">{doneTasks} of {totalTasks} tasks done</div>
        </div>

        <div className="bg-white rounded-xl border border-gray-200 p-4">
          <div className="text-xs text-gray-400 mb-1">Time Logged</div>
          <div className="font-semibold text-gray-900 text-sm">{formatMinutes(totalMinutes)}</div>
          <div className="text-xs text-gray-400 mt-1">{formatMinutes(billableMinutes)} billable</div>
          <BillHoursSelect projectId={id} billHours={project.bill_hours === true} />
        </div>
      </div>

      {/* Team */}
      <ProjectTeam
        projectId={id}
        members={members}
        allUsers={(users ?? []) as Person[]}
        managerId={project.assigned_to ?? null}
      />

      {/* Docs & Links + Custom Fields */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 mb-8">
        <ClientData
          entityType="project"
          entityId={id}
          links={(links ?? []) as ResourceLink[]}
          fields={((fields ?? []) as { id: string; label: string; value: string | null; definition_id: string | null }[]).map(f => ({ id: f.id, label: f.label, value: f.value, definitionId: f.definition_id }))}
          definitions={(fieldDefs ?? []) as FieldDefinition[]}
        />
      </div>

      {/* Whole-project sign-off */}
      <div className="bg-white rounded-xl border border-gray-200 p-6 mb-8">
        <h2 className="font-semibold text-gray-900 mb-1">Project sign-off</h2>
        <p className="text-sm text-gray-500 mb-3">Send the client a link to approve the whole project (e.g. a proposal). Task-level approvals live on each task.</p>
        <ApprovalRequester
          scope="project"
          projectId={id}
          companyId={project.company_id}
          defaultTitle={`${project.name} — sign-off`}
          contacts={(contacts ?? []) as ApprovalContact[]}
          approvals={projectApprovals}
          links={(links ?? []) as ApprovalLink[]}
        />
      </div>

      {/* Retainer caps */}
      {project.type === 'retainer' && (project.monthly_hours_cap || project.monthly_tasks_cap) && (
        <div className="flex items-center gap-4 mb-6 bg-blue-50 border border-blue-200 rounded-xl px-5 py-3 text-sm text-blue-700">
          <span>📋 Retainer caps this month:</span>
          {project.monthly_hours_cap && (
            <span className="font-medium">{project.monthly_hours_cap} hours</span>
          )}
          {project.monthly_tasks_cap && (
            <span className="font-medium">{project.monthly_tasks_cap} tasks</span>
          )}
        </div>
      )}

      {/* Tasks section */}
      <div>
        <h2 className="text-lg font-semibold text-gray-900 mb-4">Tasks</h2>
        <TaskBoard
          tasks={(tasks ?? []) as never}
          initialTaskId={taskParam}
          projectId={id}
          companyId={project.company_id}
          users={assigneeList as never}
          minutesByTask={minutesByTask}
          activeTimer={(activeTimer ?? null) as never}
          subtasksByTask={subtasksByTask as never}
          commentsByTask={commentsByTask as never}
          currentUserId={user?.id ?? ''}
          contacts={(contacts ?? []) as ApprovalContact[]}
          approvalsByTask={approvalsByTask}
          projectLinks={(links ?? []) as ApprovalLink[]}
          billHours={project.bill_hours === true}
        />
      </div>

      {/* Recurring tasks */}
      <RecurringTemplates
        templates={(templates ?? []) as RecurringTemplate[]}
        projectId={id}
        companyId={project.company_id}
        users={assigneeList as never}
      />
    </div>
  )
}
