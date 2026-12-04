import { supabase } from './api'
import type { RequestStatus, Stage, TaskRequest } from '../types'
import { sgMinutesSinceMidnight } from './week'
import { attendanceTimeLabel } from './attendanceWindow'
import type { TeamProgram } from './teamFeatures'

// TaskRequest is a union (ExtensionTaskRequest | ReclaimTaskRequest | BadVideoTaskRequest) — an interface can't
// `extends` a union (only object types/intersections), so this intersects instead. That still
// distributes correctly: TaskRequestWithContext is itself
// (ExtensionTaskRequest & Context) | (ReclaimTaskRequest & Context) | (BadVideoTaskRequest & Context), so `type` still narrows it.
export type TaskRequestWithContext = TaskRequest & {
  task_submission: {
    id: number
    task_id: string | null
    date: string | null
    status: string
    cb_email: string
    stage: Stage
    project: { name: string; code: string | null } | null
  } | null
  requester: { id: string; name: string; email: string; remotasks_id: string | null } | null
  // Null while pending, or when the viewer isn't allowed to read the reviewer's profile.
  reviewer: { id: string; name: string } | null
}

const REQUEST_SELECT =
  '*, task_submission:task_submissions(id, task_id, date, status, cb_email, stage, project:projects(name, code)), requester:profiles!task_extension_requests_requested_by_fkey(id, name, email, remotasks_id), reviewer:profiles!task_extension_requests_reviewed_by_fkey(id, name)'

/** One page of requests (25), newest first, filtered by status and type on the server. */
export async function fetchTaskRequestsPage(params: {
  status: RequestStatus | 'all'
  type: 'extension' | 'reclaim' | 'unclaim' | 'bad_video' | 'all'
  page: number
  pageSize: number
}): Promise<{ rows: TaskRequestWithContext[]; total: number }> {
  let query = supabase.from('task_requests').select(REQUEST_SELECT, { count: 'exact' })
  if (params.status !== 'all') query = query.eq('status', params.status)
  if (params.type !== 'all') query = query.eq('type', params.type)
  const from = (params.page - 1) * params.pageSize
  const { data, error, count } = await query.order('requested_at', { ascending: false }).order('id', { ascending: false }).range(from, from + params.pageSize - 1)
  if (error) throw error
  return { rows: data as TaskRequestWithContext[], total: count ?? 0 }
}

/** How many requests there are in each status (and overall), counted on the server without the rows. */
export async function fetchRequestStatusCounts(type: 'extension' | 'reclaim' | 'unclaim' | 'bad_video' | 'all'): Promise<Record<RequestStatus | 'all', number>> {
  const countFor = async (status: RequestStatus | 'all') => {
    let query = supabase.from('task_requests').select('id', { count: 'exact', head: true })
    if (status !== 'all') query = query.eq('status', status)
    if (type !== 'all') query = query.eq('type', type)
    const { count, error } = await query
    if (error) throw error
    return count ?? 0
  }
  const [all, pending, approved, denied] = await Promise.all([countFor('all'), countFor('pending'), countFor('approved'), countFor('denied')])
  return { all, pending, approved, denied }
}

/**
 * How many requests are waiting on a decision, out of the ones the caller can see — the same set
 * (and so the same number) as the Requests page's Pending tab, without downloading the rows.
 */
export async function fetchPendingRequestCount(): Promise<number> {
  const { count, error } = await supabase
    .from('task_requests')
    .select('id', { count: 'exact', head: true })
    .eq('status', 'pending')
  if (error) throw error
  return count ?? 0
}

export interface PendingRequestAlarmRow {
  id: number
  requested_by: string
  type: 'extension' | 'reclaim' | 'bad_video'
  requester: { name: string; email: string } | null
}

/** The pending requests a lead's alarm rings for: every one they can see but didn't send themselves. */
export async function fetchPendingRequestsForAlarm(meId: string): Promise<PendingRequestAlarmRow[]> {
  const { data, error } = await supabase
    .from('task_requests')
    .select('id, requested_by, type, requester:profiles!task_extension_requests_requested_by_fkey(name, email)')
    .eq('status', 'pending')
    .neq('requested_by', meId)
    .order('requested_at', { ascending: false })
  if (error) throw error
  return (data ?? []) as unknown as PendingRequestAlarmRow[]
}

// A request still pending this long is overdue: leads are reminded (a red Requests badge, a
// banner on the Requests page and a pill on the dashboard) until someone decides it.
export const OVERDUE_HOURS = 4

