import { useId, useRef, useState, type FormEvent } from 'react'
import { Plus, Save, X } from 'lucide-react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, supabase } from '../lib/api'
import { useAuth } from '../lib/auth'
import { toISODate } from '../lib/week'
import type { Project, Stage, SubmissionStatus, TaskDensity, TaskSubmission } from '../types'
import { assignedProjectIds, fetchAssignments } from '../lib/cbProjects'
import { Modal } from './Modal'
import { Select } from './Select'
import { isNetworkError, QUEUED_TIME_KEY, queueSubmission } from '../lib/offlineQueue'
import { MANAGER_ROLES } from '../lib/roles'
import { useTeamFeatures } from '../lib/teamFeatures'
import { parseTaskTime, setTaskTimerSeconds, taskTimeFields, timerSeconds } from '../lib/taskTimer'


const STAGE_OPTIONS: { value: Stage; label: string }[] = [
  { value: 'attempt', label: 'Attempt' },
  { value: 'l0', label: 'L0' },
  { value: 'l1', label: 'L1' },
  { value: 'l10', label: 'L10' },
]

const DENSITY_OPTIONS: { value: TaskDensity | ''; label: string }[] = [
  { value: '', label: '—' },
  { value: 'easy', label: 'Easy' },
  { value: 'medium', label: 'Medium' },
  { value: 'complex', label: 'Complex' },
]

const STATUS_OPTIONS: { value: SubmissionStatus; label: string }[] = [
  { value: 'submitted', label: 'Submitted' },
  { value: 'in_progress', label: 'In Progress' },
  { value: 'empty', label: 'Empty' },
  { value: 'rejected', label: 'Rejected/SBQ' },
  { value: 'expired', label: 'Expired' },
  { value: 'claimed_by_another', label: 'Claimed by Another Person' },
]

interface Props {
  submission?: TaskSubmission
  onClose: () => void
  // Called after a save, before onClose (e.g. to refresh a page's own copy of the task).
  onSaved?: () => void
}

function extractErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message
  if (typeof err === 'object' && err !== null && 'message' in err) {
    const message = (err as { message?: unknown }).message
    if (typeof message === 'string' && message) return message
  }
  return 'Could not save this entry. Check the fields and try again.'
}

const emptyForm = {
  cb_email: '',
  task_id: '',
  project_id: '',
  new_project: '',
  stage: 'attempt' as Stage,
  status: 'in_progress' as SubmissionStatus,
  date: toISODate(new Date()),
  notes: '',
  snipboard_url: '',
  // The RST team's extra fields, shown only for an RST contributor's task.
  density: '' as TaskDensity | '',
  progress_pct: '',
  frames: '',
  // Time spent, typed in by hand (RST): blank leaves the task's timer alone.
  time_hours: '',
  time_minutes: '',
}

// A whole number from a field, or null when it's blank.
function wholeNumber(value: string): number | null {
  const n = Number.parseInt(value, 10)
  return value.trim() === '' || Number.isNaN(n) ? null : n
}

// A new task's time is set once the task exists. If that fails the task is still saved: say so,
// so saving again (which only sets the time, see createdId) is the fix, not logging it twice.
async function setTaskTimeAfterSave(id: number, seconds: number) {
  try {
    await setTaskTimerSeconds(id, seconds)
  } catch (err) {
    throw new Error(`The task was saved, but not its time: ${extractErrorMessage(err)} Save again to retry the time.`)
  }
}

