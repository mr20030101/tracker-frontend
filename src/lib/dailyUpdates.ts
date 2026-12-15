import { supabase } from './api'

// Daily Updates (supabase/migrations/20261216_lead_daily_updates.sql): a lead's end-of-day report and
// overtime log, at most one of each per day. A lead writes their own, for today or an earlier day;
// admins and team managers read them.

export interface EodReport {
  id: number
  lead_id: string
  date: string
  body: string
  created_at: string
  updated_at: string
}

export interface OvertimeLog {
  id: number
  lead_id: string
  date: string
  hours: number
  notes: string
  created_at: string
  updated_at: string
}

export const EOD_MAX_LENGTH = 5000
export const OVERTIME_NOTES_MAX_LENGTH = 2000
export const OVERTIME_MAX_HOURS = 24

// The calendar follows the app's Tuesday–Monday week, so Sunday and Monday (the rest days, when
// any work is overtime) sit together at the end of each row.
export const CALENDAR_WEEKDAYS = ['Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun', 'Mon'] as const

/** Day of the week for a yyyy-mm-dd date: 0 = Sunday … 6 = Saturday. */
export function weekdayOf(iso: string): number {
  return new Date(`${iso}T00:00:00Z`).getUTCDay()
}

/** Sunday and Monday: leads' rest days, so work on them is logged as overtime. */
export function isRestDay(iso: string): boolean {
  const day = weekdayOf(iso)
  return day === 0 || day === 1
}

function isoOf(year: number, monthIndex: number, day: number): string {
  return new Date(Date.UTC(year, monthIndex, day)).toISOString().slice(0, 10)
}

/** 'yyyy-mm' for a yyyy-mm-dd date. */
export function monthOf(iso: string): string {
  return iso.slice(0, 7)
}

/** The month before or after a 'yyyy-mm' month. */
export function shiftMonth(month: string, by: number): string {
  const [year, m] = month.split('-').map(Number)
  return isoOf(year, m - 1 + by, 1).slice(0, 7)
}

/** First and last day (yyyy-mm-dd) of a 'yyyy-mm' month. */
export function monthBounds(month: string): { from: string; to: string } {
  const [year, m] = month.split('-').map(Number)
  return { from: isoOf(year, m - 1, 1), to: isoOf(year, m, 0) }
}

/** 'December 2026' */
export function monthLabel(month: string): string {
  return new Date(`${month}-01T00:00:00Z`).toLocaleDateString(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' })
}

/** 'Tuesday, 15 December' style label for a yyyy-mm-dd date, in the visitor's own format. */
export function dayLabel(iso: string): string {
  return new Date(`${iso}T00:00:00Z`).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })
}

/**
 * The month as whole Tuesday–Monday weeks: each row is seven yyyy-mm-dd dates, with null for the
 * days before the 1st and after the last.
 */
export function calendarWeeks(month: string): (string | null)[][] {
  const { from, to } = monthBounds(month)
  const lastDay = Number(to.slice(8))
  // How many blanks before the 1st: Tuesday is the first column.
  const lead = (weekdayOf(from) - 2 + 7) % 7
  const cells: (string | null)[] = Array.from({ length: lead }, () => null)
  for (let day = 1; day <= lastDay; day++) cells.push(`${month}-${String(day).padStart(2, '0')}`)
  while (cells.length % 7 !== 0) cells.push(null)
  const weeks: (string | null)[][] = []
  for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7))
  return weeks
}

/** Whether a typed hours value is a usable overtime amount: above 0, at most 24, in quarter hours. */
export function validOvertimeHours(hours: number): boolean {
  return Number.isFinite(hours) && hours > 0 && hours <= OVERTIME_MAX_HOURS && Number.isInteger(hours * 4)
}

/** '1.5 h', '8 h' */
export function formatHours(hours: number): string {
  return `${Number(hours.toFixed(2))} h`
}

/** Changed a minute or more after it was first saved. */
export function wasEdited(entry: { created_at: string; updated_at: string }): boolean {
  return new Date(entry.updated_at).getTime() - new Date(entry.created_at).getTime() >= 60_000
}

export async function fetchDailyUpdates(leadId: string, month: string): Promise<{ eods: EodReport[]; overtime: OvertimeLog[] }> {
  const { from, to } = monthBounds(month)
  const [eods, overtime] = await Promise.all([
    supabase.from('lead_eod_reports').select('*').eq('lead_id', leadId).gte('date', from).lte('date', to).order('date'),
    supabase.from('lead_overtime_logs').select('*').eq('lead_id', leadId).gte('date', from).lte('date', to).order('date'),
  ])
  if (eods.error) throw eods.error
  if (overtime.error) throw overtime.error
  return {
    eods: (eods.data ?? []) as EodReport[],
    // numeric comes back as a string.
    overtime: ((overtime.data ?? []) as OvertimeLog[]).map((row) => ({ ...row, hours: Number(row.hours) })),
  }
}

/**
 * The lead's first EOD date, or null if they've never filed one. Days before it aren't flagged as
 * missing, so a lead who just started (or the month this page arrived) isn't a wall of red.
 */
export async function fetchFirstEodDate(leadId: string): Promise<string | null> {
  const { data, error } = await supabase.from('lead_eod_reports').select('date').eq('lead_id', leadId).order('date').limit(1)
  if (error) throw error
  return (data?.[0] as { date: string } | undefined)?.date ?? null
}

/** A past workday (Tuesday to Saturday), from the lead's first EOD on, with no EOD. Today isn't over yet, so it isn't flagged. */
export function isMissingEod(day: string, today: string, firstEod: string | null, hasEod: boolean): boolean {
  return !hasEod && firstEod !== null && day >= firstEod && day < today && !isRestDay(day)
}

export async function saveEodReport(leadId: string, date: string, body: string): Promise<void> {
  const { error } = await supabase
    .from('lead_eod_reports')
    .upsert({ lead_id: leadId, date, body: body.trim() }, { onConflict: 'lead_id,date' })
  if (error) throw error
}

export async function deleteEodReport(id: number): Promise<void> {
  const { error } = await supabase.from('lead_eod_reports').delete().eq('id', id)
  if (error) throw error
}

export async function saveOvertimeLog(leadId: string, date: string, hours: number, notes: string): Promise<void> {
  const { error } = await supabase
    .from('lead_overtime_logs')
    .upsert({ lead_id: leadId, date, hours, notes: notes.trim() }, { onConflict: 'lead_id,date' })
  if (error) throw error
}

export async function deleteOvertimeLog(id: number): Promise<void> {
  const { error } = await supabase.from('lead_overtime_logs').delete().eq('id', id)
  if (error) throw error
}

/** Active leads the signed-in admin or team manager can see (the database limits a team manager to their program). */
export async function fetchVisibleLeads(): Promise<{ id: string; name: string }[]> {
  const { data, error } = await supabase.from('profiles').select('id, name').eq('role', 'lead').eq('is_active', true).order('name')
  if (error) throw error
  return (data ?? []) as { id: string; name: string }[]
}