export function isOverdue(request: { status: string; requested_at: string }, now = Date.now()): boolean {
  return request.status === 'pending' && now - new Date(request.requested_at).getTime() >= OVERDUE_HOURS * 3_600_000
}

/** "45 min", "5 h", "2 days" — how long a request has been waiting. */
export function waitingFor(requestedAt: string, now = Date.now()): string {
  const minutes = Math.max(0, Math.floor((now - new Date(requestedAt).getTime()) / 60_000))
  if (minutes < 60) return `${minutes} min`
  const hours = Math.floor(minutes / 60)
  if (hours < 48) return `${hours} h`
  return `${Math.floor(hours / 24)} days`
}

/** Pending requests older than OVERDUE_HOURS, out of the ones the caller can see. */
export async function fetchOverdueRequestCount(): Promise<number> {
  const cutoff = new Date(Date.now() - OVERDUE_HOURS * 3_600_000).toISOString()
  const { count, error } = await supabase
    .from('task_requests')
    .select('id', { count: 'exact', head: true })
    .eq('status', 'pending')
    .lte('requested_at', cutoff)
  if (error) throw error
  return count ?? 0
}

// A lead's shift, in minutes after midnight, Singapore time. One that ends before it starts runs
// past midnight. A lead's contributors can only send extension and reclaim requests during it
// (bad-video reports go any time); the database checks the same (task_requests_within_lead_shift
// in supabase/migrations/20261023_bad_video_any_time.sql).
export interface Shift {
  startsMin: number
  endsMin: number
}

export interface RequestShift extends Shift {
  leadName: string
}

export function inShift(shift: Shift, now = Date.now()): boolean {
  const minutes = sgMinutesSinceMidnight(new Date(now))
  return shift.startsMin < shift.endsMin
    ? minutes >= shift.startsMin && minutes < shift.endsMin
    : minutes >= shift.startsMin || minutes < shift.endsMin
}

/** "6:00 AM – 2:00 PM". */
export function shiftLabel(shift: Shift): string {
  return `${attendanceTimeLabel(shift.startsMin)} – ${attendanceTimeLabel(shift.endsMin)}`
}

/** The caller's own lead's shift, or null when they have no lead or the lead hasn't set one. */
export async function fetchRequestShift(): Promise<RequestShift | null> {
  const { data, error } = await supabase.rpc('request_shift')
  if (error) throw error
  const row = ((data ?? []) as { lead_name: string; starts_min: number; ends_min: number }[])[0]
  return row ? { leadName: row.lead_name, startsMin: row.starts_min, endsMin: row.ends_min } : null
}

/** One lead's shift, for their profile, or null when they haven't set one. */
export async function fetchLeadShift(leadId: string): Promise<Shift | null> {
  const { data, error } = await supabase.rpc('lead_shift', { p_lead_id: leadId })
  if (error) throw error
  const row = ((data ?? []) as { starts_min: number; ends_min: number }[])[0]
  return row ? { startsMin: row.starts_min, endsMin: row.ends_min } : null
}

/** Sets a lead's shift; null clears it, so their contributors can send requests any time. */
export async function setLeadShift(leadId: string, shift: Shift | null): Promise<void> {
  const { error } = await supabase.rpc('set_lead_shift', {
    p_lead_id: leadId,
    p_starts_min: shift?.startsMin ?? null,
    p_ends_min: shift?.endsMin ?? null,
  })
  if (error) throw error
}

/**
 * An extension or reclaim request — both are self-service, with a required reason. The requester's
 * Remotask ID (from their profile) is recorded on the request, since it's what the lead files with Scale.
 */
export async function requestExtension(
  submissionId: number,
  requestedBy: string,
  reason: string,
  type: 'extension' | 'reclaim',
  remotasksId: string | null,
): Promise<void> {
  const { error } = await supabase.from('task_requests').insert({
    type,
    task_submission_id: submissionId,
    requested_by: requestedBy,
    reason: reason.trim(),
    remotasks_id: remotasksId,
  })
  if (error) throw error
}

/**
 * Records an extension, reclaim or unclaim the contributor filed themselves on the TASK ISSUES form
 * (Octet Mind) or the RST form (extension and reclaim), already approved. Called as the form opens.
 * A pending or denied request of the same type on the task becomes this one.
 */
