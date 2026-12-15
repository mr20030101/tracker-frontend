import { useMemo, useState, type ReactNode } from 'react'
import { FoldText } from '../components/FoldText'
import { Link } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Circle, CircleCheck, ExternalLink, Pencil, Plus } from 'lucide-react'
import type { ColumnDef } from '@tanstack/react-table'
import { api } from '../lib/api'
import { useAuth } from '../lib/auth'
import { confirmDialog } from '../lib/dialog'
import { remotasksDiffViewerUrl } from '../lib/remotasks'
import {
  addTaskAudit,
  deleteTaskAudit,
  fetchTaskAudits,
  ONE_ON_ONE_LABELS,
  setOneOnOneStatus,
  STAGE_LABELS,
  updateTaskAudit,
  type OneOnOneStatus,
  type TaskAudit,
  type TaskAuditInput,
} from '../lib/taskAudits'
import { contributorPath } from '../lib/urlRef'
import { usePageTitle } from '../lib/usePageTitle'
import type { Project, User } from '../types'
import { fetchProjectLeads } from '../lib/cbProjects'
import { fetchTeamFeaturesList } from '../lib/teamFeatures'
import { AuditEntryModal } from '../components/AuditEntryModal'
import { Avatar } from '../components/Avatar'
import { DataTable } from '../components/DataTable'
import { Select } from '../components/Select'
import { CopyButton } from '../components/SubmissionDetailsModal'
import { FilterBar, FilterField, SearchInput, SegmentedTabs, toolbarControlClass } from '../components/TableToolbar'
import { seesManyTeams } from '../lib/roles'
import { useManagedLeadIds } from '../lib/useManagedLeadIds'

type AuditFilter = 'all' | 'errors' | 'low' | 'one_on_one_pending'

interface Row extends TaskAudit {
  // The audited person's profile, for older audits made from a logged task; null for typed-in names.
  cb: User | null
}

const EVERYONE = 'everyone'

function StatTile({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <div className="card p-5">
      <div className="text-xs font-semibold uppercase tracking-wider text-gray-400">{label}</div>
      <div className="mt-1 text-3xl font-bold text-gray-900">{children}</div>
      {hint && <div className="mt-1 text-xs text-gray-500">{hint}</div>}
    </div>
  )
}

function ScorePill({ score }: { score: number }) {
  return (
    <span
      className={`inline-flex whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-medium ${
        score >= 4
          ? 'bg-status-success-bg text-status-success-text'
          : score === 3
            ? 'bg-status-warning-bg text-status-warning-text'
            : 'bg-status-danger-bg text-status-danger-text'
      }`}
    >
      Score {score}
    </span>
  )
}

/**
 * The row's coaching status, as one toggle: an empty circle while it's still to coach, a green
 * check (and the day) once coached. Clicking it switches between the two.
 */
function CoachingToggle({ audit, saving, onToggle }: { audit: TaskAudit; saving: boolean; onToggle: () => void }) {
  const done = audit.one_on_one_status === 'done'
  const when = done && audit.one_on_one_at ? new Date(audit.one_on_one_at) : null
  return (
    <button
      type="button"
      role="switch"
      aria-checked={done}
      aria-busy={saving}
      onClick={onToggle}
      title={
        done
          ? [
              'Coached',
              audit.one_on_one_marker ? ` by ${audit.one_on_one_marker.name}` : '',
              when ? `, ${when.toLocaleString()}` : '',
              '. Click to set it back to To coach.',
            ].join('')
          : 'Click once you\'ve gone over this audit with them'
      }
      className="group -mx-1.5 -my-1 flex items-start gap-2 rounded-lg px-1.5 py-1 text-left hover:bg-gray-100"
    >
      {done ? (
        <CircleCheck className="mt-px h-4 w-4 shrink-0 text-status-success-text" aria-hidden />
      ) : (
        <Circle className="mt-px h-4 w-4 shrink-0 text-gray-400 group-hover:text-status-success-text" aria-hidden />
      )}
      <span className="flex flex-col">
        <span className={`whitespace-nowrap text-xs font-medium ${done ? 'text-status-success-text' : 'text-gray-500 group-hover:text-gray-800'}`}>
          {saving ? 'Saving...' : ONE_ON_ONE_LABELS[audit.one_on_one_status]}
        </span>
        {when && <span className="whitespace-nowrap text-[11px] text-gray-400">{when.toLocaleDateString()}</span>}
      </span>
    </button>
  )
}

