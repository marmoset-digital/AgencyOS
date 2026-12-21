'use server'

import { createClient } from '@/lib/supabase/server'
import { redirect } from 'next/navigation'
import { revalidatePath } from 'next/cache'
import { applyTemplateToProject } from '@/app/actions/projectTemplates'

// ── Create Project ──────────────────────────────────────────
// ── Archive / restore ─────────────────────────────────────────────
// Never hard-deleted: projects cascade to tasks, time logs, members and files.
export async function archiveProject(id: string) {
  const supabase = await createClient()
  const { error } = await supabase.from('projects').update({ archived_at: new Date().toISOString() }).eq('id', id)
  if (error) return { error: error.message }
  revalidatePath('/projects')
  revalidatePath(`/projects/${id}`)
  return { ok: true as const }
}

export async function unarchiveProject(id: string) {
  const supabase = await createClient()
  const { error } = await supabase.from('projects').update({ archived_at: null }).eq('id', id)
  if (error) return { error: error.message }
  revalidatePath('/projects')
  revalidatePath(`/projects/${id}`)
  return { ok: true as const }
}

export async function createProject(formData: FormData) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'Not authenticated' }

  const payload = {
    company_id: formData.get('company_id') as string,
    name: formData.get('name') as string,
    description: (formData.get('description') as string) || null,
    type: (formData.get('type') as string) || 'project',
    stage: (formData.get('stage') as string) || 'quote_sent',
    start_date: (formData.get('start_date') as string) || null,
    end_date: (formData.get('end_date') as string) || null,
    monthly_hours_cap: formData.get('monthly_hours_cap') ? parseInt(formData.get('monthly_hours_cap') as string) : null,
    monthly_tasks_cap: formData.get('monthly_tasks_cap') ? parseInt(formData.get('monthly_tasks_cap') as string) : null,
    assigned_to: (formData.get('assigned_to') as string) || null,
    // Off unless the form says yes: most work is fixed price, so hours are not billed.
    bill_hours: formData.get('bill_hours') === 'true',
    created_by: user.id,
  }

  if (!payload.company_id || !payload.name) {
    return { error: 'Company and project name are required' }
  }

  const { data, error } = await supabase
    .from('projects')
    .insert(payload)
    .select('id')
    .single()

  if (error) return { error: error.message }

  // Seed the project's team with its manager, so the assignee is a member by default.
  if (payload.assigned_to) {
    await supabase.from('project_members').insert({ project_id: data.id, user_id: payload.assigned_to })
  }

  // Lay down the template's tasks, dated from this project's start date.
  // Best-effort: a template problem must never cost you the project you just made.
  const templateId = (formData.get('template_id') as string) || ''
  if (templateId) {
    await applyTemplateToProject(templateId, data.id, payload.company_id, payload.start_date, user.id)
  }

  redirect(`/projects/${data.id}`)
}

// ── Update Project ──────────────────────────────────────────
export async function updateProject(id: string, formData: FormData) {
  const supabase = await createClient()

  const payload: Record<string, unknown> = {
    name: formData.get('name') as string,
    description: (formData.get('description') as string) || null,
    type: formData.get('type') as string,
    stage: formData.get('stage') as string,
    start_date: (formData.get('start_date') as string) || null,
    end_date: (formData.get('end_date') as string) || null,
    monthly_hours_cap: formData.get('monthly_hours_cap') ? parseInt(formData.get('monthly_hours_cap') as string) : null,
    monthly_tasks_cap: formData.get('monthly_tasks_cap') ? parseInt(formData.get('monthly_tasks_cap') as string) : null,
    assigned_to: (formData.get('assigned_to') as string) || null,
  }
  // Only when the form carries the setting, so a form without it never switches it off.
  if (formData.has('bill_hours')) payload.bill_hours = formData.get('bill_hours') === 'true'

  const { error } = await supabase.from('projects').update(payload).eq('id', id)
  if (error) return { error: error.message }

  redirect(`/projects/${id}`)
}

// ── Bill hours to the client: yes or no (quick action) ──────
// The database carries the change to the project's time entries, except entries a
// person set by hand (migration 0028). Changes figures in Agency OS only.
export async function setProjectBillHours(id: string, billHours: boolean) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'Not authenticated' }

  const { error } = await supabase.from('projects').update({ bill_hours: billHours }).eq('id', id)
  if (error) return { error: error.message }

  revalidatePath(`/projects/${id}`)
  revalidatePath('/invoices')
  revalidatePath('/time')
}

// ── Update Project Stage (quick action) ─────────────────────
export async function updateProjectStage(id: string, stage: string) {
  const supabase = await createClient()
  const { error } = await supabase.from('projects').update({ stage }).eq('id', id)
  if (error) return { error: error.message }
  revalidatePath(`/projects/${id}`)
  revalidatePath('/projects')
}

// ── Create Task ─────────────────────────────────────────────
export async function createTask(formData: FormData) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'Not authenticated' }

  const projectId = formData.get('project_id') as string
  const payload = {
    project_id: projectId,
    company_id: (formData.get('company_id') as string) || null,
    title: formData.get('title') as string,
    description: (formData.get('description') as string) || null,
    assignee_id: (formData.get('assignee_id') as string) || null,
    due_date: (formData.get('due_date') as string) || null,
    priority: (formData.get('priority') as string) || 'medium',
    status: 'todo',
    time_estimate: formData.get('time_estimate') ? parseInt(formData.get('time_estimate') as string) : null,
    requires_approval: formData.get('requires_approval') === 'on',
    created_by: user.id,
  }

  if (!payload.title) return { error: 'Task title is required' }

  const { error } = await supabase.from('tasks').insert(payload)
  if (error) return { error: error.message }

  revalidatePath(`/projects/${projectId}`)
}

// ── Update Task Status ──────────────────────────────────────
export async function updateTaskStatus(taskId: string, status: string, projectId: string | null) {
  const supabase = await createClient()
  const { error } = await supabase.from('tasks').update({ status }).eq('id', taskId)
  if (error) return { error: error.message }
  if (projectId) revalidatePath(`/projects/${projectId}`)
  revalidatePath('/tasks')
}

// ── Update Task ─────────────────────────────────────────────
export async function updateTask(taskId: string, projectId: string, formData: FormData) {
  const supabase = await createClient()

  const payload = {
    title: formData.get('title') as string,
    description: (formData.get('description') as string) || null,
    assignee_id: (formData.get('assignee_id') as string) || null,
    due_date: (formData.get('due_date') as string) || null,
    priority: (formData.get('priority') as string) || 'medium',
    status: (formData.get('status') as string) || 'todo',
    time_estimate: formData.get('time_estimate') ? parseInt(formData.get('time_estimate') as string) : null,
  }

  const { error } = await supabase.from('tasks').update(payload).eq('id', taskId)
  if (error) return { error: error.message }

  revalidatePath(`/projects/${projectId}`)
  redirect(`/projects/${projectId}`)
}

// ── Delete Task ─────────────────────────────────────────────
export async function deleteTask(taskId: string, projectId: string) {
  const supabase = await createClient()
  const { error } = await supabase.from('tasks').delete().eq('id', taskId)
  if (error) return { error: error.message }
  revalidatePath(`/projects/${projectId}`)
}