export async function fileOwnTaskRequest(submissionId: number, type: 'extension' | 'reclaim' | 'unclaim', reason: string): Promise<void> {
  const { error } = await supabase.rpc('file_own_task_request', { p_submission_id: submissionId, p_type: type, p_reason: reason.trim() })
  if (error) throw error
}

/** Changes the reason on the caller's own extension or reclaim request while it's still pending. */
export async function editTaskRequest(id: number, reason: string): Promise<void> {
  const { error } = await supabase.rpc('edit_own_task_request', { p_request_id: id, p_reason: reason.trim() })
  if (error) throw error
}

export async function reportBadVideo(params: {
  submissionId: number
  requestedBy: string
  category: string
  frame: string
  workforce: 'REMOTE' | 'ONSITE'
  workforceName: string
}): Promise<void> {
  const { error } = await supabase.from('task_requests').insert({
    type: 'bad_video',
    task_submission_id: params.submissionId,
    requested_by: params.requestedBy,
    bad_video_category: params.category,
    bad_video_frame: params.frame,
    bad_video_workforce: params.workforce,
    bad_video_workforce_name: params.workforceName,
  })
  if (error) throw error
}

/** Only while still pending — enforced by RLS as well, this just avoids a confusing round-trip. */
export async function deleteTaskRequest(id: number): Promise<void> {
  const { error } = await supabase.from('task_requests').delete().eq('id', id)
  if (error) throw error
}

export async function reviewTaskRequest(
  id: number,
  status: Extract<RequestStatus, 'approved' | 'denied'>,
  reviewedBy: string,
): Promise<void> {
  const { error } = await supabase
    .from('task_requests')
    .update({ status, reviewed_by: reviewedBy, reviewed_at: new Date().toISOString() })
    .eq('id', id)
  if (error) throw error
}

/** Puts a reviewed request back to pending, for a lead who approved or denied it by mistake. It
 * doesn't take back a Scale form that was already filed. */
export async function reopenTaskRequest(id: number): Promise<void> {
  const { error } = await supabase.from('task_requests').update({ status: 'pending', reviewed_by: null, reviewed_at: null }).eq('id', id)
  if (error) throw error
}

export interface BulkResult {
  updated: number[]
  failed: { id: number; error: string }[]
}

/** Runs `run` on each id in parallel for a "select all, then..." bulk action. One failing id
 * doesn't stop the rest; `failed` says which ones didn't go through, so just those can be retried. */
async function runBulk(ids: number[], run: (id: number) => Promise<void>): Promise<BulkResult> {
  const results = await Promise.allSettled(ids.map(run))
  const updated: number[] = []
  const failed: { id: number; error: string }[] = []
  results.forEach((result, index) => {
    const id = ids[index]
    if (result.status === 'fulfilled') updated.push(id)
    else failed.push({ id, error: result.reason instanceof Error ? result.reason.message : String(result.reason) })
  })
  return { updated, failed }
}

/** Approves or denies several requests at once. See runBulk. */
export async function reviewTaskRequestsBulk(
  ids: number[],
  status: Extract<RequestStatus, 'approved' | 'denied'>,
  reviewedBy: string,
): Promise<BulkResult> {
  return runBulk(ids, (id) => reviewTaskRequest(id, status, reviewedBy))
}

/** Deletes (a lead/admin) or withdraws (a contributor's own pending ones) several requests at once. See runBulk. */
export async function deleteTaskRequestsBulk(ids: number[]): Promise<BulkResult> {
  return runBulk(ids, deleteTaskRequest)
}

// The Scale "Reclaim / Extend Request Form" a lead files with Remotasks itself once they've
// decided to approve — the actual mechanism that gets the contributor more time. Its own
// question ids, from the form's rendered HTML (Google Forms doesn't expose these any other way).
const EXTENSION_REQUEST_FORM_URL = 'https://docs.google.com/forms/d/e/1FAIpQLSe22XIQhzW65LsEe2Bf2v7hf2XqduZ8pxx0wJlMcDM4E9Kw5w/viewform'
const EXTENSION_FORM_ENTRY = {
  taskId: 'entry.1386331886',
  cbEmail: 'entry.157628758',
  remotaskId: 'entry.1874333467',
  taskLevel: 'entry.1887033664',
  projectName: 'entry.856308260',
  requestType: 'entry.1650689703',
  reason: 'entry.654618638',
  supportName: 'entry.1875363957',
}

