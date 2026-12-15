import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Navigate, useSearchParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronLeft, ChevronRight, Clock, FileText, Pencil, Plus, Save, Trash2, X } from 'lucide-react'
import { FoldText } from '../components/FoldText'
import { Modal } from '../components/Modal'
import { Select } from '../components/Select'
import { FilterBar, FilterField, toolbarControlClass } from '../components/TableToolbar'
import { useAuth } from '../lib/auth'
import { errorMessage } from '../lib/api'
import { confirmDialog } from '../lib/dialog'
import { usePageTitle } from '../lib/usePageTitle'
import { useNow } from '../lib/useNow'
import { todayIso } from '../lib/week'
import { seesManyTeams } from '../lib/roles'
import {
  CALENDAR_WEEKDAYS,
  EOD_MAX_LENGTH,
  OVERTIME_MAX_HOURS,
  OVERTIME_NOTES_MAX_LENGTH,
  calendarWeeks,
  dayLabel,
  deleteEodReport,
  deleteOvertimeLog,
  fetchDailyUpdates,
  fetchFirstEodDate,
  isMissingEod,
  fetchVisibleLeads,
  formatHours,
  isRestDay,
  monthLabel,
  monthOf,
  saveEodReport,
  saveOvertimeLog,
  shiftMonth,
  validOvertimeHours,
  wasEdited,
  type EodReport,
  type OvertimeLog,
} from '../lib/dailyUpdates'

// Daily Updates: a lead's EOD report and overtime log, on a month calendar. A lead writes their own;
// admins and team managers pick a lead and read theirs.

const inputClass = 'w-full rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm outline-none focus:border-accent'
const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/
// The calendar fills the screen from this width up, where the day panel sits beside it. Narrower,
// the day panel is under the calendar, so the calendar keeps its natural height.
const FILL_QUERY = '(min-width: 1024px)'
// Never shorter than this, so a short window doesn't squash the days.
const FILL_MIN_PX = 560

/**
 * The height that takes an element from where it starts down to the bottom of the page's scrolling
 * area (less its bottom padding), or null on narrow screens. Follows window and layout changes.
 */
