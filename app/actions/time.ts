'use server'

import { createClient } from '@/lib/supabase/server'
import { revalidatePath } from 'next/cache'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { ActiveTimer } from '@/types/time'

// Revalidate the project board for project work, or the tasks views for
// standalone (project-less) tasks.
function revalidateFor(projectId: string | null) {
  if (projectId) revalidatePath(`/projects/${projectId}`)
  else revalidatePath('/tasks')
}

// Internal helper: write a running timer's elapsed time to time_logs and remove it.
async function commitTimer(supabase: SupabaseClient, timer: ActiveTimer) {
  const startedMs = new Date(timer.started_at).getTime()
  const minutes = Math.max(1, Math.round((Date.now() - startedMs) / 60000))

  await supabase.from('time_logs').insert({
    task_id: timer.task_id ?? null,
    project_id: timer.project_id ?? null,
    user_id: timer.user_id,
    duration_minutes: minutes,
    description: timer.description ?? null,
    // No is_billable here: the database sets it from the project's
    // "Bill hours to the client" setting (migration 0028).
  })

  await supabase.from('active_timers').delete().eq('id', timer.id)
}

// ── Start a timer on a task ─────────────────────────────────
// projectId is null for standalone (internal) tasks.
export async function startTimer(taskId: string, projectId: string | null) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'Not authenticated' }

  // If a timer is already running for this user, stop & commit it first.
  const { data: existing } = await supabase
    .from('active_timers')
    .select('*')
    .eq('user_id', user.id)
    .maybeSingle()

  if (existing) await commitTimer(supabase, existing as ActiveTimer)

  const { error } = await supabase.from('active_timers').insert({
    user_id: user.id,
    task_id: taskId,
    project_id: projectId ?? null,
  })
  if (error) return { error: error.message }

  revalidateFor(projectId)
}

// ── Stop the current user's running timer ───────────────────
export async function stopTimer(projectId: string | null) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'Not authenticated' }

  const { data: timer } = await supabase
    .from('active_timers')
    .select('*')
    .eq('user_id', user.id)
    .maybeSingle()

  if (!timer) return { error: 'No running timer' }

  await commitTimer(supabase, timer as ActiveTimer)
  revalidateFor(projectId)
}

// ── Discard the current user's running timer WITHOUT logging any time ─────────
// For when you forgot to stop a timer and don't want the bogus elapsed time.
export async function discardTimer(projectId: string | null) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'Not authenticated' }
  await supabase.from('active_timers').delete().eq('user_id', user.id)
  revalidateFor(projectId)
}

// ── Log time manually ───────────────────────────────────────
export async function logTime(formData: FormData) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'Not authenticated' }

  const projectId = (formData.get('project_id') as string) || null
  const hours = parseInt((formData.get('hours') as string) || '0', 10) || 0
  const mins = parseInt((formData.get('minutes') as string) || '0', 10) || 0
  const duration = hours * 60 + mins
  if (duration <= 0) return { error: 'Enter a duration greater than zero' }

  // The tick starts at the project's "Bill hours to the client" setting. Only when the
  // person changes it is the entry marked as set by hand; otherwise it keeps following
  // the project, so a later change to the project's setting carries to it.
  const ticked = formData.get('is_billable') === 'on'
  let projectBills = false
  if (projectId) {
    const { data: project } = await supabase.from('projects').select('bill_hours').eq('id', projectId).maybeSingle()
    projectBills = project?.bill_hours === true
  }

  const payload: Record<string, unknown> = {
    task_id: (formData.get('task_id') as string) || null,
    project_id: projectId,
    user_id: user.id,
    duration_minutes: duration,
    description: (formData.get('description') as string) || null,
    is_billable: ticked,
    billable_set_by_hand: ticked !== projectBills,
  }
  const loggedAt = formData.get('logged_at') as string
  if (loggedAt) payload.logged_at = loggedAt

  const { error } = await supabase.from('time_logs').insert(payload)
  if (error) return { error: error.message }

  revalidateFor(projectId)
}

// ── Mark one time entry as billed to the client, or not ─────
// For the odd billable hour on a fixed-price project, or the reverse. An entry set
// back to its project's setting goes back to following the project.
export async function setTimeLogBillable(id: string, billable: boolean) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'Not authenticated' }

  const { data: log, error: readError } = await supabase
    .from('time_logs')
    .select('id, project_id, project:project_id ( bill_hours )')
    .eq('id', id)
    .maybeSingle()
  if (readError) return { error: readError.message }
  if (!log) return { error: 'Time entry not found' }
  if (!log.project_id) return { error: 'Time on an internal task has no client to bill' }

  const project = log.project as unknown as { bill_hours: boolean } | { bill_hours: boolean }[] | null
  const projectBills = (Array.isArray(project) ? project[0]?.bill_hours : project?.bill_hours) === true

  const { error } = await supabase
    .from('time_logs')
    .update({ is_billable: billable, billable_set_by_hand: billable !== projectBills })
    .eq('id', id)
  if (error) return { error: error.message }

  revalidatePath('/time')
  revalidatePath('/invoices')
  revalidatePath(`/projects/${log.project_id}`)
}

// ── Delete a time log ───────────────────────────────────────
export async function deleteTimeLog(id: string, projectId: string | null) {
  const supabase = await createClient()
  const { error } = await supabase.from('time_logs').delete().eq('id', id)
  if (error) return { error: error.message }
  revalidateFor(projectId)
}