// The form's own spelling of each answer: a prefilled value that doesn't match an option exactly is ignored.
const EXTENSION_FORM_TASK_LEVEL: Record<Stage, string> = { attempt: 'Attempt', l0: 'L0', l1: 'L1', l10: 'L10' }
// Our project names are longer ("Aloha OTS Mobile Group"), so they're matched on the key word.
// The Bad Video form below spells its options the same way, so it shares these.
const FORM_PROJECTS: { match: RegExp; option: string }[] = [
  { match: /aloha/i, option: 'Aloha' },
  { match: /yam/i, option: 'Sweet Yam' },
  { match: /ursa/i, option: 'Ursa Majoris' },
]
/** The form's option for one of our projects, or null when it isn't one the forms list. */
function formProjectOption(projectName: string | null): string | null {
  if (!projectName) return null
  return FORM_PROJECTS.find((p) => p.match.test(projectName))?.option ?? null
}

/** A name as the Scale forms write it: "Jay Anne R. Tan" becomes "Tan, Jay Anne R.". */
export function formSupportName(name: string | null): string | null {
  const trimmed = name?.trim().replace(/\s+/g, ' ')
  if (!trimmed) return null
  if (trimmed.includes(',')) return trimmed
  const parts = trimmed.split(' ')
  if (parts.length < 2) return trimmed
  const last = parts.pop()!
  return `${last}, ${parts.join(' ')}`
}

/** The name of the contributor's own lead, or null when they have no lead (or it can't be read). */
export async function fetchCbLeadName(cbUserId: string): Promise<string | null> {
  const { data: cb, error } = await supabase.from('profiles').select('lead_id').eq('id', cbUserId).maybeSingle()
  if (error) throw error
  if (!cb?.lead_id) return null
  const { data: lead, error: leadError } = await supabase.from('profiles').select('name').eq('id', cb.lead_id).maybeSingle()
  if (leadError) throw leadError
  return lead?.name ?? null
}

/** A link to the Reclaim/Extend form with as much of it prefilled as we have on hand. */
export function buildExtensionRequestFormUrl(params: {
  requestType: 'Extend' | 'Reclaim'
  taskId: string | null
  cbEmail: string | null
  remotaskId: string | null
  stage: Stage | null
  projectName: string | null
  reason: string | null
  /** The contributor's lead, who the request is filed under. */
  leadName: string | null
}): string {
  const query = new URLSearchParams({ usp: 'pp_url' })
  if (params.taskId) query.set(EXTENSION_FORM_ENTRY.taskId, params.taskId)
  if (params.stage) query.set(EXTENSION_FORM_ENTRY.taskLevel, EXTENSION_FORM_TASK_LEVEL[params.stage])
  if (params.cbEmail) query.set(EXTENSION_FORM_ENTRY.cbEmail, params.cbEmail)
  if (params.remotaskId) query.set(EXTENSION_FORM_ENTRY.remotaskId, params.remotaskId)
  const project = formProjectOption(params.projectName)
  if (project) query.set(EXTENSION_FORM_ENTRY.projectName, project)
  query.set(EXTENSION_FORM_ENTRY.requestType, params.requestType)
  if (params.reason) query.set(EXTENSION_FORM_ENTRY.reason, params.reason)
  const supportName = formSupportName(params.leadName)
  if (supportName) query.set(EXTENSION_FORM_ENTRY.supportName, supportName)
  return `${EXTENSION_REQUEST_FORM_URL}?${query.toString()}`
}

// Which form an extension or reclaim is filed on goes by the task's project:
//   Aloha OTS Tasking (RST), Aloha-OTS_Tasking  → the RST Task Extension Form (and Bad Video, see hasBadVideoForm)
//   Octet Mind, octet-mind                      → the TASK ISSUES form
//   Aloha OTS, Sweet Yam, others              → the Scale Reclaim / Extend form (and Bad Video)
// and, when it's given, by the contributor's team: an RST team files everything but Octet Mind on
// the RST form, whatever the project.
export type TimeRequestForm = 'scale' | 'rst' | 'task_issues'

const projectKey = (value: string | null | undefined) => (value ?? '').trim().toLowerCase().replace(/[\s_-]+/g, '')

/**
 * The form a task's extension or reclaim is filed on, from its project's code (or, without one, its
 * name), and the contributor's team program when it's known.
 */