function useFillHeight(deps: unknown[]) {
  const ref = useRef<HTMLDivElement>(null)
  const [height, setHeight] = useState<number | null>(null)
  useLayoutEffect(() => {
    const el = ref.current
    const scroller = el?.closest('main')
    if (!el || !scroller) return
    const query = window.matchMedia(FILL_QUERY)
    const update = () => {
      if (!query.matches) return setHeight(null)
      const top = el.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop
      const bottomPadding = parseFloat(getComputedStyle(scroller).paddingBottom) || 0
      setHeight(Math.max(FILL_MIN_PX, Math.floor(scroller.clientHeight - top - bottomPadding)))
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(scroller)
    query.addEventListener('change', update)
    return () => {
      observer.disconnect()
      query.removeEventListener('change', update)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps)
  return { ref, height }
}

export function DailyUpdates() {
  usePageTitle('Daily Updates')
  const { user } = useAuth()
  if (!user) return null
  if (user.role === 'lead') return <DailyUpdatesView leadId={user.id} editable />
  if (seesManyTeams(user.role)) return <ManagerDailyUpdates />
  return <Navigate to="/" replace />
}

/** Admins and team managers: pick a lead, then read their calendar. */
function ManagerDailyUpdates() {
  const [params, setParams] = useSearchParams()
  const { data: leads, isLoading, error } = useQuery({ queryKey: ['daily-updates-leads'], queryFn: fetchVisibleLeads, staleTime: 60_000 })
  const chosen = params.get('lead')
  const leadId = leads?.some((lead) => lead.id === chosen) ? chosen : (leads?.[0]?.id ?? null)

  const picker = (
    <FilterBar>
      <FilterField label="Lead" id="daily-updates-lead">
        <Select
          id="daily-updates-lead"
          fullWidth
          value={leadId ?? ''}
          onChange={(value) =>
            setParams(
              (prev) => {
                const next = new URLSearchParams(prev)
                next.set('lead', value)
                return next
              },
              { replace: true },
            )
          }
          options={(leads ?? []).map((lead) => ({ value: lead.id, label: lead.name }))}
          className={toolbarControlClass}
        />
      </FilterField>
    </FilterBar>
  )

  if (error) return <PageHeader subtitle=""><ErrorNote error={error} fallback="Could not load the leads." /></PageHeader>
  if (isLoading) return <PageHeader subtitle=""><p className="text-sm text-gray-400">Loading...</p></PageHeader>
  if (!leadId) {
    return (
      <PageHeader subtitle="">
        <p className="text-sm text-gray-500">There are no active leads to show.</p>
      </PageHeader>
    )
  }
  const leadName = leads?.find((lead) => lead.id === leadId)?.name ?? 'This lead'
  return <DailyUpdatesView key={leadId} leadId={leadId} leadName={leadName} editable={false} toolbar={picker} />
}

function PageHeader({ subtitle, children }: { subtitle: string; children?: ReactNode }) {
  return (
    <div>
      <div className="mb-6">
        <h1 className="text-3xl font-medium text-gray-900 sm:text-4xl"><FoldText text="Daily Updates" /></h1>
        {subtitle && <p className="text-sm text-gray-500">{subtitle}</p>}
      </div>
      {children}
    </div>
  )
}

function ErrorNote({ error, fallback }: { error: unknown; fallback: string }) {
  return (
    <div role="alert" className="mb-4 rounded-lg bg-status-danger-bg px-4 py-2.5 text-sm text-status-danger-text">
      {errorMessage(error, fallback)}
    </div>
  )
}

type Editing = { kind: 'eod' | 'overtime'; date: string } | null

function DailyUpdatesView({
  leadId,
  leadName,
  editable,
  toolbar,
}: {
  leadId: string
  leadName?: string
  editable: boolean
  toolbar?: ReactNode
}) {
  const now = useNow(60_000)
  const today = todayIso(now)
  const [params, setParams] = useSearchParams()
  const monthParam = params.get('month')
  const month = monthParam && MONTH_PATTERN.test(monthParam) ? monthParam : monthOf(today)
  const [selected, setSelected] = useState<string>(today)
  const [editing, setEditing] = useState<Editing>(null)

  // A new month opens on today if it's in it, otherwise on the 1st.
  useEffect(() => {
    setSelected((current) => (monthOf(current) === month ? current : monthOf(today) === month ? today : `${month}-01`))
  }, [month, today])

  const setMonth = (next: string) =>
    setParams(
      (prev) => {
        const nextParams = new URLSearchParams(prev)
        if (next === monthOf(today)) nextParams.delete('month')
        else nextParams.set('month', next)
        return nextParams
      },
      { replace: true },
    )

  const { data, isLoading, error } = useQuery({
    queryKey: ['daily-updates', leadId, month],
    queryFn: () => fetchDailyUpdates(leadId, month),
  })

  const { data: firstEod = null } = useQuery({
    queryKey: ['daily-updates-first-eod', leadId],
    queryFn: () => fetchFirstEodDate(leadId),
  })

  const eodByDate = useMemo(() => new Map((data?.eods ?? []).map((eod) => [eod.date, eod])), [data])
  const overtimeByDate = useMemo(() => new Map((data?.overtime ?? []).map((log) => [log.date, log])), [data])
  const weeks = useMemo(() => calendarWeeks(month), [month])

  const overtimeTotal = (data?.overtime ?? []).reduce((sum, log) => sum + log.hours, 0)
  const missingEods = weeks.flat().filter((day) => day && isMissingEod(day, today, firstEod, eodByDate.has(day))).length

  // Recomputed when something above the calendar comes or goes (the lead picker, an error).
  const fill = useFillHeight([Boolean(toolbar), Boolean(error)])

  const subtitle = editable
    ? 'Your end-of-day reports and overtime. Sunday and Monday are rest days: work on them is logged as overtime.'
    : `${leadName}'s end-of-day reports and overtime. Sunday and Monday are rest days.`

  return (
    <PageHeader subtitle={subtitle}>
      {toolbar}
      {error && <ErrorNote error={error} fallback="Could not load the daily updates." />}

      <div
        ref={fill.ref}
        style={fill.height ? { height: fill.height } : undefined}
        className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]"
      >
        <section className="card flex min-h-0 flex-col p-4 sm:p-5" aria-label="Calendar">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setMonth(shiftMonth(month, -1))}
                className="flex h-9 w-9 items-center justify-center rounded-full text-gray-600 hover:bg-gray-100 pointer-coarse:h-11 pointer-coarse:w-11"
                aria-label="Previous month"
              >
                <ChevronLeft className="h-4 w-4" aria-hidden />
              </button>
              <h2 className="min-w-40 text-center font-display text-lg font-medium text-gray-900">{monthLabel(month)}</h2>
              <button
                type="button"
                onClick={() => setMonth(shiftMonth(month, 1))}
                className="flex h-9 w-9 items-center justify-center rounded-full text-gray-600 hover:bg-gray-100 pointer-coarse:h-11 pointer-coarse:w-11"
                aria-label="Next month"
              >
                <ChevronRight className="h-4 w-4" aria-hidden />
              </button>
              {month !== monthOf(today) && (
                <button
                  type="button"
                  onClick={() => {
                    setMonth(monthOf(today))
                    setSelected(today)
                  }}
                  className="ml-1 rounded-full border border-gray-200 px-3 py-1 text-xs font-medium text-gray-600 hover:bg-gray-50"
                >
                  Today
                </button>
              )}
            </div>
            <dl className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-gray-500">
              <div className="flex gap-1">
                <dt>EODs</dt>
                <dd className="font-semibold tabular-nums text-gray-800">{data?.eods.length ?? 0}</dd>
              </div>
              <div className="flex gap-1">
                <dt>Missing</dt>
                <dd className={`font-semibold tabular-nums ${missingEods ? 'text-status-danger-text' : 'text-gray-800'}`}>{missingEods}</dd>
              </div>
              <div className="flex gap-1">
                <dt>Overtime</dt>
                <dd className="font-semibold tabular-nums text-gray-800">
                  {formatHours(overtimeTotal)} · {data?.overtime.length ?? 0} day{data?.overtime.length === 1 ? '' : 's'}
                </dd>
              </div>
            </dl>
          </div>

          <div className="grid grid-cols-7 gap-1 text-center text-[11px] font-semibold uppercase tracking-wider text-gray-500 sm:gap-1.5">
            {CALENDAR_WEEKDAYS.map((day, i) => (
              <div key={day} className={`pb-1 ${i >= 5 ? 'text-status-warning-text' : ''}`}>
                {day}
                {i >= 5 && <span className="sr-only"> (rest day)</span>}
              </div>
            ))}
          </div>
          {/* Filling the screen, the weeks share the height equally. */}
          <div className={`grid flex-1 auto-rows-fr grid-cols-7 gap-1 sm:gap-1.5 ${isLoading ? 'opacity-60' : ''}`}>
            {weeks.flat().map((day, i) =>
              day ? (
                <DayCell
                  key={day}
                  day={day}
                  today={today}
                  selected={day === selected}
                  eod={eodByDate.get(day)}
                  overtime={overtimeByDate.get(day)}
                  missing={isMissingEod(day, today, firstEod, eodByDate.has(day))}
                  onSelect={() => setSelected(day)}
                />
              ) : (
                <div key={`blank-${i}`} aria-hidden />
              ),
            )}
          </div>

          <div className="mt-4 flex flex-wrap gap-x-4 gap-y-1 text-xs text-gray-500">
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full bg-status-success-text" aria-hidden /> EOD filed
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full bg-status-warning-text" aria-hidden /> Overtime
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full bg-status-danger-text" aria-hidden /> No EOD on a workday (since the first EOD)
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-3 w-3 rounded bg-gray-100" aria-hidden /> Rest day
            </span>
          </div>
        </section>

        <DayPanel
          day={selected}
          today={today}
          editable={editable}
          eod={eodByDate.get(selected)}
          overtime={overtimeByDate.get(selected)}
          onEdit={setEditing}
          leadId={leadId}
          month={month}
        />
      </div>

      {editing?.kind === 'eod' && (
        <EodModal leadId={leadId} date={editing.date} existing={eodByDate.get(editing.date)} onClose={() => setEditing(null)} />
      )}
      {editing?.kind === 'overtime' && (
        <OvertimeModal leadId={leadId} date={editing.date} existing={overtimeByDate.get(editing.date)} onClose={() => setEditing(null)} />
      )}
    </PageHeader>
  )
}

function DayCell({
  day,
  today,
  selected,
  eod,
  overtime,
  missing,
  onSelect,
}: {
  day: string
  today: string
  selected: boolean
  eod: EodReport | undefined
  overtime: OvertimeLog | undefined
  missing: boolean
  onSelect: () => void
}) {
  const rest = isRestDay(day)
  const future = day > today
  const parts = [dayLabel(day), rest ? 'rest day' : null, eod ? 'EOD filed' : missing ? 'no EOD' : null, overtime ? `${formatHours(overtime.hours)} overtime` : null]
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={selected}
      aria-label={parts.filter(Boolean).join(', ')}
      className={`flex min-h-16 flex-col items-stretch rounded-lg border p-1.5 text-left transition-colors duration-100 sm:min-h-20 sm:p-2 ${
        selected ? 'border-accent ring-1 ring-accent' : 'border-gray-100 hover:border-gray-300'
      } ${rest ? 'bg-gray-50' : 'bg-white'} ${future ? 'opacity-50' : ''}`}
    >
      <span
        className={`self-start text-xs font-semibold tabular-nums ${
          day === today ? 'flex h-6 w-6 items-center justify-center rounded-full bg-accent text-accent-foreground' : 'text-gray-700'
        }`}
      >
        {Number(day.slice(8))}
      </span>
      <span className="mt-auto flex flex-col gap-0.5">
        {eod && (
          <span className="flex items-center gap-1 text-[11px] font-medium text-status-success-text">
            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-status-success-text" aria-hidden />
            <span className="hidden sm:inline">EOD</span>
          </span>
        )}
        {missing && (
          <span className="flex items-center gap-1 text-[11px] font-medium text-status-danger-text">
            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-status-danger-text" aria-hidden />
            <span className="hidden sm:inline">No EOD</span>
          </span>
        )}
        {overtime && (
          <span className="flex items-center gap-1 text-[11px] font-medium text-status-warning-text">
            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-status-warning-text" aria-hidden />
            <span className="hidden tabular-nums sm:inline">OT {formatHours(overtime.hours)}</span>
          </span>
        )}
      </span>
    </button>
  )
}