export function Audits() {
  usePageTitle('Audits')
  const { user } = useAuth()
  // The RST team manager gets the admin's view of every RST team (the database limits them to RST).
  const isAdmin = seesManyTeams(user?.role)
  const isTeamManager = user?.role === 'team_manager'
  const managedLeadIds = useManagedLeadIds(user?.role)
  const queryClient = useQueryClient()
  const [leadId, setLeadId] = useState(isAdmin ? EVERYONE : (user?.id ?? ''))
  const [personFilter, setPersonFilter] = useState('')
  const [filter, setFilter] = useState<AuditFilter>('all')
  const [search, setSearch] = useState('')
  // null: closed; 'new': adding one; otherwise the audit being edited.
  const [editing, setEditing] = useState<TaskAudit | 'new' | null>(null)

  // Same key as the Users page. A lead's RLS only returns their own team (and themselves).
  const { data: users, isLoading: usersLoading } = useQuery({
    queryKey: ['users'],
    queryFn: async () => (await api.get<User[]>('/users')).data,
  })
  const { data: audits = [], isLoading: auditsLoading, error: auditsError } = useQuery({
    queryKey: ['task-audits'],
    queryFn: fetchTaskAudits,
  })
  const { data: projects = [] } = useQuery({
    queryKey: ['projects'],
    queryFn: async () => (await api.get<Project[]>('/projects')).data,
  })
  const { data: projectLeads = [] } = useQuery({ queryKey: ['project-leads', 'all'], queryFn: fetchProjectLeads })


  // Audits are for the RST team: an admin's team filter lists the RST teams only.
  const { data: teamFeatures } = useQuery({ queryKey: ['team-features-list'], queryFn: fetchTeamFeaturesList, enabled: isAdmin && !isTeamManager })
  const rstLeadIds = useMemo(
    () =>
      new Set(
        isTeamManager
          ? managedLeadIds
          : isAdmin
            ? [...(teamFeatures ?? new Map()).entries()].filter(([, f]) => f.program === 'rst').map(([id]) => id)
            : user
              ? [user.id]
              : [],
      ),
    [isAdmin, isTeamManager, managedLeadIds, teamFeatures, user],
  )
  // The projects audits are filed on: a lead's own; for an admin, the RST teams' projects.
  const auditProjects = useMemo(() => {
    const ids = new Set(projectLeads.filter((row) => (isAdmin ? rstLeadIds.has(row.lead_id) : row.lead_id === user?.id)).map((row) => row.project_id))
    return projects.filter((p) => ids.has(p.id))
  }, [isAdmin, projects, projectLeads, rstLeadIds, user?.id])

  const leadOptions = useMemo(
    () => [
      { value: EVERYONE, label: 'Every RST team' },
      ...(users ?? []).filter((u) => u.role === 'lead' && rstLeadIds.has(u.id)).map((u) => ({ value: u.id, label: `${u.name}'s team` })),
    ],
    [users, rstLeadIds],
  )

  const usersById = useMemo(() => new Map((users ?? []).map((u) => [u.id, u])), [users])
  const team = useMemo(
    () =>
      (users ?? []).filter(
        (u) => u.role === 'contributor' && !u.is_bot && u.lead_id !== null && rstLeadIds.has(u.lead_id) && (leadId === EVERYONE || u.lead_id === leadId),
      ),
    [users, leadId, rstLeadIds],
  )

  // An audit is its auditor's team's, or (older audits) its CB's lead's: another team's audits on a
  // shared project stay out (see 20261208_audits_team_scope.sql). "Every RST team" also takes the
  // ones an admin or team manager filed; older Bootcamp audits stay out.
  const teamRows = useMemo<Row[]>(() => {
    const leads = leadId === EVERYONE ? rstLeadIds : new Set([leadId])
    return audits.flatMap((a) => {
      const cb = (a.cb_user_id && usersById.get(a.cb_user_id)) || null
      const auditor = a.audited_by ? usersById.get(a.audited_by) : undefined
      const onTeam =
        (a.audited_by !== null && leads.has(a.audited_by)) ||
        (cb?.lead_id != null && leads.has(cb.lead_id)) ||
        (leadId === EVERYONE && !cb && (a.audited_by === user?.id || (auditor !== undefined && auditor.role !== 'lead')))
      return onTeam ? [{ ...a, cb }] : []
    })
  }, [audits, usersById, leadId, rstLeadIds, user?.id])

  const personKey = (name: string) => name.trim().toLowerCase()
  const personOptions = useMemo(() => {
    const people = new Map<string, { name: string; count: number }>()
    for (const r of teamRows) {
      const entry = people.get(personKey(r.cb_name)) ?? { name: r.cb_name, count: 0 }
      entry.count += 1
      people.set(personKey(r.cb_name), entry)
    }
    return [
      { value: '', label: 'Everyone' },
      ...[...people.entries()]
        .sort((a, b) => a[1].name.localeCompare(b[1].name))
        .map(([key, { name, count }]) => ({ value: key, label: `${name} (${count})` })),
    ]
  }, [teamRows])

  // Offered while typing a name: the team's CBs and everyone audited before.
  const nameSuggestions = useMemo(
    () => [...new Set([...team.map((u) => u.name), ...audits.map((a) => a.cb_name)].map((n) => n.trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b)),
    [team, audits],
  )

  const withErrors = teamRows.filter((r) => r.errors)
  const low = teamRows.filter((r) => r.score <= 3)
  const oneOnOnePending = teamRows.filter((r) => r.one_on_one_status === 'pending')
  const averageScore = teamRows.length ? teamRows.reduce((sum, r) => sum + r.score, 0) / teamRows.length : null
  const peopleAudited = new Set(teamRows.map((r) => personKey(r.cb_name))).size

  const shown = useMemo(() => {
    const term = search.trim().toLowerCase()
    return teamRows.filter(
      (r) =>
        (filter === 'all' ||
          (filter === 'errors' ? Boolean(r.errors) : filter === 'low' ? r.score <= 3 : r.one_on_one_status === 'pending')) &&
        (!personFilter || personKey(r.cb_name) === personFilter) &&
        (!term ||
          r.task_id.toLowerCase().includes(term) ||
          r.cb_name.toLowerCase().includes(term) ||
          (r.cb?.email ?? '').toLowerCase().includes(term) ||
          (r.project?.name ?? '').toLowerCase().includes(term) ||
          (r.errors ?? '').toLowerCase().includes(term) ||
          (r.one_on_one_notes ?? '').toLowerCase().includes(term)),
    )
  }, [teamRows, filter, personFilter, search])

  const save = useMutation({
    mutationFn: (input: TaskAuditInput) =>
      editing && editing !== 'new' ? updateTaskAudit(editing.id, input, user!.id) : addTaskAudit(input, user!.id),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['task-audits'] })
      setEditing(null)
    },
  })
  // The row's coaching toggle: just the coaching (1:1) status, without opening the audit.
  const markOneOnOne = useMutation({
    mutationFn: ({ id, status }: { id: number; status: OneOnOneStatus }) => setOneOnOneStatus(id, status),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['task-audits'] }),
  })

  // Marking coached is one click; undoing it asks first, since it clears who marked it and when.
  async function toggleCoaching(audit: TaskAudit) {
    if (audit.one_on_one_status === 'done') {
      const ok = await confirmDialog(`Set the audit of task ${audit.task_id} back to To coach?`, { confirmLabel: 'Set to To coach' })
      if (!ok) return
    }
    markOneOnOne.mutate({ id: audit.id, status: audit.one_on_one_status === 'done' ? 'pending' : 'done' })
  }
  const remove = useMutation({
    mutationFn: (id: number) => deleteTaskAudit(id),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['task-audits'] })
      setEditing(null)
    },
  })

  function open(audit: TaskAudit | 'new') {
    save.reset()
    remove.reset()
    setEditing(audit)
  }

  async function handleDelete(audit: TaskAudit) {
    if (await confirmDialog(`Delete the audit of task ${audit.task_id}?`, { confirmLabel: 'Delete', danger: true })) {
      remove.mutate(audit.id)
    }
  }

  const columns = useMemo<ColumnDef<Row, any>[]>(
    () => [
      {
        id: 'cb',
        accessorFn: (r) => r.cb_name,
        header: 'Person',
        cell: ({ row }) => {
          const { cb, cb_name } = row.original
          // Older audits link to the CB's profile; typed-in names are plain text.
          return cb ? (
            <Link to={contributorPath(cb.email)} className="flex items-center gap-3 hover:underline">
              <Avatar name={cb_name} photoUrl={cb.avatar_url} size={28} />
              <div className="min-w-0">
                <div className="truncate font-medium text-gray-900">{cb_name}</div>
                <div className="truncate text-xs text-gray-400">{cb.email}</div>
              </div>
            </Link>
          ) : (
            <div className="flex items-center gap-3">
              <Avatar name={cb_name} size={28} />
              <div className="min-w-0 truncate font-medium text-gray-900">{cb_name}</div>
            </div>
          )
        },
      },
      {
        id: 'task_id',
        accessorFn: (r) => r.task_id,
        header: 'Task ID',
        enableSorting: false,
        cell: ({ row }) => (
          <div className="flex items-center gap-2">
            <a
              href={remotasksDiffViewerUrl(row.original.task_id)}
              target="_blank"
              rel="noreferrer"
              className="whitespace-nowrap font-mono text-xs text-sky-700 hover:underline"
            >
              {row.original.task_id}
            </a>
            <CopyButton text={row.original.task_id} />
          </div>
        ),
      },
      {
        id: 'project',
        accessorFn: (r) => r.project?.name ?? '',
        header: 'Project',
        cell: ({ row }) => (
          <div className="text-xs text-gray-500">
            <div>{row.original.project?.name ?? '—'}</div>
            {row.original.submission && (
              <div className="text-gray-400">
                {STAGE_LABELS[row.original.submission.stage]}
                {row.original.submission.date && ` · ${row.original.submission.date}`}
              </div>
            )}
          </div>
        ),
      },
      { id: 'score', accessorFn: (r) => r.score, header: 'Score', cell: ({ row }) => <ScorePill score={row.original.score} /> },
      {
        id: 'errors',
        accessorFn: (r) => r.errors ?? '',
        header: 'Errors',
        enableSorting: false,
        cell: ({ row }) =>
          row.original.errors ? (
            <div className="line-clamp-3 max-w-xs whitespace-pre-wrap wrap-break-word text-xs text-status-danger-text">{row.original.errors}</div>
          ) : (
            <span className="text-xs text-gray-400">None</span>
          ),
      },
      {
        id: 'one_on_one',
        accessorFn: (r) => r.one_on_one_status,
        header: 'Coaching',
        cell: ({ row }) => (
          <div className="flex flex-col items-start gap-1">
            <CoachingToggle
              audit={row.original}
              saving={markOneOnOne.isPending && markOneOnOne.variables?.id === row.original.id}
              onToggle={() => void toggleCoaching(row.original)}
            />
            {row.original.one_on_one_notes && (
              <div className="line-clamp-2 max-w-48 whitespace-pre-wrap wrap-break-word text-xs text-gray-400" title={row.original.one_on_one_notes}>
                {row.original.one_on_one_notes}
              </div>
            )}
          </div>
        ),
      },
      {
        id: 'audited',
        accessorFn: (r) => r.created_at,
        header: 'Audited',
        cell: ({ row }) => (
          <div className="whitespace-nowrap text-xs text-gray-500">
            <div>{new Date(row.original.created_at).toLocaleDateString()}</div>
            <div className="text-gray-400">{row.original.auditor?.name ?? '—'}</div>
          </div>
        ),
      },
      {
        id: 'actions',
        header: '',
        enableSorting: false,
        meta: { align: 'right' },
        cell: ({ row }) => (
          <div className="flex items-center justify-end gap-3 whitespace-nowrap">
            <a
              href={remotasksDiffViewerUrl(row.original.task_id)}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 text-xs font-medium text-sky-700 hover:underline"
            >
              <ExternalLink className="h-3.5 w-3.5" aria-hidden />
              Open in Remotasks
            </a>
            <button
              type="button"
              onClick={() => open(row.original)}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-sky-700 hover:underline"
            >
              <Pencil className="h-3.5 w-3.5" aria-hidden />
              Edit
            </button>
          </div>
        ),
      },
    ],
    // open only resets the mutations and sets state, so it's safe to leave out. markOneOnOne is in
    // for its pending row's "Saving...".
    [markOneOnOne.isPending, markOneOnOne.variables],
  )

  return (
    <div>
      <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-3xl font-medium sm:text-4xl text-gray-900"><FoldText text="Audits" /></h1>
          <p className="max-w-2xl text-sm text-gray-500">
            Add an entry for each task you spot check: type the person's name and the task ID, pick the project, then give it a score and note the errors you found.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {isAdmin && (
            <Select
              value={leadId}
              onChange={(id) => {
                setLeadId(id)
                setPersonFilter('')
              }}
              options={leadOptions}
              aria-label="Team"
              className={toolbarControlClass}
            />
          )}
          <button
            type="button"
            onClick={() => open('new')}
            disabled={auditProjects.length === 0}
            title={auditProjects.length === 0 ? 'You have no projects to audit on. An admin assigns projects to leads.' : undefined}
            className="inline-flex items-center gap-1.5 rounded-full bg-accent px-4 py-2 text-sm font-semibold text-accent-foreground disabled:opacity-50"
          >
            <Plus className="h-4 w-4" aria-hidden />
            Add entry
          </button>
        </div>
      </div>

      {markOneOnOne.error && (
        <div role="alert" className="mb-4 rounded-lg border border-status-danger-text/30 bg-status-danger-bg px-4 py-2.5 text-sm text-status-danger-text">
          Could not save the coaching status: {(markOneOnOne.error as Error).message}
        </div>
      )}

      {Boolean(auditsError) && (
        <div role="alert" className="mb-4 rounded-lg border border-status-danger-text/30 bg-status-danger-bg px-4 py-2.5 text-sm text-status-danger-text">
          Could not load audits: {(auditsError as Error).message}
        </div>
      )}

      {editing && (
        <AuditEntryModal
          projects={auditProjects}
          nameSuggestions={nameSuggestions}
          existing={editing === 'new' ? null : editing}
          isPending={save.isPending || remove.isPending}
          error={save.error ?? remove.error}
          onSave={(input) => save.mutate(input)}
          onDelete={() => editing !== 'new' && void handleDelete(editing)}
          onClose={() => setEditing(null)}
        />
      )}

      <div className="mb-4 grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
        <StatTile label="Audits" hint={`${peopleAudited} ${peopleAudited === 1 ? 'person' : 'people'} audited`}>
          {teamRows.length}
        </StatTile>
        <StatTile label="Average score" hint="Out of 5">
          {averageScore === null ? '—' : averageScore.toFixed(1)}
        </StatTile>
        <StatTile label="With errors" hint={teamRows.length ? `${Math.round((withErrors.length / teamRows.length) * 100)}% of audits` : undefined}>
          {withErrors.length}
        </StatTile>
        <StatTile label="Score 3 or lower" hint="Fixable, poor or spam">
          <span className={low.length > 0 ? 'text-status-danger-text' : ''}>{low.length}</span>
        </StatTile>
        <StatTile label="To coach" hint="Audits still to go over with the person">
          <span className={oneOnOnePending.length > 0 ? 'text-status-warning-text' : ''}>{oneOnOnePending.length}</span>
        </StatTile>
      </div>

      <DataTable
        columns={columns}
        data={shown}
        getRowId={(r) => String(r.id)}
        isLoading={usersLoading || auditsLoading}
        pageSize={25}
        emptyMessage={
          teamRows.length === 0
              ? 'No audits yet. Press Add entry to audit a task.'
              : 'No audits match these filters.'
        }
        toolbar={
          <FilterBar
            active={[filter !== 'all', personFilter, search].filter(Boolean).length}
            onReset={() => {
              setFilter('all')
              setPersonFilter('')
              setSearch('')
            }}
          >
            <FilterField label="Search" id="audits-search">
              <SearchInput id="audits-search" value={search} onChange={setSearch} placeholder="Task ID, name, project, errors or coaching notes" />
            </FilterField>
            <FilterField label="Show" wide>
              <SegmentedTabs
                aria-label="Show"
                value={filter}
                onChange={setFilter}
                options={[
                  { value: 'all', label: 'All', count: teamRows.length },
                  { value: 'errors', label: 'With errors', count: withErrors.length },
                  { value: 'low', label: 'Score 3 or lower', count: low.length },
                  { value: 'one_on_one_pending', label: 'To coach', count: oneOnOnePending.length },
                ]}
              />
            </FilterField>
            <FilterField label="Person" id="audits-person">
              <Select id="audits-person" fullWidth value={personFilter} onChange={setPersonFilter} options={personOptions} className={toolbarControlClass} />
            </FilterField>
          </FilterBar>
        }
      />
    </div>
  )
}
