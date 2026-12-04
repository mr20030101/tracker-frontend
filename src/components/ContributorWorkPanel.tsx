import { useMemo, useState, type ReactNode } from 'react'
import { StackTable } from './StackTable'
import { SegmentedTabs } from './TableToolbar'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Ban,
  CalendarDays,
  CircleCheck,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  CircleMinus,
  ClipboardCheck,
  Clock,
  ExternalLink,
  FileUp,
  Flag,
  Flame,
  Image,
  Pencil,
  Plus,
  RotateCcw,
  RotateCw,
  Trash2,
  Undo2,
} from 'lucide-react'
import { api, errorMessage, supabase } from '../lib/api'
import { useAuth } from '../lib/auth'
import { startOfWeek, endOfWeek, startOfMonth, endOfMonth, yearMonth, toISODate, weekStartIso, formatRange } from '../lib/week'
import { sheetDate, sheetTime } from '../lib/rstTaskExport'
import { useNow } from '../lib/useNow'
import { remotasksDiffViewerUrl } from '../lib/remotasks'
import {
  buildBadVideoRequestFormUrl,
  hasBadVideoForm,
  selfFiledRequestForm,
  type SelfFiledForm,
  editTaskRequest,
  reopenTaskRequest,
  requestExtension,
  reviewTaskRequest,
  deleteTaskRequest,
  fetchRequestShift,
  inShift,
  shiftLabel,
} from '../lib/taskRequests'
import type { ContributorProfile, Project, TaskRequest, TaskSubmission } from '../types'
import { ProgressRing } from './ProgressRing'
import { LineChart } from './LineChart'
import { CountUp } from './CountUp'
import { GrowBar } from './GrowBar'
import { BackupFormFailed, SharedTaskIdTag, StatusPill } from './StatusPill'
import { ActionsMenu } from './ActionsMenu'
import { TaskTimer } from './TaskTimer'
import { timeEditMode } from '../lib/taskTimer'
import { SortableHeader } from './SortableHeader'
import { CtsFormModal } from './CtsFormModal'
import { TaskTimeCell } from './TaskTimeCell'
import { goesToCts } from '../lib/cts'
import { useTeamFeatures } from '../lib/teamFeatures'
import { TaskSubmissionForm } from './TaskSubmissionForm'
import { BulkImportModal } from './BulkImportModal'
import { useAppSwitches } from '../lib/appSettings'
import { BadVideoReportModal } from './BadVideoReportModal'
import { FileTimeRequestModal, type TimeRequestFormFields } from './FileTimeRequestModal'
import { SelfFileRequestModal } from './SelfFileRequestModal'
import { TIME_REQUEST_LABELS, TimeRequestReasonModal, type SelfFileRequestType, type TimeRequestMode, type TimeRequestType } from './TimeRequestReasonModal'
import { alertDialog, confirmDialog } from '../lib/dialog'
import { WORKING_DAYS } from '../lib/quotas'
import { dailyHoursFor, formatHours, hoursRendered } from '../lib/hoursTarget'
import { fetchAssignments } from '../lib/cbProjects'
import { MANAGER_ROLES } from '../lib/roles'

const TREND_DAYS = 30
// A request only makes sense before the outcome is settled.
const EXTENSION_ELIGIBLE_STATUSES = ['in_progress', 'expired']

type SortKey = 'task_id' | 'project' | 'stage' | 'status' | 'date'
type ViewMode = 'day' | 'week' | 'month'

interface Props {
  /** Whose work this shows. */
  email: string
  /** Shown in the Bulk Import modal's confirmation text. */
  contributorName: string
  /** Whether Add Submission / Bulk Import / CTS Form / row edits are offered. Off for a restricted ("public") view, where all_submissions comes back empty anyway. */
  canEdit: boolean
  /** Whether the goal ring/charts are collapsible. Task Log (browsing your own dense submissions
   * table) wants them collapsed by default; a profile page (a quick glance at someone's work) wants
   * them always visible, with no toggle to hide them. Defaults to collapsible for that reason. */
  showGraphsToggle?: boolean
  /** Leave out the stats, goal ring and charts altogether (a lead's view has the Report instead). */
  hideGraphs?: boolean
}

/**
 * A contributor's own work at a glance: the day/week/month goal ring, submission trend and
 * stage/project breakdown charts, and a day/week/month table of their submissions with CTS status.
 * Shared by the profile page (for a lead/admin reviewing someone else) and Task Log (for a
 * contributor's own submissions).
 */