function DayPanel({
  day,
  today,
  editable,
  eod,
  overtime,
  onEdit,
  leadId,
  month,
}: {
  day: string
  today: string
  editable: boolean
  eod: EodReport | undefined
  overtime: OvertimeLog | undefined
  onEdit: (editing: Editing) => void
  leadId: string
  month: string
}) {
  const queryClient = useQueryClient()
  const rest = isRestDay(day)
  const future = day > today
  const canWrite = editable && !future

  const remove = useMutation({
    mutationFn: async (what: 'eod' | 'overtime') => {
      if (what === 'eod' && eod) await deleteEodReport(eod.id)
      if (what === 'overtime' && overtime) await deleteOvertimeLog(overtime.id)
    },
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: ['daily-updates', leadId, month] }),
        queryClient.invalidateQueries({ queryKey: ['daily-updates-first-eod', leadId] }),
      ]),
  })

  async function confirmRemove(what: 'eod' | 'overtime') {
    const ok = await confirmDialog(what === 'eod' ? 'Delete this EOD report?' : 'Delete this overtime log?', { confirmLabel: 'Delete', danger: true })
    if (ok) remove.mutate(what)
  }

  return (
    <aside className="card flex min-h-0 flex-col gap-4 overflow-y-auto p-4 sm:p-5" aria-label="Selected day">
      <div>
        <h2 className="font-display text-lg font-medium text-gray-900">{dayLabel(day)}</h2>
        <p className="text-xs text-gray-500">
          {rest ? 'Rest day. Any work is overtime.' : 'Workday'}
          {day === today ? ' · Today' : ''}
        </p>
      </div>

      {remove.error && <ErrorNote error={remove.error} fallback="Could not delete it." />}

      <section>
        <div className="mb-2 flex items-center justify-between gap-2">
          <h3 className="flex items-center gap-1.5 text-sm font-semibold text-gray-800">
            <FileText className="h-4 w-4 text-gray-400" aria-hidden /> EOD report
          </h3>
          {canWrite && eod && (
            <EntryActions onEdit={() => onEdit({ kind: 'eod', date: day })} onDelete={() => confirmRemove('eod')} busy={remove.isPending} />
          )}
        </div>
        {eod ? (
          <>
            <p className="whitespace-pre-wrap break-words text-sm text-gray-700">{eod.body}</p>
            <EntryStamp entry={eod} />
          </>
        ) : future ? (
          <p className="text-sm text-gray-400">This day hasn't happened yet.</p>
        ) : canWrite ? (
          <AddButton label="Write EOD report" onClick={() => onEdit({ kind: 'eod', date: day })} primary={!rest} />
        ) : (
          <p className="text-sm text-gray-400">{rest ? 'No EOD (rest day).' : 'No EOD filed.'}</p>
        )}
      </section>

      <section className="border-t border-gray-100 pt-4">
        <div className="mb-2 flex items-center justify-between gap-2">
          <h3 className="flex items-center gap-1.5 text-sm font-semibold text-gray-800">
            <Clock className="h-4 w-4 text-gray-400" aria-hidden /> Overtime
          </h3>
          {canWrite && overtime && (
            <EntryActions onEdit={() => onEdit({ kind: 'overtime', date: day })} onDelete={() => confirmRemove('overtime')} busy={remove.isPending} />
          )}
        </div>
        {overtime ? (
          <>
            <p className="mb-1 text-2xl font-semibold tabular-nums text-status-warning-text">{formatHours(overtime.hours)}</p>
            <p className="whitespace-pre-wrap break-words text-sm text-gray-700">{overtime.notes}</p>
            <EntryStamp entry={overtime} />
          </>
        ) : future ? (
          <p className="text-sm text-gray-400">This day hasn't happened yet.</p>
        ) : canWrite ? (
          <AddButton label="Log overtime" onClick={() => onEdit({ kind: 'overtime', date: day })} primary={rest} />
        ) : (
          <p className="text-sm text-gray-400">No overtime.</p>
        )}
      </section>
    </aside>
  )
}