export function TaskSubmissionForm({ submission, onClose, onSaved }: Props) {
  const queryClient = useQueryClient()
  const { user } = useAuth()
  const isManager = Boolean(user && MANAGER_ROLES.includes(user.role))
  const isAdmin = user?.role === 'admin'
  const { data: projects } = useQuery({
    queryKey: ['projects'],
    queryFn: async () => (await api.get<Project[]>('/projects')).data,
  })

  const [form, setForm] = useState(
    submission
      ? {
          cb_email: submission.cb_email,
          task_id: submission.task_id ?? '',
          project_id: submission.project_id ? String(submission.project_id) : '',
          new_project: '',
          stage: submission.stage,
          status: submission.status,
          date: submission.date?.slice(0, 10) ?? toISODate(new Date()),
          notes: submission.notes ?? '',
          snipboard_url: submission.snipboard_url ?? '',
          density: submission.density ?? '',
          progress_pct: submission.progress_pct == null ? '' : String(submission.progress_pct),
          frames: submission.frames == null ? '' : String(submission.frames),
          ...taskTimeFields(timerSeconds(submission)),
        }
      : { ...emptyForm, cb_email: isManager ? '' : (user?.email ?? '') },
  )
  const [error, setError] = useState<string | null>(null)
  const [projectMissing, setProjectMissing] = useState(false)
  const [timeInvalid, setTimeInvalid] = useState(false)
  // The time the form opened with, so saving an edit only touches the timer when it was changed
  // (a running timer would otherwise be set back to when the form opened).
  const [openedTime] = useState(() => `${form.time_hours}:${form.time_minutes}`)
  // A new task that saved when its time didn't: saving again sets the time on it, not a second task.
  const createdId = useRef<number | null>(null)
  const projectFieldId = useId()

  // Scope the Project choices to the target CB's assigned projects, from the ones their lead runs
  // (see lib/cbProjects.ts). A contributor logging their own already knows who they are.
  const { data: lookedUp } = useQuery({
    queryKey: ['profile-lead-id', form.cb_email],
    queryFn: async () => {
      const { data, error: profileError } = await supabase
        .from('profiles')
        .select('id, lead_id')
        .eq('email', form.cb_email)
        .maybeSingle()
      if (profileError) throw profileError
      return data ? { id: data.id as string, leadId: (data.lead_id as string | null) ?? null } : null
    },
    enabled: isManager && Boolean(form.cb_email),
  })
  const contributorLeadId = !isManager ? (user?.lead_id ?? null) : lookedUp?.leadId
  const contributorId = !isManager ? (user?.id ?? null) : (lookedUp?.id ?? null)
  // RST teams log a task's Density, Progress % and # of Frames too (their task sheet's columns).
  const contributorTeam = useTeamFeatures(contributorId)
  const isRst = contributorTeam.loaded && contributorTeam.program === 'rst'
  const { data: contributorAssignments } = useQuery({
    queryKey: ['cb-project-assignments', contributorId],
    queryFn: () => fetchAssignments([contributorId!]),
    enabled: Boolean(contributorId),
  })

  const { data: leadProjectIds } = useQuery({
    queryKey: ['project-leads-for-lead', contributorLeadId],
    queryFn: async () => {
      const { data, error: leadsError } = await supabase
        .from('project_leads')
        .select('project_id')
        .eq('lead_id', contributorLeadId!)
      if (leadsError) throw leadsError
      return data.map((row) => row.project_id as number)
    },
    enabled: Boolean(contributorLeadId),
  })

  const currentProjectId = form.project_id ? Number(form.project_id) : null
  const visibleProjects = (() => {
    if (!contributorLeadId || !leadProjectIds) return projects ?? []
    const ids = contributorId
      ? assignedProjectIds(
          contributorId,
          contributorLeadId,
          leadProjectIds.map((projectId) => ({ project_id: projectId, lead_id: contributorLeadId })),
          contributorAssignments ?? [],
        )
      : leadProjectIds
    const scoped = (projects ?? []).filter((p) => ids.includes(p.id))
    if (currentProjectId && !scoped.some((p) => p.id === currentProjectId)) {
      const existing = projects?.find((p) => p.id === currentProjectId)
      if (existing) return [...scoped, existing]
    }
    return scoped
  })()

  const mutation = useMutation({
    mutationFn: async (manualSeconds: number | null) => {
      const editingId = submission?.id ?? createdId.current
      // Only the time is left to save on a task this form already created.
      if (!submission && editingId) {
        if (manualSeconds !== null) await setTaskTimeAfterSave(editingId, manualSeconds)
        return
      }
      let projectId = form.project_id ? Number(form.project_id) : null

      if (isAdmin && !projectId && form.new_project.trim()) {
        const res = await api.post<Project>('/projects', { name: form.new_project.trim() })
        projectId = res.data.id
      }

      const payload = {
        cb_email: form.cb_email.trim(),
        task_id: form.task_id.trim(),
        project_id: projectId,
        stage: form.stage,
        status: form.status,
        date: form.date || null,
        notes: form.notes || null,
        snipboard_url: form.snipboard_url || null,
        ...(isRst
          ? {
              density: form.density || null,
              progress_pct: wholeNumber(form.progress_pct),
              frames: wholeNumber(form.frames),
            }
          : {}),
      }

      if (submission) {
        await api.patch(`/task-submissions/${submission.id}`, payload)
        if (manualSeconds !== null) await setTaskTimerSeconds(submission.id, manualSeconds)
        return
      }

      // A contributor's own task that's in progress starts its timer (any value starts it; the
      // database sets the real time, so a queued task's timer starts once it's sent).
      const newPayload = !isManager && form.status === 'in_progress' ? { ...payload, timer_started_at: new Date().toISOString() } : payload

      // A new task with the connection down is saved on this device and sent when it's back
      // (OfflineQueueBanner), rather than lost with the form. Only a plain new submission: one
      // that also creates a project already failed above without a connection.
      const queueIt = () => {
        if (!user) return false
        try {
          queueSubmission(user.id, manualSeconds === null ? newPayload : { ...newPayload, [QUEUED_TIME_KEY]: manualSeconds })
          return true
        } catch {
          return false
        }
      }
      if (!navigator.onLine && queueIt()) return
      let created: TaskSubmission
      try {
        created = (await api.post<TaskSubmission>('/task-submissions', newPayload)).data
      } catch (err) {
        if (isNetworkError(err) && queueIt()) return
        throw err
      }
      createdId.current = created.id
      if (manualSeconds !== null) await setTaskTimeAfterSave(created.id, manualSeconds)
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['task-submissions'] })
      queryClient.invalidateQueries({ queryKey: ['dashboard-summary'] })
      queryClient.invalidateQueries({ queryKey: ['projects'] })
      queryClient.invalidateQueries({ queryKey: ['contributor'] })
      // Streaks, badges and the team's board move with every submission (and can set off a celebration).
      queryClient.invalidateQueries({ queryKey: ['achievements'] })
      queryClient.invalidateQueries({ queryKey: ['team-weeks'] })
      queryClient.invalidateQueries({ queryKey: ['reward-standings'] })
      onSaved?.()
      onClose()
    },
    onError: (err) => setError(extractErrorMessage(err)),
  })

  function handleSubmit(e: FormEvent) {
    e.preventDefault()
    if (!form.cb_email.trim() || !form.task_id.trim()) {
      setError('CB Email and Task ID are required.')
      return
    }
    // The Back Up Task Tracker form can't take a task without one.
    if (!form.project_id && !(isAdmin && form.new_project.trim())) {
      setProjectMissing(true)
      setError('Choose the task’s project.')
      document.getElementById(projectFieldId)?.focus()
      return
    }
    // The time is only sent when it's typed in on a new task, or changed on an existing one.
    let manualSeconds: number | null = null
    const timeChanged = submission ? `${form.time_hours}:${form.time_minutes}` !== openedTime : form.time_hours.trim() !== '' || form.time_minutes.trim() !== ''
    if (isRst && timeChanged) {
      manualSeconds = parseTaskTime(form.time_hours, form.time_minutes)
      if (manualSeconds === null) {
        setTimeInvalid(true)
        setError('Enter the time spent as whole hours and minutes (0 to 59), up to 24 hours.')
        document.getElementById(`${projectFieldId}-hours`)?.focus()
        return
      }
    }
    setTimeInvalid(false)
    setError(null)
    mutation.mutate(manualSeconds)
  }

  return (
    <Modal title={submission ? 'Edit Submission' : 'Add Submission'} onClose={onClose} maxWidthClassName="max-w-2xl">
      <form onSubmit={handleSubmit} className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2">
        <div>
          <label className="mb-1 block text-sm font-medium text-gray-700">CB Email</label>
          <input
            type="email"
            required
            disabled={!isManager}
            value={form.cb_email}
            onChange={(e) => setForm({ ...form, cb_email: e.target.value })}
            className="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm outline-none focus:border-accent disabled:bg-gray-50 disabled:text-gray-500"
          />
        </div>

        <div>
          <label className="mb-1 block text-sm font-medium text-gray-700">Task ID</label>
          <input
            required
            value={form.task_id}
            onChange={(e) => setForm({ ...form, task_id: e.target.value })}
            className="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm outline-none focus:border-accent"
          />
        </div>

        <div>
          <label htmlFor={projectFieldId} className="mb-1 block text-sm font-medium text-gray-700">
            Project
          </label>
          <Select
            id={projectFieldId}
            fullWidth
            invalid={projectMissing}
            value={form.project_id}
            onChange={(value) => {
              setForm({ ...form, project_id: value, new_project: '' })
              setProjectMissing(false)
            }}
            placeholder="Choose a project…"
            options={visibleProjects.map((p) => ({ value: String(p.id), label: p.name }))}
            className={`mb-2 rounded-lg border px-3 py-2 text-sm outline-none focus:border-accent ${
              projectMissing ? 'border-status-danger-text' : 'border-gray-200'
            }`}
          />
          {projectMissing && <p className="mb-2 text-xs text-status-danger-text">Every task needs a project.</p>}
          {isAdmin && (
            <input
              placeholder="Or type a new project name..."
              value={form.new_project}
              onChange={(e) => {
                setForm({ ...form, new_project: e.target.value, project_id: '' })
                setProjectMissing(false)
              }}
              className="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm outline-none focus:border-accent"
            />
          )}
        </div>

        <div>
          <label className="mb-1 block text-sm font-medium text-gray-700">Date</label>
          <input
            type="date"
            value={form.date}
            max={toISODate(new Date())}
            onChange={(e) => setForm({ ...form, date: e.target.value })}
            className="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm outline-none focus:border-accent"
          />
        </div>

        <div>
          <label className="mb-1 block text-sm font-medium text-gray-700">Stage</label>
          <Select
            fullWidth
            value={form.stage}
            onChange={(value) => setForm({ ...form, stage: value as Stage })}
            options={STAGE_OPTIONS}
            className="rounded-lg border border-gray-200 px-3 py-2 text-sm outline-none focus:border-accent"
          />
        </div>
        <div>
          <label className="mb-1 block text-sm font-medium text-gray-700">Status</label>
          <Select
            fullWidth
            value={form.status}
            // Submitted means done: Progress goes to 100% (the database does the same).
            onChange={(value) => setForm({ ...form, status: value as SubmissionStatus, ...(value === 'submitted' ? { progress_pct: '100' } : {}) })}
            options={STATUS_OPTIONS}
            className="rounded-lg border border-gray-200 px-3 py-2 text-sm outline-none focus:border-accent"
          />
        </div>

        {isRst && (
          <>
            <div>
              <label htmlFor={`${projectFieldId}-density`} className="mb-1 block text-sm font-medium text-gray-700">
                Density
              </label>
              <Select
                id={`${projectFieldId}-density`}
                fullWidth
                value={form.density}
                onChange={(value) => setForm({ ...form, density: value as TaskDensity | '' })}
                options={DENSITY_OPTIONS}
                className="rounded-lg border border-gray-200 px-3 py-2 text-sm outline-none focus:border-accent"
              />
            </div>
            <div className="grid grid-cols-2 gap-x-4">
              <div>
                <label htmlFor={`${projectFieldId}-progress`} className="mb-1 block text-sm font-medium text-gray-700">
                  Progress %
                </label>
                <input
                  id={`${projectFieldId}-progress`}
                  type="number"
                  inputMode="numeric"
                  min={0}
                  max={100}
                  step={1}
                  value={form.progress_pct}
                  onChange={(e) => setForm({ ...form, progress_pct: e.target.value })}
                  className="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm outline-none focus:border-accent"
                />
              </div>
              <div>
                <label htmlFor={`${projectFieldId}-frames`} className="mb-1 block text-sm font-medium text-gray-700">
                  # of Frames
                </label>
                <input
                  id={`${projectFieldId}-frames`}
                  type="number"
                  inputMode="numeric"
                  min={0}
                  step={1}
                  value={form.frames}
                  onChange={(e) => setForm({ ...form, frames: e.target.value })}
                  className="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm outline-none focus:border-accent"
                />
              </div>
            </div>
            <fieldset className="sm:col-span-2">
              <legend className="mb-1 block text-sm font-medium text-gray-700">Time spent</legend>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <label className="flex items-center gap-1.5 text-sm text-gray-600">
                  <input
                    id={`${projectFieldId}-hours`}
                    type="number"
                    inputMode="numeric"
                    min={0}
                    max={24}
                    step={1}
                    placeholder="0"
                    value={form.time_hours}
                    onChange={(e) => setForm({ ...form, time_hours: e.target.value })}
                    aria-invalid={timeInvalid || undefined}
                    className={`w-20 rounded-lg border px-3 py-2 text-sm tabular-nums outline-none focus:border-accent ${timeInvalid ? 'border-status-danger-text' : 'border-gray-200'}`}
                  />
                  hr
                </label>
                <label className="flex items-center gap-1.5 text-sm text-gray-600">
                  <input
                    type="number"
                    inputMode="numeric"
                    min={0}
                    max={59}
                    step={1}
                    placeholder="0"
                    value={form.time_minutes}
                    onChange={(e) => setForm({ ...form, time_minutes: e.target.value })}
                    aria-invalid={timeInvalid || undefined}
                    className={`w-20 rounded-lg border px-3 py-2 text-sm tabular-nums outline-none focus:border-accent ${timeInvalid ? 'border-status-danger-text' : 'border-gray-200'}`}
                  />
                  min
                </label>
                <span className="text-xs text-gray-400">
                  {submission ? 'Replaces the time on the task’s timer.' : 'Leave blank to use the timer.'}
                </span>
              </div>
            </fieldset>
          </>
        )}

        <div className="sm:col-span-2">
          <label className="mb-1 block text-sm font-medium text-gray-700">Screenshot link</label>
          <input
            type="url"
            placeholder="https://... (Snipboard, Lightshot, etc.)"
            value={form.snipboard_url}
            onChange={(e) => setForm({ ...form, snipboard_url: e.target.value })}
            className="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm outline-none focus:border-accent"
          />
        </div>

        <div className="sm:col-span-2">
          <label className="mb-1 block text-sm font-medium text-gray-700">Notes</label>
          <textarea
            value={form.notes}
            onChange={(e) => setForm({ ...form, notes: e.target.value })}
            rows={2}
            className="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm outline-none focus:border-accent"
          />
        </div>

        {error && (
          <div className="rounded-lg bg-status-danger-text px-3 py-2 text-sm text-status-danger-bg sm:col-span-2">{error}</div>
        )}

        <div className="mt-2 flex justify-end gap-2 sm:col-span-2">
          <button
            type="button"
            onClick={onClose}
            className="inline-flex items-center gap-1.5 rounded-lg border border-gray-200 px-4 py-2 text-sm font-medium text-gray-600"
          >
            <X className="h-4 w-4" aria-hidden />
            Cancel
          </button>
          <button
            type="submit"
            disabled={mutation.isPending}
            className="inline-flex items-center gap-1.5 rounded-full bg-accent px-4 py-2 text-sm font-semibold text-accent-foreground disabled:opacity-50"
          >
            {submission ? <Save className="h-4 w-4" aria-hidden /> : <Plus className="h-4 w-4" aria-hidden />}
            {mutation.isPending ? 'Saving...' : submission ? 'Save Changes' : 'Add Submission'}
          </button>
        </div>
      </form>
    </Modal>
  )
}