export function ContributorWorkPanel({ email, contributorName, canEdit, showGraphsToggle = true, hideGraphs = false }: Props) {
  const queryClient = useQueryClient()
  const { user: currentUser } = useAuth()
  const isManager = Boolean(currentUser && MANAGER_ROLES.includes(currentUser.role))
  const isOwnProfile = currentUser?.email.toLowerCase() === email.toLowerCase()
  // Collapsed by default when a toggle is offered; always visible otherwise (see showGraphsToggle).
  const [graphsToggledOn, setGraphsToggledOn] = useState(false)
  const showGraphs = !hideGraphs && (showGraphsToggle ? graphsToggledOn : true)
  const [viewMode, setViewMode] = useState<ViewMode>('day')
  const [anchorDate, setAnchorDate] = useState(() => new Date())
  const [sort, setSort] = useState<{ key: SortKey; dir: 'asc' | 'desc' }>({ key: 'date', dir: 'desc' })
  const [page, setPage] = useState(1)
  const [showCtsModal, setShowCtsModal] = useState(false)
  const [formTarget, setFormTarget] = useState<'new' | TaskSubmission | null>(null)
  const [bulkImporting, setBulkImporting] = useState(false)
  const bulkImportEnabled = useAppSwitches().bulk_import
  // The reason form a contributor is filling in: a new request, a resend after a denial, or an edit
  // of a pending one (`request` is the earlier/pending one for the last two).
  // A request the contributor is filing themselves on an open form: an Octet Mind task's extension,
  // reclaim or unclaim (TASK ISSUES), or an RST team's extension or reclaim (the RST form).
  const [selfFiling, setSelfFiling] = useState<{
    form: SelfFiledForm
    submission: TaskSubmission
    type: SelfFileRequestType
    mode: TimeRequestMode
    request?: TaskRequest
  } | null>(null)
  const [requestingExtensionFor, setRequestingExtensionFor] = useState<{
    submission: TaskSubmission
    type: TimeRequestType
    mode: TimeRequestMode
    request?: TaskRequest
  } | null>(null)
  // The extension/reclaim a lead is checking before filing it with Scale.
  const [filingRequest, setFilingRequest] = useState<{ request: TaskRequest; fields: TimeRequestFormFields } | null>(null)
  const [reportingBadVideoFor, setReportingBadVideoFor] = useState<TaskSubmission | null>(null)
  const pageSize = 10

  const now = useNow(60_000)
  const thisWeekIso = weekStartIso(now)

  // Only the rows this view needs: the chosen day/week/month, and the last 30 days for the trend and
  // the CTS form (its all-time totals are counted on the server). Not the whole history.
  const fetchFrom = useMemo(() => {
    const start =
      viewMode === 'day' ? toISODate(anchorDate) : viewMode === 'week' ? toISODate(startOfWeek(anchorDate)) : toISODate(startOfMonth(anchorDate))
    const recent = toISODate(new Date(now - 30 * 86_400_000))
    return start < recent ? start : recent
  }, [viewMode, anchorDate, now])
  const fetchTo = useMemo(() => {
    const end = viewMode === 'day' ? toISODate(anchorDate) : viewMode === 'week' ? toISODate(endOfWeek(anchorDate)) : toISODate(endOfMonth(anchorDate))
    const today = toISODate(new Date(now))
    return end > today ? end : today
  }, [viewMode, anchorDate, now])
  const { data, isLoading, isError, error } = useQuery({
    queryKey: ['contributor', email, thisWeekIso, fetchFrom, fetchTo],
    queryFn: async () =>
      (
        await api.get<ContributorProfile>('/contributor', {
          params: { email, week_start: thisWeekIso, date_from: fetchFrom, date_to: fetchTo },
        })
      ).data,
    enabled: Boolean(email),
    placeholderData: (previous) => previous,
  })
  // The CTS Form and column only for a team that still sends its tasks to CTS.
  const { ctsEnabled, ctsTrainer, program, loaded: teamLoaded } = useTeamFeatures(data?.user?.id)
  // RST teams also see when each task was started and ended, as in their task sheet.
  const isRst = program === 'rst'

  const { data: allProjects = [] } = useQuery({
    queryKey: ['projects'],
    queryFn: async () => (await api.get<Project[]>('/projects')).data,
  })

  // The projects on their lead's team: the goal is the highest Hours / day among them.
  const leadId = data?.user?.lead_id ?? null
  const { data: leadProjects = [] } = useQuery({
    queryKey: ['project-leads', 'of-lead', leadId],
    queryFn: async () => {
      const { data: rows, error } = await supabase.from('project_leads').select('project_id, lead_id').eq('lead_id', leadId!)
      if (error) throw error
      return rows as { project_id: number; lead_id: string }[]
    },
    enabled: Boolean(leadId),
  })
  const cbId = data?.user?.id ?? null
  const { data: cbAssignments = [] } = useQuery({
    queryKey: ['cb-project-assignments', cbId],
    queryFn: () => fetchAssignments([cbId!]),
    enabled: Boolean(cbId),
  })

  // Keyed by the joined id list (not the array itself) so this doesn't refetch every time
  // `data` reloads with a same-content-but-new-reference all_submissions array.
  const submissionIds = (data?.all_submissions ?? []).map((s) => s.id)
  const submissionIdsKey = submissionIds.join(',')
  // A contributor can only send a request during their lead's shift (the database checks it too).
  const { data: requestShift = null } = useQuery({ queryKey: ['request-shift'], queryFn: fetchRequestShift, enabled: !isManager })
  const outsideShift = !isManager && requestShift !== null && !inShift(requestShift, now)
  const outsideShiftHint = outsideShift ? `Extension and reclaim requests open during ${requestShift.leadName}'s shift, ${shiftLabel(requestShift)}.` : undefined
  const { data: taskRequests = [] } = useQuery({
    queryKey: ['task-requests', submissionIdsKey],
    queryFn: async () => {
      const { data: rows, error } = await supabase
        .from('task_requests')
        .select('*')
        .in('task_submission_id', submissionIds)
        .order('requested_at', { ascending: false })
      if (error) throw error
      return rows as TaskRequest[]
    },
    enabled: submissionIds.length > 0,
  })

  function timeRequestFor(submissionId: number, type: SelfFileRequestType): TaskRequest | undefined {
    return taskRequests.find((request) => request.task_submission_id === submissionId && request.type === type)
  }

  const deleteMutation = useMutation({
    mutationFn: async (id: number) => api.delete(`/task-submissions/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['contributor'] })
      queryClient.invalidateQueries({ queryKey: ['task-submissions'] })
      queryClient.invalidateQueries({ queryKey: ['dashboard-summary'] })
    },
  })

  // Submits an in-progress task in one click (the row's Submit button), instead of Edit → Status
  // → Save. The database stops its timer and records when it ended.
  const submitMutation = useMutation({
    mutationFn: async (id: number) => api.patch(`/task-submissions/${id}`, { status: 'submitted' }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['contributor'] })
      queryClient.invalidateQueries({ queryKey: ['task-submissions'] })
      queryClient.invalidateQueries({ queryKey: ['dashboard-summary'] })
      // Streaks, badges and the team's board move with every submission.
      queryClient.invalidateQueries({ queryKey: ['achievements'] })
      queryClient.invalidateQueries({ queryKey: ['team-weeks'] })
      queryClient.invalidateQueries({ queryKey: ['reward-standings'] })
    },
    onError: (err) => alertDialog(err instanceof Error ? err.message : 'Could not submit this task.'),
  })
  async function confirmSubmit(row: TaskSubmission) {
    const which = row.task_id ? `task ${row.task_id}` : 'this task'
    if (await confirmDialog(`Mark ${which} as Submitted? Its timer stops.`, { confirmLabel: 'Submit' })) submitMutation.mutate(row.id)
  }

  // A lead or admin takes back a task's "Sent" (marked by mistake, or the CTS form didn't go
  // through), so it shows as Pending and can be sent from the CTS Form again.
  const unsendCtsMutation = useMutation({
    mutationFn: async (id: number) => {
      const { data, error } = await supabase.from('task_submissions').update({ cts_submitted_at: null }).eq('id', id).select('id')
      if (error) throw error
      if (!data?.length) throw new Error("You can't change this task's CTS status.")
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['contributor'] })
      queryClient.invalidateQueries({ queryKey: ['task-submissions'] })
    },
    onError: (error) => alertDialog(errorMessage(error, "Couldn't mark it as not sent.")),
  })

  const requestExtensionMutation = useMutation({
    mutationFn: async ({ submissionId, reason, type }: { submissionId: number; reason: string; type: TimeRequestType }) => {
      if (!currentUser) throw new Error('Unauthenticated')
      // The app won't open until there's a valid Remotask ID on the profile (RemotasksIdGate),
      // so the one recorded on the request is always that.
      await requestExtension(submissionId, currentUser.id, reason, type, currentUser.remotasks_id)
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['task-requests'] })
      setRequestingExtensionFor(null)
    },
  })

  const editRequestMutation = useMutation({
    mutationFn: ({ id, reason }: { id: number; reason: string }) => editTaskRequest(id, reason),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['task-requests'] })
      setRequestingExtensionFor(null)
    },
  })

  const reopenRequestMutation = useMutation({
    mutationFn: reopenTaskRequest,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['task-requests'] }),
  })

  const withdrawRequestMutation = useMutation({
    mutationFn: deleteTaskRequest,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['task-requests'] }),
  })

  const reviewRequestMutation = useMutation({
    mutationFn: ({ id, status }: { id: number; status: 'approved' | 'denied' }) => {
      if (!currentUser) throw new Error('Unauthenticated')
      return reviewTaskRequest(id, status, currentUser.id)
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['task-requests'] }),
  })

  // Shows the details for the Scale "Reclaim / Extend" form, prefilled from this request (as Extend
  // or Reclaim to match its type), for the lead to check before opening the form. Opening it marks
  // the request approved: filing that form is what approving really means.
  function handleRequestExtension(request: TaskRequest, submission: TaskSubmission | undefined) {
    setFilingRequest({
      request,
      fields: {
        requestType: request.type === 'reclaim' ? 'Reclaim' : 'Extend',
        taskId: submission?.task_id ?? null,
        cbEmail: submission?.cb_email ?? null,
        // The ID given on the request, else (older requests) the one on their profile.
        remotaskId: (request.type !== 'bad_video' ? request.remotasks_id : null) ?? data?.user?.remotasks_id ?? null,
        stage: submission?.stage ?? null,
        projectName: submission?.project?.name ?? null,
        projectCode: submission?.project?.code ?? null,
        reason: request.reason,
      },
    })
  }

  // Same mechanism, pointed at the Bad Video Validation/Removal form instead.
  function handleFileBadVideoReport(request: TaskRequest, submission: TaskSubmission | undefined) {
    if (request.type !== 'bad_video') return
    window.open(
      buildBadVideoRequestFormUrl({
        cbEmail: submission?.cb_email ?? null,
        taskId: submission?.task_id ?? null,
        projectName: submission?.project?.name ?? null,
        category: request.bad_video_category,
        frame: request.bad_video_frame,
      }),
      '_blank',
      'noopener,noreferrer',
    )
    reviewRequestMutation.mutate({ id: request.id, status: 'approved' })
  }

  const rangeStart = useMemo(() => {
    if (viewMode === 'day') return toISODate(anchorDate)
    if (viewMode === 'week') return toISODate(startOfWeek(anchorDate))
    return toISODate(startOfMonth(anchorDate))
  }, [viewMode, anchorDate])

  const rangeEnd = useMemo(() => {
    if (viewMode === 'day') return toISODate(anchorDate)
    if (viewMode === 'week') return toISODate(endOfWeek(anchorDate))
    return toISODate(endOfMonth(anchorDate))
  }, [viewMode, anchorDate])

  const isCurrentRange = useMemo(() => {
    const today = new Date()
    if (viewMode === 'day') return rangeStart === toISODate(today)
    if (viewMode === 'week') return rangeStart === toISODate(startOfWeek(today))
    const [anchorYear, anchorMonth] = yearMonth(anchorDate)
    const [todayYear, todayMonth] = yearMonth(today)
    return anchorYear === todayYear && anchorMonth === todayMonth
  }, [viewMode, rangeStart, anchorDate])

  function shiftRange(direction: 1 | -1) {
    setAnchorDate((prev) => {
      const next = new Date(prev)
      if (viewMode === 'day') next.setDate(next.getDate() + direction)
      else if (viewMode === 'week') next.setDate(next.getDate() + direction * 7)
      else {
        next.setDate(1)
        next.setMonth(next.getMonth() + direction)
      }
      return next
    })
    setPage(1)
  }

  function rangeLabel(): string {
    if (viewMode === 'day') {
      return new Date(`${rangeStart}T00:00:00`).toLocaleDateString(undefined, {
        weekday: 'short',
        month: 'short',
        day: 'numeric',
        year: 'numeric',
      })
    }
    if (viewMode === 'week') return formatRange(rangeStart, rangeEnd)
    return new Date(`${rangeStart}T00:00:00`).toLocaleDateString(undefined, { month: 'long', year: 'numeric' })
  }

  function toggleSort(key: SortKey) {
    setSort((prev) => (prev.key === key ? { key, dir: prev.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: 'asc' }))
  }

  function sortValue(row: TaskSubmission): string {
    switch (sort.key) {
      case 'task_id':
        return row.task_id ?? ''
      case 'project':
        return row.project?.name ?? ''
      case 'stage':
        return row.stage
      case 'status':
        return row.status
      case 'date':
        return row.date ?? ''
    }
  }

  if (isError) {
    return (
      <div className="rounded-xl border border-status-danger-text bg-status-danger-bg px-5 py-4 text-sm text-status-danger-text">
        Could not load this work: {(error as Error).message}
      </div>
    )
  }

  if (isLoading || !data) {
    return <div className="text-gray-400">Loading...</div>
  }

  const stages = Object.entries(data.stage_breakdown) as [string, number][]
  const maxStageTotal = Math.max(1, ...stages.map(([, total]) => total))
  const maxProjectTotal = Math.max(1, ...data.project_breakdown.map((p) => p.total))

  const trendData =
    data.submission_trend ??
    Array.from({ length: TREND_DAYS }, (_, i) => {
      const d = new Date()
      d.setDate(d.getDate() - (TREND_DAYS - 1 - i))
      const iso = toISODate(d)
      const value = data.all_submissions.filter((r) => r.date?.slice(0, 10) === iso && r.status === 'submitted').length
      return { date: iso, value }
    })

  // All-time total and current streak are derived from aggregate fields (project_breakdown,
  // submission_trend) that the public-view RPC path still fills in for real — unlike
  // all_submissions, which is deliberately forced empty there (see the comment below on the
  // Day/Week/Month goal ring). Safe to show on a peer's profile.
  const allTimeTotal = data.project_breakdown.reduce((sum, p) => sum + p.total, 0)
  let currentStreak = 0
  for (let i = trendData.length - 1; i >= 0; i--) {
    if (trendData[i].value <= 0) break
    currentStreak++
  }
  const bestDay = trendData.reduce((best, d) => (d.value > best.value ? d : best), trendData[0] ?? { date: '', value: 0 })

  const visibleSubmissions = data.all_submissions.filter((row) => {
    const d = row.date?.slice(0, 10)
    return d && d >= rangeStart && d <= rangeEnd
  })
  // Every loaded task not yet sent to CTS, however old, most recent first so today's work is what
  // they see (and CtsFormModal pre-selects) first.
  const ctsEligibleSubmissions = data.all_submissions
    .filter((row) => goesToCts(row.status) && !row.cts_submitted_at)
    .sort((a, b) => (b.date ?? '').localeCompare(a.date ?? ''))

  const sortedSubmissions = [...visibleSubmissions].sort((a, b) => {
    const cmp = sortValue(a).localeCompare(sortValue(b))
    return sort.dir === 'asc' ? cmp : -cmp
  })

  // The goal is in hours rendered: Hours / day on their projects times the working days shown,
  // against the time on their task timers in the range.
  const workingDaysInView = viewMode === 'day' ? 1 : viewMode === 'week' ? WORKING_DAYS : WORKING_DAYS * 4
  const rangeHoursTarget = dailyHoursFor(cbId ?? '', leadId, allProjects, leadProjects, cbAssignments) * workingDaysInView
  const hoursInRange = hoursRendered(visibleSubmissions)
  const submittedInRange = visibleSubmissions.filter((row) => row.status === 'submitted').length
  const rangeProgress = rangeHoursTarget > 0 ? hoursInRange / rangeHoursTarget : 0
  const viewLabel = viewMode === 'day' ? 'Day' : viewMode === 'week' ? 'Week' : 'Month'

  const totalPages = Math.max(1, Math.ceil(sortedSubmissions.length / pageSize))
  const pagedSubmissions = sortedSubmissions.slice((page - 1) * pageSize, page * pageSize)

  // Independent of whichever day/week/month is currently being browsed below, so a pending
  // request for a submission outside that range is never hidden.
  const pendingRequests = taskRequests.filter((request) => request.status === 'pending')

  return (
    <>
      {pendingRequests.length > 0 && (
        <div className="mb-6 rounded-xl border-2 border-status-warning-text bg-status-warning-bg p-5">
          <div className="mb-3 text-sm font-semibold text-status-warning-text">
            {pendingRequests.length === 1 ? '1 request' : `${pendingRequests.length} requests`} awaiting review
          </div>
          <div className="divide-y divide-status-warning-text/20">
            {pendingRequests.map((request) => {
              const submission = data.all_submissions.find((s) => s.id === request.task_submission_id)
              // A contributor can act (withdraw) on a request only if it's their own — either
              // their extension/reclaim request, or a bad_video report they flagged themselves. A
              // bad_video report someone else (their lead) filed about their work is view-only.
              const canAct = isManager || request.requested_by === currentUser?.id
              return (
                <div key={request.id} className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm first:pt-0 last:pb-0">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span
                        className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                          request.type === 'extension'
                            ? 'bg-sky-100 text-sky-700'
                            : request.type === 'reclaim'
                              ? 'bg-amber-100 text-amber-700'
                              : request.type === 'unclaim'
                                ? 'bg-gray-100 text-gray-700'
                                : 'bg-violet-100 text-violet-700'
                        }`}
                      >
                        {request.type === 'extension' ? 'Extension' : request.type === 'reclaim' ? 'Reclaim' : request.type === 'unclaim' ? 'Unclaim' : 'Bad Video'}
                      </span>
                      <span className="font-mono font-medium text-gray-900">
                        {submission?.task_id ?? `Submission #${request.task_submission_id}`}
                      </span>
                    </div>
                    {request.type !== 'bad_video' ? (
                      request.reason && <div className="mt-0.5 text-xs text-gray-600">{request.reason}</div>
                    ) : (
                      <div className="mt-0.5 text-xs text-gray-600">
                        {request.bad_video_category} · frame {request.bad_video_frame}
                      </div>
                    )}
                    <div className="mt-0.5 text-xs text-gray-400">
                      Requested {new Date(request.requested_at).toLocaleString()}
                      {submission?.date && ` — for ${submission.date.slice(0, 10)}`}
                    </div>
                  </div>
                  <div className="flex shrink-0 gap-2">
                    {canAct &&
                      (isManager ? (
                        <>
                          <button
                            onClick={() =>
                              request.type === 'bad_video'
                                ? handleFileBadVideoReport(request, submission)
                                : handleRequestExtension(request, submission)
                            }
                            disabled={reviewRequestMutation.isPending}
                            title={
                              request.type === 'bad_video'
                                ? 'Opens the Bad Video Validation/Removal form, prefilled, and marks this approved'
                                : 'Check the details, then open the Reclaim / Extend form and mark this approved'
                            }
                            className="inline-flex items-center gap-1.5 rounded-full bg-accent px-3 py-1.5 text-xs font-semibold text-accent-foreground disabled:opacity-50"
                          >
                            <ExternalLink className="h-3.5 w-3.5" aria-hidden />
                            Request
                          </button>
                          <button
                            onClick={() => reviewRequestMutation.mutate({ id: request.id, status: 'denied' })}
                            disabled={reviewRequestMutation.isPending}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-status-danger-text/30 px-3 py-1.5 text-xs font-semibold text-status-danger-text hover:bg-status-danger-bg disabled:opacity-50"
                          >
                            <Ban className="h-3.5 w-3.5" aria-hidden />
                            Deny
                          </button>
                          <button
                            onClick={async () => {
                              if (await confirmDialog('Delete this request? This cannot be undone.', { confirmLabel: 'Delete', danger: true })) {
                                withdrawRequestMutation.mutate(request.id)
                              }
                            }}
                            disabled={withdrawRequestMutation.isPending}
                            className="inline-flex items-center gap-1.5 rounded-full border border-gray-200 bg-white px-3 py-1.5 text-xs font-semibold text-gray-600 hover:bg-gray-50 disabled:opacity-50"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden />
                            Delete
                          </button>
                        </>
                      ) : (
                        <>
                          {(request.type === 'extension' || request.type === 'reclaim') && submission && (
                            <button
                              onClick={() => setRequestingExtensionFor({ submission, type: request.type, mode: 'edit', request })}
                              className="inline-flex items-center gap-1.5 rounded-full border border-gray-200 bg-white px-3 py-1.5 text-xs font-semibold text-gray-600 hover:bg-gray-50"
                            >
                              <Pencil className="h-3.5 w-3.5" aria-hidden />
                              Edit
                            </button>
                          )}
                          <button
                            onClick={() => withdrawRequestMutation.mutate(request.id)}
                            disabled={withdrawRequestMutation.isPending}
                            className="inline-flex items-center gap-1.5 rounded-full border border-gray-200 bg-white px-3 py-1.5 text-xs font-semibold text-gray-600 hover:bg-gray-50 disabled:opacity-50"
                          >
                            <Undo2 className="h-3.5 w-3.5" aria-hidden />
                            Withdraw
                          </button>
                        </>
                      ))}
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      )}

      {showGraphsToggle && !hideGraphs && (
        <button
          type="button"
          onClick={() => setGraphsToggledOn((v) => !v)}
          aria-expanded={showGraphs}
          className="mb-4 inline-flex items-center gap-2 rounded-full border border-gray-200 bg-white px-3 py-1.5 text-sm font-medium text-gray-600 hover:bg-gray-50"
        >
          {showGraphs ? <ChevronUp className="h-4 w-4" aria-hidden /> : <ChevronDown className="h-4 w-4" aria-hidden />}
          {showGraphs ? 'Hide graphs' : 'Show graphs'}
        </button>
      )}

      {showGraphs && (
        <>
          {!isOwnProfile && (
            <div className="mb-6 grid grid-cols-2 gap-4 sm:grid-cols-4">
              <StatCard label="All-time" value={allTimeTotal} />
              <StatCard
                label="This week"
                value={data.submitted_this_week}
                sublabel={data.weekly_target > 0 ? `of ${data.weekly_target} goal` : undefined}
              />
              <StatCard
                label="Streak"
                value={currentStreak}
                sublabel={currentStreak === 1 ? 'day' : 'days'}
                icon={currentStreak > 0 ? <Flame className="h-4 w-4 text-orange-500" /> : undefined}
              />
              <StatCard
                label="Best day"
                value={bestDay.value}
                sublabel={
                  bestDay.value > 0
                    ? new Date(`${bestDay.date}T00:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
                    : 'last 30 days'
                }
              />
            </div>
          )}

          <div className="mb-6 grid grid-cols-1 gap-4 lg:grid-cols-3">
            {/* Day/Week/Month Goal is derived from raw per-row submissions,
                which are deliberately empty in the public view — showing it
                there would just be a permanent, misleading 0. */}
            {!data.is_public_view && (
              <div className="flex items-center gap-5 card p-5 lg:col-span-1">
                <ProgressRing
                  value={rangeProgress}
                  label={`${viewLabel} Goal`}
                  sublabel={rangeHoursTarget > 0 ? `${formatHours(hoursInRange)} / ${formatHours(rangeHoursTarget)}` : 'Not set'}
                />
                <div className="flex flex-col gap-3">
                  <div>
                    <div className="text-xs font-medium uppercase tracking-wider text-gray-400">{`Hours (${viewLabel})`}</div>
                    <div className="text-xl font-bold tabular-nums text-gray-900">{formatHours(hoursInRange)}</div>
                  </div>
                  <div>
                    <div className="text-xs font-medium uppercase tracking-wider text-gray-400">{`Submitted (${viewLabel})`}</div>
                    <div className="text-xl font-bold text-gray-900">
                      <CountUp value={submittedInRange} />
                    </div>
                  </div>
                  <div className="text-xs text-gray-400">
                    {rangeHoursTarget > 0
                      ? 'Hours are the time on your task timers. The goal is a minimum, with no upper limit.'
                      : 'No Hours / day is set on your projects yet, so there’s no goal to show.'}
                  </div>
                </div>
              </div>
            )}

            <div className={`card p-5 ${data.is_public_view ? 'lg:col-span-3' : 'lg:col-span-2'}`}>
              <div className="mb-3 flex items-center justify-between">
                <div className="text-sm font-semibold text-gray-700">Submission Trend</div>
                <span className="text-xs text-gray-400">last {TREND_DAYS} days</span>
              </div>
              <LineChart data={trendData} color="accent" unitLabel="submitted" />
            </div>
          </div>

          <div className="mb-6 grid grid-cols-1 gap-4 md:grid-cols-2">
            <div className="card p-5">
              <div className="mb-3 text-sm font-semibold text-gray-700">By Stage (all-time)</div>
              <div className="flex flex-col gap-3">
                {stages.length === 0 && <div className="text-sm text-gray-400">No submissions yet.</div>}
                {stages.map(([stage, total], index) => (
                  <div key={stage} className="flex items-center gap-3 text-sm">
                    <span className="w-16 shrink-0 uppercase text-gray-600">{stage}</span>
                    <div className="h-2 flex-1 overflow-hidden rounded-full bg-gray-100">
                      <GrowBar className="h-full rounded-full bg-accent" pct={Math.max(4, (total / maxStageTotal) * 100)} delay={400 + index * 80} />
                    </div>
                    <span className="w-8 shrink-0 text-right font-medium text-gray-900">{total}</span>
                  </div>
                ))}
              </div>
            </div>
            <div className="card p-5">
              <div className="mb-3 text-sm font-semibold text-gray-700">By Project (all-time)</div>
              <div className="flex flex-col gap-3">
                {data.project_breakdown.length === 0 && <div className="text-sm text-gray-400">No submissions yet.</div>}
                {data.project_breakdown.map((p, index) => (
                  <div key={p.name} className="flex items-center gap-3 text-sm">
                    <span className="w-32 shrink-0 truncate text-gray-600" title={p.name}>
                      {p.name}
                    </span>
                    <div className="h-2 flex-1 overflow-hidden rounded-full bg-gray-100">
                      <GrowBar className="h-full rounded-full bg-sky-600" pct={Math.max(4, (p.total / maxProjectTotal) * 100)} delay={400 + index * 80} />
                    </div>
                    <span className="w-8 shrink-0 text-right font-medium text-gray-900">{p.total}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </>
      )}

      {canEdit && (
        <>
          <div className="mb-4 flex flex-wrap items-center gap-3">
            <SegmentedTabs
              aria-label="Period"
              value={viewMode}
              onChange={(mode) => {
                setViewMode(mode)
                setPage(1)
              }}
              options={(['day', 'week', 'month'] as const).map((mode) => ({ value: mode, label: mode[0].toUpperCase() + mode.slice(1) }))}
            />

            <button
              onClick={() => shiftRange(-1)}
              className="inline-flex items-center gap-1.5 rounded-full border border-gray-200 bg-white px-3 py-2 text-sm font-medium text-gray-600 hover:bg-gray-50"
            >
              <ChevronLeft className="h-4 w-4" aria-hidden />
              Prev
            </button>
            <div className="min-w-48 rounded-lg border border-gray-200 bg-white px-4 py-2 text-center text-sm font-medium text-gray-700">
              {rangeLabel()}
            </div>
            <button
              onClick={() => shiftRange(1)}
              disabled={isCurrentRange}
              title={isCurrentRange ? "Can't browse into the future." : undefined}
              className="inline-flex items-center gap-1.5 rounded-full border border-gray-200 bg-white px-3 py-2 text-sm font-medium text-gray-600 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-40"
            >
              Next
              <ChevronRight className="h-4 w-4" aria-hidden />
            </button>
            {!isCurrentRange && (
              <button
                onClick={() => {
                  setAnchorDate(new Date())
                  setPage(1)
                }}
                className="inline-flex items-center gap-1.5 text-sm font-medium text-sky-700 hover:underline"
              >
                <CalendarDays className="h-4 w-4" aria-hidden />
                Back to {viewMode === 'day' ? 'today' : viewMode === 'week' ? 'this week' : 'this month'}
              </button>
            )}

            {ctsEnabled && (
            <button
              onClick={() => setShowCtsModal(true)}
              className="ml-auto inline-flex animate-heartbeat-soft items-center gap-1.5 rounded-full bg-ink px-4 py-2 text-sm font-semibold text-ink-foreground hover:bg-ink/90"
            >
              <ClipboardCheck className="h-4 w-4" aria-hidden />
              CTS Form
            </button>
            )}
            {/* A lead or admin reviewing someone's profile keeps only the CTS Form here; they add and
                import tasks from the Task Log. */}
            {!(isManager && !isOwnProfile) && (
              <>
                {bulkImportEnabled && (
                <button
                  onClick={() => setBulkImporting(true)}
                  className={`${ctsEnabled ? '' : 'ml-auto '}inline-flex items-center gap-1.5 rounded-full border border-gray-200 bg-white px-4 py-2 text-sm font-semibold text-gray-600 hover:bg-gray-50`}
                >
                  <FileUp className="h-4 w-4" aria-hidden />
                  Bulk Import
                </button>
                )}
                <button
                  onClick={() => setFormTarget('new')}
                  className={`${ctsEnabled || bulkImportEnabled ? '' : 'ml-auto '}inline-flex items-center gap-1.5 rounded-full bg-accent px-4 py-2 text-sm font-semibold text-accent-foreground`}
                >
                  <Plus className="h-4 w-4" aria-hidden />
                  Add Submission
                </button>
              </>
            )}
          </div>

          <div className="overflow-hidden card">
            <div className="border-b border-gray-200 bg-gray-50 px-5 py-3 text-sm font-semibold text-gray-700">
              Submissions — {rangeLabel()}
            </div>
            <div className="overflow-x-auto">
              <StackTable className="w-full min-w-[40rem] text-left text-sm">
                <thead className="border-b border-gray-200 bg-gray-50 text-xs uppercase tracking-wider text-gray-500">
                  <tr>
                    <SortableHeader label="Task ID" active={sort.key === 'task_id'} dir={sort.dir} onClick={() => toggleSort('task_id')} />
                    <SortableHeader label="Project" active={sort.key === 'project'} dir={sort.dir} onClick={() => toggleSort('project')} />
                    <SortableHeader label="Stage" active={sort.key === 'stage'} dir={sort.dir} onClick={() => toggleSort('stage')} />
                    <SortableHeader label="Status" active={sort.key === 'status'} dir={sort.dir} onClick={() => toggleSort('status')} />
                    <th className="px-5 py-3">Time</th>
                    {isRst && <SortableHeader label="Started" active={sort.key === 'date'} dir={sort.dir} onClick={() => toggleSort('date')} />}
                    {isRst && <th className="px-5 py-3">Ended</th>}
                    {ctsEnabled && <th className="px-5 py-3">CTS</th>}
                    <th className="px-5 py-3">Requests</th>
                    {!isRst && <SortableHeader label="Date" active={sort.key === 'date'} dir={sort.dir} onClick={() => toggleSort('date')} />}
                    <th className="px-5 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {pagedSubmissions.length === 0 && (
                    <tr>
                      <td colSpan={8 + (ctsEnabled ? 1 : 0) + (isRst ? 1 : 0)} className="px-5 py-6 text-center text-gray-400">
                        No submissions for this {viewMode}.
                      </td>
                    </tr>
                  )}
                  {pagedSubmissions.map((row) => {
                    const extension = timeRequestFor(row.id, 'extension')
                    const reclaim = timeRequestFor(row.id, 'reclaim')
                    const unclaim = timeRequestFor(row.id, 'unclaim')
                    const canRequestExtension = !isManager && EXTENSION_ELIGIBLE_STATUSES.includes(row.status)
                    // Menu items for one extension/reclaim request on this row: a contributor sends,
                    // edits or withdraws their own, or resends one that was denied; a lead/admin files
                    // or denies a pending one, or deletes it.
                    // Octet Mind and RST: the contributor files it themselves on the open form, any
                    // time, so there's no pending step.
                    const selfFiledForm = selfFiledRequestForm(row.project, teamLoaded ? program : null)
                    const timeRequestItems = (type: TimeRequestType, request: TaskRequest | undefined) => {
                      const { noun } = TIME_REQUEST_LABELS[type]
                      if (selfFiledForm && canRequestExtension) {
                        return request?.status === 'approved'
                          ? []
                          : [
                              {
                                label: `Request ${noun}`,
                                icon: type === 'extension' ? Clock : RotateCcw,
                                onClick: () =>
                                  setSelfFiling({ form: selfFiledForm, submission: row, type, mode: request?.status === 'denied' ? 'resend' : 'new', request }),
                              },
                            ]
                      }
                      return [
                        ...(canRequestExtension
                          ? request?.status === 'pending'
                            ? [
                                {
                                  label: `Edit ${noun} request`,
                                  icon: Pencil,
                                  onClick: () => setRequestingExtensionFor({ submission: row, type, mode: 'edit', request }),
                                },
                                { label: `Withdraw ${noun} request`, icon: Undo2, onClick: () => withdrawRequestMutation.mutate(request.id) },
                              ]
                            : request?.status === 'denied'
                              ? [
                                  {
                                    label: `Resend ${noun} request`,
                                    icon: RotateCw,
                                    disabled: outsideShift,
                                    title: outsideShiftHint,
                                    onClick: () => setRequestingExtensionFor({ submission: row, type, mode: 'resend', request }),
                                  },
                                ]
                              : [
                                  {
                                    label: `Request ${noun}`,
                                    icon: type === 'extension' ? Clock : RotateCcw,
                                    disabled: outsideShift,
                                    title: outsideShiftHint,
                                    onClick: () => setRequestingExtensionFor({ submission: row, type, mode: 'new' }),
                                  },
                                ]
                          : []),
                        ...(isManager && request?.status === 'pending'
                          ? [
                              { label: `Request ${noun}`, icon: ExternalLink, onClick: () => handleRequestExtension(request, row) },
                              {
                                label: `Deny ${noun}`,
                                icon: Ban,
                                variant: 'danger' as const,
                                onClick: () => reviewRequestMutation.mutate({ id: request.id, status: 'denied' }),
                              },
                            ]
                          : []),
                        // For an accidental click: back to pending (a Scale form already filed stays filed).
                        ...(isManager && request && request.status !== 'pending'
                          ? [
                              {
                                label: request.status === 'approved' ? `Unapprove ${noun}` : `Undo ${noun} denial`,
                                icon: RotateCcw,
                                onClick: async () => {
                                  const message =
                                    request.status === 'approved'
                                      ? "Unapprove this request? It goes back to pending. If the Scale form was already submitted, that isn't undone."
                                      : 'Undo the denial? It goes back to pending.'
                                  if (await confirmDialog(message, { confirmLabel: request.status === 'approved' ? 'Unapprove' : 'Undo deny' })) {
                                    reopenRequestMutation.mutate(request.id)
                                  }
                                },
                              },
                            ]
                          : []),
                        ...(isManager && request
                          ? [
                              {
                                label: `Delete ${noun} request`,
                                icon: Trash2,
                                variant: 'danger' as const,
                                onClick: async () => {
                                  if (await confirmDialog(`Delete this ${noun} request? This cannot be undone.`, { confirmLabel: 'Delete', danger: true })) {
                                    withdrawRequestMutation.mutate(request.id)
                                  }
                                },
                              },
                            ]
                          : []),
                      ]
                    }
                    // Octet Mind only, filed by the contributor themselves like the other two.
                    const unclaimItems =
                      selfFiledForm === 'task_issues' && canRequestExtension && unclaim?.status !== 'approved'
                        ? [
                            {
                              label: 'Request unclaim',
                              icon: CircleMinus,
                              onClick: () =>
                                setSelfFiling({ form: selfFiledForm, submission: row, type: 'unclaim', mode: unclaim?.status === 'denied' ? 'resend' : 'new', request: unclaim }),
                            },
                          ]
                        : []
                    const badVideoPending = taskRequests.some(
                      (r) => r.task_submission_id === row.id && r.type === 'bad_video' && r.status === 'pending',
                    )
                    // A bad video is only reportable same-day — the video isn't expected to still
                    // be reviewable once the day it was logged has passed.
                    const canReportBadVideo = row.date?.slice(0, 10) === toISODate(new Date())
                    // The Bad Video form is for the Scale projects and Aloha OTS Tasking (RST); Octet Mind has none.
                    const badVideoItems = !hasBadVideoForm(row.project)
                      ? []
                      : [
                          !canReportBadVideo
                            ? { label: 'Report bad video', icon: Flag, disabled: true, title: 'Only reportable on the day it was logged.', onClick: () => {} }
                            : badVideoPending
                              ? { label: 'Bad video report pending', icon: Flag, disabled: true, onClick: () => {} }
                              : { label: 'Report bad video', icon: Flag, onClick: () => setReportingBadVideoFor(row) },
                        ]
                    return (
                    <tr key={row.id} className="hover:bg-gray-50">
                      <td className="whitespace-nowrap px-5 py-3 font-mono text-xs text-gray-500">
                        <span className="inline-flex items-center gap-1.5">
                          {row.task_id ? (
                            <a href={remotasksDiffViewerUrl(row.task_id)} target="_blank" rel="noreferrer" title={row.task_id} className="block max-w-32 truncate text-sky-700 hover:underline">
                              {row.task_id}
                            </a>
                          ) : (
                            '—'
                          )}
                          {row.snipboard_url && (
                            <a href={row.snipboard_url} target="_blank" rel="noreferrer" title="View screenshot" className="text-gray-400 hover:text-sky-700">
                              <Image className="h-3.5 w-3.5" strokeWidth={2} />
                            </a>
                          )}
                          <SharedTaskIdTag task={row} />
                        </span>
                      </td>
                      <td className="px-5 py-3 text-gray-600">
                        <span className="block max-w-40 truncate" title={row.project?.name}>
                          {row.project?.name ?? '—'}
                        </span>
                      </td>
                      <td className="px-5 py-3 uppercase text-gray-600">{row.stage}</td>
                      <td className="px-5 py-3">
                        <div className="flex flex-wrap items-center gap-2">
                          <StatusPill status={row.status} />
                          {canEdit && row.status === 'in_progress' && (
                            <button
                              type="button"
                              onClick={() => confirmSubmit(row)}
                              disabled={submitMutation.isPending && submitMutation.variables === row.id}
                              title="Mark this task as Submitted"
                              className="inline-flex min-h-7 items-center gap-1 rounded-full bg-accent px-2.5 text-xs font-semibold text-accent-foreground transition-colors duration-100 hover:bg-accent-hover disabled:opacity-50 pointer-coarse:min-h-11 pointer-coarse:px-3.5"
                            >
                              <CircleCheck className="h-3.5 w-3.5" aria-hidden />
                              {submitMutation.isPending && submitMutation.variables === row.id ? 'Submitting...' : 'Submit'}
                            </button>
                          )}
                          <BackupFormFailed task={row} />
                        </div>
                      </td>
                      <td className="px-5 py-3">
                        <TaskTimer task={row} canControl={canEdit} editTime={canEdit ? timeEditMode(currentUser, row.user_id, program) : undefined} />
                      </td>
                      {isRst && (
                        <td className="px-5 py-3">
                          <TaskTimeCell value={row.created_at} />
                        </td>
                      )}
                      {isRst && (
                        <td className="px-5 py-3">
                          <TaskTimeCell value={row.ended_at} />
                        </td>
                      )}
                      {ctsEnabled && (
                      <td className="px-5 py-3">
                        {row.cts_submitted_at ? (
                          <span className="inline-flex items-center rounded-full bg-status-success-bg px-2.5 py-0.5 text-xs font-medium text-status-success-text">
                            Sent
                          </span>
                        ) : goesToCts(row.status) ? (
                          <span className="inline-flex items-center rounded-full bg-status-neutral-bg px-2.5 py-0.5 text-xs font-medium text-status-neutral-text">
                            Pending
                          </span>
                        ) : (
                          <span className="text-xs text-gray-400" title="Empty, Rejected/SBQ, Expired and In Progress tasks don't go to CTS">
                            Not for CTS
                          </span>
                        )}
                      </td>
                      )}
                      <td className="px-5 py-3">
                        {extension || reclaim || unclaim ? (
                          <div className="flex flex-wrap gap-1">
                            {[extension, reclaim, unclaim].map(
                              (request) =>
                                request && (
                                  <span
                                    key={request.id}
                                    title={request.reason ?? undefined}
                                    className={`inline-flex items-center whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-medium ${
                                      request.status === 'approved'
                                        ? 'bg-status-success-bg text-status-success-text'
                                        : request.status === 'denied'
                                          ? 'bg-status-danger-bg text-status-danger-text'
                                          : 'bg-status-warning-bg text-status-warning-text'
                                    }`}
                                  >
                                    {request.type === 'reclaim' && 'Reclaim '}
                                    {request.type === 'unclaim' && 'Unclaim '}
                                    {request.status === 'approved' ? 'Approved' : request.status === 'denied' ? 'Denied' : 'Pending'}
                                  </span>
                                ),
                            )}
                          </div>
                        ) : (
                          <span className="text-xs text-gray-300">—</span>
                        )}
                      </td>
                      {!isRst && (
                      <td className="px-5 py-3">
                        {row.date ? (
                          <span className="whitespace-nowrap">
                            <span className="block text-gray-700 tabular-nums">{sheetTime(row.created_at)}</span>
                            <span className="block text-xs text-gray-400 tabular-nums">{sheetDate(row.date.slice(0, 10))}</span>
                          </span>
                        ) : (
                          <span className="text-gray-400">—</span>
                        )}
                      </td>
                      )}
                      <td className="px-5 py-3 text-right">
                        <div className="flex justify-end">
                          <ActionsMenu
                            items={[
                              ...(row.status === 'in_progress'
                                ? [{ label: 'Mark as Submitted', icon: CircleCheck, onClick: () => confirmSubmit(row) }]
                                : []),
                              { label: 'Edit', icon: Pencil, onClick: () => setFormTarget(row) },
                              ...timeRequestItems('extension', extension),
                              ...timeRequestItems('reclaim', reclaim),
                              ...unclaimItems,
                              ...badVideoItems,
                              ...(isManager && ctsEnabled && row.cts_submitted_at
                                ? [
                                    {
                                      label: 'Mark CTS not sent',
                                      icon: Undo2,
                                      onClick: async () => {
                                        if (
                                          await confirmDialog(
                                            `Mark task ${row.task_id ?? ''} as not sent to CTS? It goes back to Pending so it can be sent from the CTS Form again.`,
                                            { confirmLabel: 'Mark not sent' },
                                          )
                                        ) {
                                          unsendCtsMutation.mutate(row.id)
                                        }
                                      },
                                    },
                                  ]
                                : []),
                              {
                                label: 'Delete',
                                icon: Trash2,
                                variant: 'danger',
                                onClick: async () => {
                                  if (await confirmDialog('Delete this submission?', { confirmLabel: 'Delete', danger: true })) {
                                    deleteMutation.mutate(row.id)
                                  }
                                },
                              },
                            ]}
                          />
                        </div>
                      </td>
                    </tr>
                    )
                  })}
                </tbody>
              </StackTable>
            </div>
            {sortedSubmissions.length > 0 && (
              <div className="flex items-center justify-between border-t border-gray-200 px-5 py-3 text-sm text-gray-500">
                <span>
                  Showing {(page - 1) * pageSize + 1}–{Math.min(page * pageSize, sortedSubmissions.length)} of {sortedSubmissions.length}
                </span>
                <div className="flex gap-2">
                  <button
                    disabled={page <= 1}
                    onClick={() => setPage((p) => p - 1)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-gray-200 px-3 py-1 disabled:opacity-40"
                  >
                    <ChevronLeft className="h-4 w-4" aria-hidden />
                    Prev
                  </button>
                  <button
                    disabled={page >= totalPages}
                    onClick={() => setPage((p) => p + 1)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-gray-200 px-3 py-1 disabled:opacity-40"
                  >
                    Next
                    <ChevronRight className="h-4 w-4" aria-hidden />
                  </button>
                </div>
              </div>
            )}
          </div>
        </>
      )}

      {showCtsModal && <CtsFormModal email={email} submissions={ctsEligibleSubmissions} trainer={ctsTrainer} onClose={() => setShowCtsModal(false)} />}

      {formTarget && (
        <TaskSubmissionForm submission={formTarget === 'new' ? undefined : formTarget} onClose={() => setFormTarget(null)} />
      )}

      {bulkImporting && (
        <BulkImportModal projects={allProjects} contributorEmail={email} contributorName={contributorName} onClose={() => setBulkImporting(false)} />
      )}

      {selfFiling && (
        <SelfFileRequestModal
          form={selfFiling.form}
          submissionId={selfFiling.submission.id}
          taskId={selfFiling.submission.task_id}
          cbEmail={selfFiling.submission.cb_email}
          remotasksId={currentUser?.remotasks_id ?? null}
          projectName={selfFiling.submission.project?.name ?? null}
          type={selfFiling.type}
          mode={selfFiling.mode}
          initialReason={selfFiling.request?.reason ?? ''}
          onClose={() => setSelfFiling(null)}
        />
      )}

      {requestingExtensionFor && (
        <TimeRequestReasonModal
          type={requestingExtensionFor.type}
          taskId={requestingExtensionFor.submission.task_id}
          mode={requestingExtensionFor.mode}
          initialReason={requestingExtensionFor.request?.reason ?? ''}
          isPending={requestExtensionMutation.isPending || editRequestMutation.isPending}
          error={requestExtensionMutation.error ?? editRequestMutation.error}
          onSubmit={(reason) => {
            const { submission, type, mode, request } = requestingExtensionFor
            if (mode === 'edit' && request) editRequestMutation.mutate({ id: request.id, reason })
            else requestExtensionMutation.mutate({ submissionId: submission.id, reason, type })
          }}
          onClose={() => {
            setRequestingExtensionFor(null)
            requestExtensionMutation.reset()
            editRequestMutation.reset()
          }}
        />
      )}

      {filingRequest && (
        <FileTimeRequestModal
          initial={filingRequest.fields}
          cbUserId={data?.user?.id ?? null}
          onFiled={() => reviewRequestMutation.mutate({ id: filingRequest.request.id, status: 'approved' })}
          onClose={() => setFilingRequest(null)}
        />
      )}

      {reportingBadVideoFor && (
        <BadVideoReportModal
          submission={{
            id: reportingBadVideoFor.id,
            task_id: reportingBadVideoFor.task_id,
            cb_email: reportingBadVideoFor.cb_email,
          }}
          onClose={() => setReportingBadVideoFor(null)}
        />
      )}
    </>
  )
}

// One highlight number on a peer's profile — a quick "who is this person" read, built entirely
// from aggregate fields the public-view RPC already returns for real (see the comment above where
// these are computed).
function StatCard({ label, value, sublabel, icon }: { label: string; value: number; sublabel?: string; icon?: ReactNode }) {
  return (
    <div className="card p-4">
      <div className="mb-1 flex items-center gap-1.5 text-xs font-medium uppercase tracking-wider text-gray-400">
        {icon}
        {label}
      </div>
      <div className="text-2xl font-bold text-gray-900">
        <CountUp value={value} />
      </div>
      {sublabel && <div className="text-xs text-gray-400">{sublabel}</div>}
    </div>
  )
}