function AddButton({ label, onClick, primary }: { label: string; onClick: () => void; primary: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={
        primary
          ? 'inline-flex items-center gap-1.5 rounded-full bg-accent px-4 py-2 text-sm font-semibold text-accent-foreground hover:bg-accent-hover'
          : 'inline-flex items-center gap-1.5 rounded-full border border-gray-200 bg-white px-4 py-2 text-sm font-semibold text-gray-700 hover:bg-gray-50'
      }
    >
      <Plus className="h-4 w-4" aria-hidden />
      {label}
    </button>
  )
}

function EntryActions({ onEdit, onDelete, busy }: { onEdit: () => void; onDelete: () => void; busy: boolean }) {
  return (
    <div className="flex gap-1">
      <button
        type="button"
        onClick={onEdit}
        className="flex h-8 w-8 items-center justify-center rounded-full text-gray-500 hover:bg-gray-100 hover:text-gray-900 pointer-coarse:h-11 pointer-coarse:w-11"
        aria-label="Edit"
        title="Edit"
      >
        <Pencil className="h-4 w-4" aria-hidden />
      </button>
      <button
        type="button"
        onClick={onDelete}
        aria-busy={busy}
        className="flex h-8 w-8 items-center justify-center rounded-full text-gray-500 hover:bg-status-danger-bg hover:text-status-danger-text pointer-coarse:h-11 pointer-coarse:w-11"
        aria-label="Delete"
        title="Delete"
      >
        <Trash2 className="h-4 w-4" aria-hidden />
      </button>
    </div>
  )
}