export function timeRequestFormFor(
  project: { name: string; code?: string | null } | null | undefined,
  teamProgram?: TeamProgram | null,
): TimeRequestForm {
  const form = projectTimeRequestForm(project)
  return form === 'scale' && teamProgram === 'rst' ? 'rst' : form
}

/** What each form is called where a contributor or lead is told which one opens. */
export const TIME_REQUEST_FORM_NAMES: Record<TimeRequestForm, string> = {
  scale: 'Scale form',
  rst: 'RST extension form',
  task_issues: 'TASK ISSUES form',
}

// The TASK ISSUES and RST forms are open, so a contributor files their own extensions and reclaims
// on them straight away. Only the Scale form, filed under their lead's name, goes through the lead.
export type SelfFiledForm = Exclude<TimeRequestForm, 'scale'>

/**
 * The form a contributor files their own extension or reclaim on, without their lead, or null when
 * it goes to their lead. Matches self_filed_request_form() in the database.
 */
export function selfFiledRequestForm(
  project: { name: string; code?: string | null } | null | undefined,
  teamProgram?: TeamProgram | null,
): SelfFiledForm | null {
  const form = timeRequestFormFor(project, teamProgram)
  return form === 'scale' ? null : form
}

function projectTimeRequestForm(project: { name: string; code?: string | null } | null | undefined): TimeRequestForm {
  const code = projectKey(project?.code)
  if (code === 'alohaotstasking') return 'rst'
  if (code === 'octetmind') return 'task_issues'
  if (code) return 'scale'
  const name = project?.name ?? ''
  if (/octet/i.test(name)) return 'task_issues'
  if (/tasking|\(rst\)/i.test(name)) return 'rst'
  return 'scale'
}

// The "RST Task Extension Form". No request type, level or Remotask ID.
const RST_EXTENSION_FORM_URL = 'https://docs.google.com/forms/d/e/1FAIpQLSeURxoFjNqHdPiG5z1AkNfAcFJL5oSOuQqBdvYh-xBEA8zbsQ/viewform'
const RST_EXTENSION_FORM_ENTRY = {
  cbEmail: 'entry.459544622',
  taskId: 'entry.1934029394',
  reason: 'entry.2131209052',
  projectName: 'entry.1473472423',
}
const RST_FORM_PROJECTS: { match: RegExp; option: string }[] = [
  { match: /aloha/i, option: 'Aloha-OTS_Tasking' },
  { match: /ego/i, option: 'Ego-OTS_Tasking' },
]

/** A link to the RST extension form, prefilled. */
export function buildRstExtensionFormUrl(params: { taskId: string | null; cbEmail: string | null; projectName: string | null; reason: string | null }): string {
  const query = new URLSearchParams({ usp: 'pp_url' })
  if (params.cbEmail) query.set(RST_EXTENSION_FORM_ENTRY.cbEmail, params.cbEmail)
  if (params.taskId) query.set(RST_EXTENSION_FORM_ENTRY.taskId, params.taskId)
  if (params.reason) query.set(RST_EXTENSION_FORM_ENTRY.reason, params.reason)
  const project = params.projectName ? RST_FORM_PROJECTS.find((p) => p.match.test(params.projectName!))?.option : undefined
  if (project) query.set(RST_EXTENSION_FORM_ENTRY.projectName, project)
  return `${RST_EXTENSION_FORM_URL}?${query.toString()}`
}

/**
 * Whether a task's project has the Bad Video Validation/Removal form: the Scale projects, and the
 * RST ones it lists (Aloha OTS Tasking (RST) goes in as "Aloha"). Octet Mind has none.
 */
export function hasBadVideoForm(project: { name: string; code?: string | null } | null | undefined): boolean {
  const form = timeRequestFormFor(project)
  if (form === 'scale') return true
  // By name or code: other RST projects (Ego…) aren't on the form.
  return form === 'rst' && (formProjectOption(project?.name ?? null) ?? formProjectOption(project?.code ?? null)) !== null
}

