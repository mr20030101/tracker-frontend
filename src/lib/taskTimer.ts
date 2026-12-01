import { supabase } from './api'
import type { TeamProgram } from './teamFeatures'

// Each task has a timer: it starts by itself when a contributor logs a task that's in progress,
// they can start and pause it by hand, and it stops once the task is no longer in progress. The
// database keeps the times on its own clock and runs one timer per person at a time
// (task_submissions_timer in supabase/migrations/20261024_task_timers.sql).

export interface TimedTask {
  timer_started_at?: string | null
  timer_elapsed_seconds?: number
}

export function isTimerRunning(task: TimedTask): boolean {
  return Boolean(task.timer_started_at)
}

/** Seconds spent on the task so far, counting the current run if it's going. */
export function timerSeconds(task: TimedTask, now = Date.now()): number {
  const banked = task.timer_elapsed_seconds ?? 0
  const running = task.timer_started_at
    ? Math.max(0, Math.floor((now - new Date(task.timer_started_at).getTime()) / 1000))
    : 0
  return banked + running
}

/** 75 -> '1:15', 3725 -> '1:02:05'. */
export function formatTimer(seconds: number): string {
  const h = Math.floor(seconds / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  const s = String(seconds % 60).padStart(2, '0')
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`
}

/** Starts or pauses a task's timer. Starting one pauses any other the person has running. */
export async function setTaskTimer(submissionId: number, running: boolean): Promise<void> {
  // Any value starts it: the database replaces it with its own time.
  const { error } = await supabase
    .from('task_submissions')
    .update({ timer_started_at: running ? new Date().toISOString() : null })
    .eq('id', submissionId)
  if (error) throw error
}

/**
 * Sets the time on a task's timer. Leads and admins can set any time; an RST contributor any time on
 * their own tasks, and any other contributor can only lower their own.
 */
export async function setTaskTimerSeconds(submissionId: number, seconds: number): Promise<void> {
  const { error } = await supabase.rpc('set_task_timer_seconds', { p_submission_id: submissionId, p_seconds: seconds })
  if (error) throw error
}

/**
 * How a viewer may correct a task's time, mirroring set_task_timer_seconds: the database has the
 * final say. `viewerProgram` is the viewer's own team's: RST contributors enter their time by hand.
 */
export function timeEditMode(
  viewer: { id: string; role: string } | null | undefined,
  taskUserId: string | null,
  viewerProgram?: TeamProgram | null,
): 'any' | 'lower' | undefined {
  if (!viewer) return undefined
  if (viewer.role === 'admin') return 'any'
  if (taskUserId && taskUserId === viewer.id) return viewer.role === 'contributor' && viewerProgram === 'rst' ? 'any' : 'lower'
  if ((viewer.role === 'lead' || viewer.role === 'team_manager') && taskUserId) return 'any'
  return undefined
}

/** A time in seconds as the task form's hour and minute fields; zero reads as blank minutes and hours. */
export function taskTimeFields(seconds: number): { time_hours: string; time_minutes: string } {
  if (seconds <= 0) return { time_hours: '', time_minutes: '' }
  return { time_hours: String(Math.floor(seconds / 3600)), time_minutes: String(Math.floor((seconds % 3600) / 60)) }
}

/**
 * The seconds in the task form's hour and minute fields (blank is 0), or null when they aren't
 * whole hours and minutes 0–59, or come to more than 24 hours (set_task_timer_seconds' limit).
 */
export function parseTaskTime(hours: string, minutes: string): number | null {
  const h = hours.trim() === '' ? 0 : Number(hours)
  const m = minutes.trim() === '' ? 0 : Number(minutes)
  if (!Number.isInteger(h) || !Number.isInteger(m) || h < 0 || m < 0 || m > 59) return null
  const seconds = h * 3600 + m * 60
  return seconds > 86400 ? null : seconds
}