function EntryStamp({ entry }: { entry: { created_at: string; updated_at: string } }) {
  const fmt = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Singapore' })
  return (
    <p className="mt-2 text-xs text-gray-400">
      Saved {fmt(entry.created_at)}
      {wasEdited(entry) ? ` · edited ${fmt(entry.updated_at)}` : ''}
    </p>
  )
}

function ModalButtons({ onClose, saving, label }: { onClose: () => void; saving: boolean; label: string }) {
  return (
    <div className="mt-2 flex justify-end gap-2">
      <button type="button" onClick={onClose} className="inline-flex items-center gap-1.5 rounded-lg border border-gray-200 px-4 py-2 text-sm font-medium text-gray-600">
        <X className="h-4 w-4" aria-hidden />
        Cancel
      </button>
      <button type="submit" aria-busy={saving} className="inline-flex items-center gap-1.5 rounded-full bg-accent px-4 py-2 text-sm font-semibold text-accent-foreground">
        <Save className="h-4 w-4" aria-hidden />
        {saving ? 'Saving...' : label}
      </button>
    </div>
  )
}

function EodModal({ leadId, date, existing, onClose }: { leadId: string; date: string; existing: EodReport | undefined; onClose: () => void }) {
  const queryClient = useQueryClient()
  const [body, setBody] = useState(existing?.body ?? '')
  const [problem, setProblem] = useState<string | null>(null)
  const save = useMutation({
    mutationFn: () => saveEodReport(leadId, date, body),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['daily-updates', leadId, monthOf(date)] }),
        queryClient.invalidateQueries({ queryKey: ['daily-updates-first-eod', leadId] }),
      ])
      onClose()
    },
  })

  return (
    <Modal title={`${existing ? 'Edit' : 'Write'} EOD report`} onClose={onClose} maxWidthClassName="max-w-lg">
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault()
          if (save.isPending) return
          if (!body.trim()) return setProblem('Write what you got done today.')
          setProblem(null)
          save.mutate()
        }}
      >
        <p className="text-sm text-gray-600">{dayLabel(date)}</p>
        <label className="block">
          <span className="mb-1 block text-sm font-medium text-gray-700">What did you get done?</span>
          <textarea
            rows={10}
            autoFocus
            maxLength={EOD_MAX_LENGTH}
            value={body}
            onChange={(e) => setBody(e.target.value)}
            placeholder={'- Checked the team\'s attendance\n- Reviewed 20 tasks\n- Blockers, plans for tomorrow...'}
            className={inputClass}
          />
          <span className="mt-1 block text-right text-xs text-gray-400 tabular-nums">
            {body.length} / {EOD_MAX_LENGTH}
          </span>
        </label>
        {(problem || save.error) && (
          <p role="alert" className="text-sm text-status-danger-text">
            {problem ?? errorMessage(save.error, 'Could not save the EOD report.')}
          </p>
        )}
        <ModalButtons onClose={onClose} saving={save.isPending} label="Save EOD" />
      </form>
    </Modal>
  )
}