// The "Bad Video Validation/Removal" form (ALOHA | URSA | YAM) a lead/admin files once they've
// decided a flagged task's video really does need removal/validation — same mechanism as the
// extension form above: open it prefilled, in a new tab, and mark the request approved here.
const BAD_VIDEO_FORM_URL = 'https://docs.google.com/forms/d/e/1FAIpQLSf6hU9Vif1-aTiohFR05MFrY2eGL_ssGAZ3AyE9z4Pz_p31hA/viewform'
const BAD_VIDEO_FORM_ENTRY = {
  cbEmail: 'entry.1465994475',
  taskId: 'entry.717075657',
  projectName: 'entry.921456890',
  category: 'entry.1032488088',
  frame: 'entry.1882040546',
  supportName: 'entry.221862037',
  workforceName: 'entry.701886437',
  workforce: 'entry.8749894',
}
// Always written this way, whoever opens the form and whatever the report itself recorded. Workforce must match the form's option ("REMOTE") exactly.
const BAD_VIDEO_FORM_SUPPORT_NAME = 'Tan, Jay-anne R.'
const BAD_VIDEO_FORM_WORKFORCE = 'REMOTE'
const BAD_VIDEO_FORM_WORKFORCE_NAME = 'Greyowls'

/** A link to the Bad Video Validation/Removal form with this report's details prefilled. */
export function buildBadVideoRequestFormUrl(params: {
  cbEmail: string | null
  taskId: string | null
  projectName: string | null
  category: string
  frame: string
}): string {
  const query = new URLSearchParams({ usp: 'pp_url' })
  if (params.cbEmail) query.set(BAD_VIDEO_FORM_ENTRY.cbEmail, params.cbEmail)
  if (params.taskId) query.set(BAD_VIDEO_FORM_ENTRY.taskId, params.taskId)
  const project = formProjectOption(params.projectName)
  if (project) query.set(BAD_VIDEO_FORM_ENTRY.projectName, project)
  query.set(BAD_VIDEO_FORM_ENTRY.category, params.category)
  query.set(BAD_VIDEO_FORM_ENTRY.frame, params.frame)
  query.set(BAD_VIDEO_FORM_ENTRY.supportName, BAD_VIDEO_FORM_SUPPORT_NAME)
  query.set(BAD_VIDEO_FORM_ENTRY.workforce, BAD_VIDEO_FORM_WORKFORCE)
  query.set(BAD_VIDEO_FORM_ENTRY.workforceName, BAD_VIDEO_FORM_WORKFORCE_NAME)
  return `${BAD_VIDEO_FORM_URL}?${query.toString()}`
}

// The Octet Mind "TASK ISSUES" form. The reason category is a dropdown the lead picks on the form;
// the reason given on the request goes in its "Additional details".
const TASK_ISSUES_FORM_URL = 'https://docs.google.com/forms/d/e/1FAIpQLSdSToZndSe2yOh2bp2aGT07RByEwWsG-K_7Dih3J6oias5XRA/viewform'
const TASK_ISSUES_FORM_ENTRY = {
  sceneId: 'entry.386497914',
  remotaskId: 'entry.673063933',
  cbEmail: 'entry.899316383',
  issue: 'entry.1173139433',
  details: 'entry.1706519998',
  location: 'entry.949669351',
}
// Must match the form's option exactly.
const TASK_ISSUES_FORM_LOCATION = 'REMOTE - BOOTCAMP'

/** A link to the TASK ISSUES form, prefilled. The task ID is its "Scene ID". */
export function buildTaskIssuesFormUrl(params: {
  requestType: 'Extend' | 'Reclaim' | 'Unclaim'
  taskId: string | null
  cbEmail: string | null
  remotaskId: string | null
  reason: string | null
}): string {
  const query = new URLSearchParams({ usp: 'pp_url' })
  if (params.taskId) query.set(TASK_ISSUES_FORM_ENTRY.sceneId, params.taskId)
  if (params.remotaskId) query.set(TASK_ISSUES_FORM_ENTRY.remotaskId, params.remotaskId)
  if (params.cbEmail) query.set(TASK_ISSUES_FORM_ENTRY.cbEmail, params.cbEmail)
  if (params.requestType === 'Unclaim') {
    // Not one of the form's listed issues: filed under its "Other" option.
    query.set(TASK_ISSUES_FORM_ENTRY.issue, '__other_option__')
    query.set(`${TASK_ISSUES_FORM_ENTRY.issue}.other_option_response`, 'Unclaim')
  } else {
    query.set(TASK_ISSUES_FORM_ENTRY.issue, params.requestType)
  }
  if (params.reason) query.set(TASK_ISSUES_FORM_ENTRY.details, params.reason)
  query.set(TASK_ISSUES_FORM_ENTRY.location, TASK_ISSUES_FORM_LOCATION)
  return `${TASK_ISSUES_FORM_URL}?${query.toString()}`
}