function OvertimeModal({ leadId, date, existing, onClose }: { leadId: string; date: string; existing: OvertimeLog | undefined; onClose: () => void }) {
  const queryClient = useQueryClient()
  const [hours, setHours] = useState(existing ? String(existing.hours) : '')
  const [notes, setNotes] = useState(existing?.notes ?? '')
  const [problem, setProblem] = useState<string | null>(null)
  const save = useMutation({
    mutationFn: () => saveOvertimeLog(leadId, date, Number(hours), notes),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['daily-updates', leadId, monthOf(date)] })
      onClose()
    },
  })

  return (
    <Modal title={`${existing ? 'Edit' : 'Log'} overtime`} onClose={onClose}>
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault()
          if (save.isPending) return
          if (!validOvertimeHours(Number(hours))) return setProblem(`Enter the hours, from 0.25 to ${OVERTIME_MAX_HOURS}, in quarter hours (e.g. 1.5).`)
          if (!notes.trim()) return setProblem('Say what you worked on.')
          setProblem(null)
          save.mutate()
        }}
      >
        <p className="text-sm text-gray-600">
          {dayLabel(date)}
          {isRestDay(date) ? ' · rest day' : ''}
        </p>
        <label className="block">
          <span className="mb-1 block text-sm font-medium text-gray-700">Hours</span>
          <input
            type="number"
            inputMode="decimal"
            min={0.25}
            max={OVERTIME_MAX_HOURS}
            step={0.25}
            autoFocus
            value={hours}
            onChange={(e) => setHours(e.target.value)}
            className={`${inputClass} max-w-32 tabular-nums`}
          />
        </label>
        <label className="block">
          <span className="mb-1 block text-sm font-medium text-gray-700">What did you work on?</span>
          <textarea rows={5} maxLength={OVERTIME_NOTES_MAX_LENGTH} value={notes} onChange={(e) => setNotes(e.target.value)} className={inputClass} />
        </label>
        {(problem || save.error) && (
          <p role="alert" className="text-sm text-status-danger-text">
            {problem ?? errorMessage(save.error, 'Could not save the overtime.')}
          </p>
        )}
        <ModalButtons onClose={onClose} saving={save.isPending} label="Save overtime" />
      </form>
    </Modal>
  )
}
