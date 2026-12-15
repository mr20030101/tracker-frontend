import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { FoldText } from '../components/FoldText'
import { Link, useSearchParams } from 'react-router-dom'
import { FileUp, FolderKanban, KeyRound, LogIn, Trash2, UserCheck, UserMinus, UserPlus, X, SlidersHorizontal, TriangleAlert } from 'lucide-react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { ColumnDef, RowSelectionState } from '@tanstack/react-table'
import { api, supabase } from '../lib/api'
import { PROGRAM_LABELS, ROLE_LABELS } from '../lib/roles'
import { fetchTeamFeaturesList } from '../lib/teamFeatures'
import { useAuth } from '../lib/auth'
import { alertDialog, confirmDialog } from '../lib/dialog'
import { loginAs } from '../lib/loginAs'
import { isOnline } from '../lib/presence'
import { fetchSessionFlags, type SessionFlag } from '../lib/sessionDevices'
import type { Project, User } from '../types'
import { Modal } from '../components/Modal'
import { Avatar } from '../components/Avatar'
import { Combobox } from '../components/Combobox'
import { DataTable } from '../components/DataTable'
import { ActionsMenu } from '../components/ActionsMenu'
import { Select } from '../components/Select'
import { FilterBar, FilterField, SearchInput, SegmentedTabs, toolbarControlClass } from '../components/TableToolbar'
import { TeamSettings } from '../components/TeamSettings'
import { BulkAssignProjectsModal, ProjectTags } from '../components/ProjectTags'
import { fetchProjectLeads } from '../lib/cbProjects'
import { fetchSameProgramLeads, moveContributor } from '../lib/moveContributor'
import { BulkImportUsersModal } from '../components/BulkImportUsersModal'
import { contributorPath } from '../lib/urlRef'
import { usePageTitle } from '../lib/usePageTitle'

const ROLES: User['role'][] = ['contributor', 'lead', 'team_manager', 'admin']
const ROLE_OPTIONS = ROLES.map((r) => ({ value: r, label: ROLE_LABELS[r] }))
// A team manager switches people in their program between contributor and lead, nothing more.
const TEAM_MANAGER_ROLE_OPTIONS = ROLE_OPTIONS.filter((o) => o.value === 'contributor' || o.value === 'lead')
const PROGRAM_OPTIONS = [
  { value: 'bootcamp', label: PROGRAM_LABELS.bootcamp },
  { value: 'rst', label: PROGRAM_LABELS.rst },
]

type StatusFilter = '' | 'active' | 'disabled'
type Notice = { tone: 'success' | 'error'; text: string }
type BulkJob = { ids: string[]; label: string; apply: (id: string) => Promise<unknown> }

const NOTICE_CLASSES: Record<Notice['tone'], string> = {
  success: 'border-status-success-text/30 bg-status-success-bg text-status-success-text',
  error: 'border-status-danger-text/30 bg-status-danger-bg text-status-danger-text',
}

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? '' : 's'}`
// api.ts throws Supabase's own error objects, which aren't always Error instances.
const errorMessage = (reason: unknown, fallback: string) =>
  (typeof reason === 'object' && reason !== null && 'message' in reason && String(reason.message)) || fallback

function formatLastSeen(lastSeenAt: string | null) {
  if (!lastSeenAt) return 'Never signed in'
  const diffMs = Date.now() - new Date(lastSeenAt).getTime()
  const minutes = Math.floor(diffMs / 60_000)
  if (minutes < 1) return 'Just now'
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  return `${Math.floor(hours / 24)}d ago`
}

// lead_id: a new contributor's lead (required from a team manager); program: a new team manager's.
const emptyForm = { name: '', email: '', password: '', role: 'contributor' as User['role'], shift: '', lead_id: '', program: '' }

// Two pages share this: CBs (/users, contributor logins) and Leads (/leads: lead and admin logins,
// with every team's settings below). A lead's /leads is just their own team's settings.
// A third, admins only: Team managers (/team-managers), with each one's program and its size.
export function Users({ view = 'cbs' }: { view?: 'cbs' | 'leads' | 'managers' }) {
  const { user: currentUser } = useAuth()
  const isAdmin = currentUser?.role === 'admin'
  const isTeamManager = currentUser?.role === 'team_manager'
  // Admins and team managers see many teams (a team manager, their program's: the database limits it).
  const managesMany = isAdmin || isTeamManager
  // A lead can move their CBs to another lead in their program (Bootcamp or RST), and no further.
  const isLead = currentUser?.role === 'lead'
  const roleOptions = isAdmin ? ROLE_OPTIONS : TEAM_MANAGER_ROLE_OPTIONS
  const pageTitle = view === 'cbs' ? 'Contributors' : view === 'managers' ? 'Team managers' : managesMany ? 'Leads' : 'Team settings'
  usePageTitle(pageTitle)
  const queryClient = useQueryClient()
  const [adding, setAdding] = useState(false)
  const [bulkImporting, setBulkImporting] = useState(false)
  const [teamSettingsOpen, setTeamSettingsOpen] = useState(false)
  const [resetTarget, setResetTarget] = useState<User | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<User | null>(null)
  const [bulkDeleteConfirm, setBulkDeleteConfirm] = useState(false)
  const [bulkAssigningProjects, setBulkAssigningProjects] = useState(false)
  const [form, setForm] = useState(emptyForm)
  const [resetPassword, setResetPassword] = useState('')
  // Modal forms report their own failures inline; everything else reports here.
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<Notice | null>(null)
  const [searchParams, setSearchParams] = useSearchParams()
  // Search stays local (it changes per keystroke); the other filters live in the
  // URL so a reload or a shared link keeps the view.
  const [search, setSearch] = useState(searchParams.get('search') ?? '')
  const [rowSelection, setRowSelection] = useState<RowSelectionState>({})
  const normalizedSearch = search.trim().toLowerCase()

  const { data, isLoading } = useQuery({
    queryKey: ['users'],
    queryFn: async () => (await api.get<User[]>('/users')).data,
    refetchInterval: 2 * 60_000,
  })

  const everyone = useMemo(() => (data ?? []).filter((u) => u.id !== currentUser?.id), [data, currentUser?.id])
  const people = useMemo(
    () =>
      everyone.filter((u) =>
        view === 'managers' ? u.role === 'team_manager' : view === 'leads' ? u.role !== 'contributor' && u.role !== 'team_manager' : u.role === 'contributor',
      ),
    [everyone, view],
  )
  // A lead reads only their own team's profiles, so the leads they can move a CB to come from the database.
  const { data: programLeads = [] } = useQuery({
    queryKey: ['same-program-leads'],
    queryFn: fetchSameProgramLeads,
    enabled: isLead && view === 'cbs',
  })
  const leads = useMemo(() => (isLead ? programLeads : (data ?? []).filter((u) => u.role === 'lead')), [isLead, programLeads, data])
  const leadOptions = useMemo(() => leads.map((lead) => ({ value: lead.id, label: lead.name })), [leads])
  const leadNameById = useMemo(
    () => new Map([...programLeads, ...(data ?? [])].map((u) => [u.id, u.name])),
    [programLeads, data],
  )
  // On the Leads page: each lead's contributors (active, online now, disabled) and projects.
  const teamByLead = useMemo(() => {
    const teams = new Map<string, { active: number; online: number; disabled: number }>()
    for (const u of data ?? []) {
      if (u.role !== 'contributor' || !u.lead_id) continue
      const team = teams.get(u.lead_id) ?? { active: 0, online: 0, disabled: 0 }
      if (u.is_active) team.active += 1
      else team.disabled += 1
      if (u.is_active && isOnline(u.last_seen_at)) team.online += 1
      teams.set(u.lead_id, team)
    }
    return teams
  }, [data])
  const { data: allProjects = [] } = useQuery({
    queryKey: ['projects'],
    queryFn: async () => (await api.get<Project[]>('/projects')).data,
    enabled: view === 'leads',
  })
  const { data: projectLeads = [] } = useQuery({ queryKey: ['project-leads', 'all'], queryFn: fetchProjectLeads, enabled: view === 'leads' })
  const { data: sessionFlags = [] } = useQuery({
    queryKey: ['session-flags'],
    queryFn: fetchSessionFlags,
    enabled: isAdmin,
    refetchInterval: 60_000,
  })
  // Team managers page: each program's leads (by their team's program) and active contributors.
  const { data: teamFeatures } = useQuery({
    queryKey: ['team-features-list'],
    queryFn: fetchTeamFeaturesList,
    enabled: view === 'managers' && isAdmin,
  })
  const programSize = useMemo(() => {
    const size = new Map<'bootcamp' | 'rst', { leads: number; cbs: number }>([
      ['bootcamp', { leads: 0, cbs: 0 }],
      ['rst', { leads: 0, cbs: 0 }],
    ])
    const programByLead = new Map<string, 'bootcamp' | 'rst'>()
    for (const u of data ?? []) {
      if (u.role !== 'lead' || !u.is_active) continue
      const program = teamFeatures?.get(u.id)?.program ?? 'bootcamp'
      programByLead.set(u.id, program)
      size.get(program)!.leads += 1
    }
    for (const u of data ?? []) {
      const program = u.role === 'contributor' && u.is_active && u.lead_id ? programByLead.get(u.lead_id) : undefined
      if (program) size.get(program)!.cbs += 1
    }
    return size
  }, [data, teamFeatures])
  const sessionFlagById = useMemo(() => new Map(sessionFlags.map((flag) => [flag.user_id, flag])), [sessionFlags])
  const projectNamesByLead = useMemo(() => {
    const names = new Map<string, string[]>()
    for (const row of projectLeads) {
      const name = allProjects.find((p) => p.id === row.project_id)?.name
      if (name) names.set(row.lead_id, [...(names.get(row.lead_id) ?? []), name])
    }
    return names
  }, [projectLeads, allProjects])

  // A lead only ever sees their own contributors, so the lead filter (and any stale ?lead= in the
  // URL) is admin-only, and only means something among CBs.
  const statusParam = searchParams.get('status')
  const statusFilter: StatusFilter = statusParam === 'active' || statusParam === 'disabled' ? statusParam : ''
  const leadParam = searchParams.get('lead') ?? ''
  const leadFilter = managesMany && view === 'cbs' && (leadParam === 'none' || leads.some((lead) => lead.id === leadParam)) ? leadParam : ''

  function setFilter(key: 'view' | 'status' | 'lead', value: string) {
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev)
        if (value) next.set(key, value)
        else next.delete(key)
        return next
      },
      { replace: true },
    )
    setRowSelection({})
  }

  function notifyError(reason: unknown, fallback: string) {
    setNotice({ tone: 'error', text: errorMessage(reason, fallback) })
  }

  // Success notices fade on their own; errors stay until dismissed.
  useEffect(() => {
    if (notice?.tone !== 'success') return
    const timer = window.setTimeout(() => setNotice(null), 6000)
    return () => window.clearTimeout(timer)
  }, [notice])

  const createMutation = useMutation({
    mutationFn: async () => (await api.post<{ id: string; temporary_password?: string; emailed_to?: string; email_error?: string }>('/users', form)).data,
    onSuccess: (result) => {
      queryClient.invalidateQueries({ queryKey: ['users'] })
      // The account exists either way; an email that didn't go leaves the password on screen to pass on.
      setNotice(
        result.emailed_to
          ? { tone: 'success', text: `Added ${form.name}. We emailed their sign-in details to ${result.emailed_to}. They'll choose their own password when they first sign in.` }
          : {
              tone: 'error',
              text: `Added ${form.name}, but the email couldn't be sent (${result.email_error ?? 'no reason given'}). Send them their temporary password yourself: ${result.temporary_password ?? form.password}`,
            },
      )
      setAdding(false)
      setForm(emptyForm)
      setError(null)
    },
    onError: (mutationError: Error) => setError(mutationError.message || 'Could not create this login.'),
  })

  const roleMutation = useMutation({
    mutationFn: async ({ id, role }: { id: string; role: User['role'] }) => api.patch(`/users/${id}`, { role }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['users'] }),
    onError: (mutationError: Error) => notifyError(mutationError, 'Could not change that role.'),
  })

  // An admin moves a team manager to Bootcamp or RST.
  const programMutation = useMutation({
    mutationFn: async ({ id, program }: { id: string; program: 'bootcamp' | 'rst' }) => {
      const { error } = await supabase.rpc('set_team_manager_program', { p_user_id: id, p_program: program })
      if (error) throw error
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['users'] }),
    onError: (mutationError: Error) => notifyError(mutationError, "Could not change that team manager's program."),
  })

  const leadMutation = useMutation({
    mutationFn: async ({ id, leadId }: { id: string; leadId: string | null }) =>
      api.patch(`/users/${id}`, { lead_id: leadId }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['users'] }),
    onError: (mutationError: Error) => notifyError(mutationError, 'Could not change that lead.'),
  })

  const moveMutation = useMutation({
    mutationFn: async ({ user, leadId }: { user: User; leadId: string }) => moveContributor(user.id, leadId),
    onSuccess: (_result, { user, leadId }) => {
      queryClient.invalidateQueries({ queryKey: ['users'] })
      setNotice({ tone: 'success', text: `Moved ${user.name} to ${leadNameById.get(leadId) ?? 'another lead'}'s team.` })
    },
    onError: (mutationError: Error) => notifyError(mutationError, 'Could not move that contributor.'),
  })

  // Once moved, the CB leaves the lead's list (they can't move them back themselves), so ask first.
  async function confirmMove(users: User[], leadId: string) {
    const leadName = leadNameById.get(leadId) ?? 'that lead'
    const who = users.length === 1 ? users[0].name : plural(users.length, 'contributor')
    return confirmDialog(
      `Move ${who} to ${leadName}'s team? They'll leave your team and this list, and only ${leadName} or an admin can move them back.`,
      { confirmLabel: 'Move' },
    )
  }

  async function moveOne(user: User, leadId: string) {
    if (!leadId || leadId === user.lead_id) return
    if (await confirmMove([user], leadId)) moveMutation.mutate({ user, leadId })
  }

  async function bulkMove(leadId: string) {
    const users = (data ?? []).filter((u) => selectedIds.includes(u.id))
    if (!leadId || !(await confirmMove(users, leadId))) return
    bulkMutation.mutate({
      ids: selectedIds,
      label: `Moved to ${leadNameById.get(leadId) ?? 'another lead'}'s team:`,
      apply: (id) => moveContributor(id, leadId),
    })
  }

  const toggleActiveMutation = useMutation({
    mutationFn: async ({ id, isActive }: { id: string; isActive: boolean }) =>
      api.patch(`/users/${id}`, { is_active: isActive }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['users'] }),
    onError: (mutationError: Error) => notifyError(mutationError, 'Could not update that login.'),
  })

  const deleteMutation = useMutation({
    mutationFn: async (u: User) => api.delete(`/users/${u.id}`),
    onSuccess: (_result, u) => {
      queryClient.invalidateQueries({ queryKey: ['users'] })
      setNotice({ tone: 'success', text: `${u.name}'s login was deleted.` })
      setError(null)
      setDeleteTarget(null)
    },
    onError: (mutationError: Error) => setError(mutationError.message || 'Could not delete this login.'),
  })

  const resetMutation = useMutation({
    mutationFn: async () =>
      (await api.patch<{ id: string; emailed_to?: string; email_error?: string }>(`/users/${resetTarget!.id}`, { password: resetPassword, email: resetTarget!.email })).data,
    onSuccess: (result) => {
      queryClient.invalidateQueries({ queryKey: ['users'] })
      // The password is changed either way; the notice says whether the new one was also emailed to them.
      setNotice(
        result.email_error
          ? {
              tone: 'error',
              text: `Password reset for ${resetTarget!.name}, but the email couldn't be sent (${result.email_error}) Tell them the new password yourself.`,
            }
          : {
              tone: 'success',
              text: `Password reset for ${resetTarget!.name}.${result.emailed_to ? ` We emailed the new password to ${result.emailed_to}.` : ''} They'll be asked to choose a new one when they next sign in.`,
            },
      )
      setResetTarget(null)
      setResetPassword('')
      setError(null)
    },
    onError: (mutationError: Error) => setError(mutationError.message || 'Could not reset this password.'),
  })

  // Every bulk action goes through here so a partial failure is reported rather
  // than lost: the logins that failed stay selected for a retry.
  const bulkMutation = useMutation({
    mutationFn: async ({ ids, apply }: BulkJob) => {
      const results = await Promise.allSettled(ids.map(apply))
      const failedIds = ids.filter((_, i) => results[i].status === 'rejected')
      const firstFailure = results.find((r): r is PromiseRejectedResult => r.status === 'rejected')
      return { failedIds, reason: firstFailure ? errorMessage(firstFailure.reason, '') : '' }
    },
    onSuccess: ({ failedIds, reason }, { ids, label }) => {
      queryClient.invalidateQueries({ queryKey: ['users'] })
      const done = ids.length - failedIds.length
      setRowSelection(Object.fromEntries(failedIds.map((id) => [id, true])))
      setBulkDeleteConfirm(false)
      setError(null)
      setNotice(
        failedIds.length === 0
          ? { tone: 'success', text: `${label} ${plural(done, 'login')}.` }
          : {
              tone: 'error',
              text: `${label} ${done} of ${plural(ids.length, 'login')}. ${failedIds.length} failed${reason ? `: ${reason}` : ''}. They're still selected so you can retry.`,
            },
      )
    },
    onError: (mutationError: Error) => {
      setBulkDeleteConfirm(false)
      notifyError(mutationError, 'Could not update those logins.')
    },
  })

  function bulkSetRole(role: User['role']) {
    bulkMutation.mutate({
      ids: selectedIds,
      label: `Set role to ${role} for`,
      apply: (id) => api.patch(`/users/${id}`, { role }),
    })
  }

  function bulkSetLead(leadId: string | null) {
    bulkMutation.mutate({
      ids: selectedIds,
      label: leadId ? `Assigned ${leadNameById.get(leadId) ?? 'the lead'} to` : 'Removed the lead from',
      apply: (id) => api.patch(`/users/${id}`, { lead_id: leadId }),
    })
  }

  function bulkSetActive(isActive: boolean) {
    bulkMutation.mutate({
      ids: selectedIds,
      label: isActive ? 'Enabled' : 'Disabled',
      apply: (id) => api.patch(`/users/${id}`, { is_active: isActive }),
    })
  }

  function openAdd() {
    setError(null)
    if (managesMany) setForm((f) => ({ ...f, role: view === 'managers' && isAdmin ? 'team_manager' : view === 'leads' ? 'lead' : 'contributor' }))
    setAdding(true)
  }

  function openReset(u: User) {
    setError(null)
    setResetPassword('')
    setResetTarget(u)
  }

  function handleCreate(e: FormEvent) {
    e.preventDefault()
    setError(null)
    // manage-user upserts by email, so an existing address would silently have
    // its password, name and role overwritten. Stop that here.
    const email = form.email.trim().toLowerCase()
    const existing = (data ?? []).find((u) => u.email.toLowerCase() === email)
    if (existing) {
      setError(`${existing.name} already has a login with this email. Use Reset Password from their row instead.`)
      return
    }
    if (isTeamManager && form.role === 'contributor' && !form.lead_id) {
      setError('Pick their lead.')
      return
    }
    if (form.role === 'team_manager' && !form.program) {
      setError('Pick their program: Bootcamp or RST.')
      return
    }
    createMutation.mutate()
  }

  function handleReset(e: FormEvent) {
    e.preventDefault()
    resetMutation.mutate()
  }

  function handleDelete(e: FormEvent) {
    e.preventDefault()
    if (deleteTarget) deleteMutation.mutate(deleteTarget)
  }

  function handleBulkDelete(e: FormEvent) {
    e.preventDefault()
    bulkMutation.mutate({ ids: selectedIds, label: 'Deleted', apply: (id) => api.delete(`/users/${id}`) })
  }

  const rows = people
    .filter((u) => !normalizedSearch || u.name.toLowerCase().includes(normalizedSearch) || u.email.toLowerCase().includes(normalizedSearch))
    .filter((u) => !statusFilter || (statusFilter === 'active' ? u.is_active : !u.is_active))
    .filter((u) => !leadFilter || (leadFilter === 'none' ? !u.lead_id : u.lead_id === leadFilter))

  // Drop ids that vanished on a refetch (e.g. deleted elsewhere) so the count and bulk actions match what's on screen.
  const visibleIds = new Set(rows.map((u) => u.id))
  const selectedIds = Object.keys(rowSelection).filter((id) => rowSelection[id] && visibleIds.has(id))


  const activeCount = people.filter((u) => u.is_active).length
  const statusTabs: { value: StatusFilter; label: string; count: number }[] = [
    { value: '', label: 'All', count: people.length },
    { value: 'active', label: 'Active', count: activeCount },
    { value: 'disabled', label: 'Disabled', count: people.length - activeCount },
  ]

  function clearFilters() {
    setSearch('')
    setSearchParams({}, { replace: true })
    setRowSelection({})
  }

  const columns = useMemo<ColumnDef<User, any>[]>(
    () => [
      {
        id: 'select',
        header: ({ table }) => (
          <input
            type="checkbox"
            aria-label="Select all logins matching these filters"
            checked={table.getIsAllRowsSelected()}
            ref={(el) => {
              if (el) el.indeterminate = table.getIsSomeRowsSelected()
            }}
            onChange={table.getToggleAllRowsSelectedHandler()}
            className="h-4 w-4 rounded border-gray-300 text-accent-text focus:ring-accent"
          />
        ),
        cell: ({ row }) => (
          <input
            type="checkbox"
            aria-label={`Select ${row.original.name}`}
            checked={row.getIsSelected()}
            onChange={row.getToggleSelectedHandler()}
            className="h-4 w-4 rounded border-gray-300 text-accent-text focus:ring-accent"
          />
        ),
        enableSorting: false,
      },
      {
        id: 'name',
        accessorFn: (u) => u.name,
        header: 'Name',
        cell: ({ row }) => {
          const u = row.original
          const opensTeam = managesMany && u.role === 'lead'
          return (
            <Link
              to={opensTeam ? `/leads/${u.id}` : contributorPath(u.email)}
              title={opensTeam ? `View ${u.name}'s team` : undefined}
              className="flex items-center gap-3 hover:underline"
            >
              <Avatar name={u.name} photoUrl={u.avatar_url} size={28} />
              <div>
                <div className="flex items-center gap-1.5 font-medium text-gray-900">
                  {u.name}
                  {sessionFlagById.get(u.id) && <SessionFlagChip flag={sessionFlagById.get(u.id)!} />}
                </div>
                <div className="text-xs text-gray-400">{u.email}</div>
              </div>
            </Link>
          )
        },
      },
      // A lead's list is only their own contributors, so a Role or Lead column would
      // repeat the same value on every row. Admins and team managers get them.
      ...(managesMany
        ? [
            {
              id: 'role',
              accessorFn: (u: User) => u.role,
              header: 'Role',
              cell: ({ row }) => {
                const u = row.original
                // A team manager can't change admins, team managers (themselves included).
                const locked = !isAdmin && !(u.role === 'contributor' || u.role === 'lead')
                return (
                  <div className="flex flex-wrap items-center gap-1.5">
                    {locked ? (
                      <span className="text-xs text-gray-600">{ROLE_LABELS[u.role]}</span>
                    ) : (
                      <Select
                        value={u.role}
                        onChange={(value) => roleMutation.mutate({ id: u.id, role: value as User['role'] })}
                        options={roleOptions}
                        className="rounded-lg border border-gray-200 bg-white px-2 py-1 text-xs outline-none focus:border-accent"
                      />
                    )}
                    {u.role === 'team_manager' &&
                      (isAdmin ? (
                        <Select
                          value={u.program ?? ''}
                          placeholder="Program..."
                          aria-label={`${u.name}'s program`}
                          onChange={(value) => programMutation.mutate({ id: u.id, program: value as 'bootcamp' | 'rst' })}
                          options={PROGRAM_OPTIONS}
                          className="rounded-lg border border-gray-200 bg-white px-2 py-1 text-xs outline-none focus:border-accent"
                        />
                      ) : (
                        <span className="text-xs text-gray-500">{u.program ? PROGRAM_LABELS[u.program] : ''}</span>
                      ))}
                  </div>
                )
              },
            } satisfies ColumnDef<User, any>,
            // A team manager's row: how big their program is.
            ...(view === 'managers'
              ? [
                  {
                    id: 'program-size',
                    accessorFn: (u: User) => (u.program ? (programSize.get(u.program)?.leads ?? 0) : -1),
                    header: 'Program',
                    cell: ({ row }) => {
                      const size = row.original.program ? programSize.get(row.original.program) : undefined
                      if (!size) return <span className="text-xs text-gray-400">No program yet</span>
                      return (
                        <div className="whitespace-nowrap text-sm">
                          <span className="font-medium text-gray-900">
                            {size.leads} {size.leads === 1 ? 'lead' : 'leads'}
                          </span>
                          <div className="text-xs text-gray-500">
                            {size.cbs} active {size.cbs === 1 ? 'CB' : 'CBs'}
                          </div>
                        </div>
                      )
                    },
                  } satisfies ColumnDef<User, any>,
                ]
              : []),
            // A lead has no lead of their own: the Leads page shows their team instead.
            ...(view === 'managers' ? [] : view === 'cbs'
              ? [
                {
                  id: 'lead',
                  // Unassigned sorts first, so one click brings the logins that need a lead to the top.
                  accessorFn: (u: User) => (u.lead_id ? (leadNameById.get(u.lead_id) ?? '') : ''),
                  header: 'Lead',
                  cell: ({ row }) => {
                    const u = row.original
                    return (
                      <Combobox
                        value={u.lead_id ?? ''}
                        onChange={(leadId) =>
                          isLead ? void moveOne(u, leadId) : leadMutation.mutate({ id: u.id, leadId: leadId || null })
                        }
                        options={leadOptions.filter((lead) => lead.value !== u.id)}
                        placeholder="Search leads..."
                        className="max-w-40"
                      />
                    )
                  },
                } satisfies ColumnDef<User, any>,
                ]
              : [
                  {
                    id: 'team',
                    accessorFn: (u: User) => teamByLead.get(u.id)?.active ?? -1,
                    header: 'CBs',
                    cell: ({ row }) => {
                      const team = row.original.role === 'lead' ? teamByLead.get(row.original.id) : undefined
                      if (!team) return <span className="text-xs text-gray-300">—</span>
                      return (
                        <div className="whitespace-nowrap text-sm">
                          <Link to={`/users?lead=${row.original.id}`} className="font-medium text-gray-900 hover:underline">
                            {team.active} {team.active === 1 ? 'CB' : 'CBs'}
                          </Link>
                          <div className="text-xs text-gray-500">
                            {team.online} online{team.disabled > 0 ? ` · ${team.disabled} disabled` : ''}
                          </div>
                        </div>
                      )
                    },
                  } satisfies ColumnDef<User, any>,
                  {
                    id: 'lead-projects',
                    header: 'Projects',
                    enableSorting: false,
                    cell: ({ row }) => {
                      const names = row.original.role === 'lead' ? (projectNamesByLead.get(row.original.id) ?? []) : null
                      if (!names) return <span className="text-xs text-gray-300">—</span>
                      if (names.length === 0) return <span className="text-xs text-gray-400">No projects</span>
                      return (
                        <div className="flex max-w-64 flex-wrap gap-1">
                          {names.map((name) => (
                            <span key={name} className="rounded-full bg-gray-100 px-2 py-0.5 text-xs text-gray-700">
                              {name}
                            </span>
                          ))}
                        </div>
                      )
                    },
                  } satisfies ColumnDef<User, any>,
                ]),
          ]
        : []),
      // Contributors' projects, from their lead's. Leads (on their own projects) and admins edit them.
      ...(view === 'cbs'
        ? [
            {
              id: 'projects',
              header: 'Projects',
              enableSorting: false,
              cell: ({ row }) =>
                row.original.role === 'contributor' ? (
                  <ProjectTags user={row.original} canEdit={managesMany || row.original.lead_id === currentUser?.id} />
                ) : (
                  <span className="text-xs text-gray-300">—</span>
                ),
            } satisfies ColumnDef<User, any>,
          ]
        : []),
      {
        id: 'status',
        accessorFn: (u) => Number(u.is_active),
        header: 'Status',
        cell: ({ row }) => {
          const u = row.original
          return (
            <span
              className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium ${
                u.is_active ? 'bg-status-success-bg text-status-success-text' : 'bg-status-danger-bg text-status-danger-text'
              }`}
            >
              {u.is_active ? 'Active' : 'Disabled'}
            </span>
          )
        },
      },
      {
        id: 'session',
        accessorFn: (u) => (u.last_seen_at ? new Date(u.last_seen_at).getTime() : 0),
        header: 'Session',
        cell: ({ row }) => {
          const u = row.original
          const online = isOnline(u.last_seen_at)
          return (
            <span className="inline-flex items-center gap-1.5 text-xs text-gray-500">
              <span className={`h-2 w-2 rounded-full ${online ? 'bg-status-success-text' : 'bg-gray-300'}`} />
              {online ? 'Online' : formatLastSeen(u.last_seen_at)}
            </span>
          )
        },
      },
      {
        id: 'actions',
        header: 'Actions',
        enableSorting: false,
        meta: { align: 'right' },
        cell: ({ row }) => {
          const u = row.original
          const isSelf = u.id === currentUser?.id
          return (
            <div className="flex justify-end">
              <ActionsMenu
                items={[
                  {
                    label: u.is_active ? 'Disable' : 'Enable',
                    icon: u.is_active ? UserMinus : UserCheck,
                    variant: u.is_active ? 'danger' : 'default',
                    onClick: () => toggleActiveMutation.mutate({ id: u.id, isActive: !u.is_active }),
                  },
                  {
                    label: 'Reset Password',
                    icon: KeyRound,
                    onClick: () => openReset(u),
                  },
                  ...(isAdmin && u.role !== 'admin' && !isSelf
                    ? [
                        {
                          label: 'Log in as',
                          icon: LogIn,
                          disabled: !u.is_active,
                          title: u.is_active ? undefined : 'Enable this account first.',
                          onClick: async () => {
                            const ok = await confirmDialog(
                              `You'll see the Tracker exactly as ${u.name} does, and anything you do counts as them. It's recorded in the Activity Log. Use "Return to my account" at the bottom of the page to come back.`,
                              { title: `Log in as ${u.name}?`, confirmLabel: 'Log in as them' },
                            )
                            if (!ok) return
                            try {
                              await loginAs(u.id)
                            } catch (err) {
                              await alertDialog(err instanceof Error ? err.message : "Couldn't log in as them.", { title: 'Not logged in' })
                            }
                          },
                        },
                      ]
                    : []),
                  {
                    label: 'Delete',
                    icon: Trash2,
                    variant: 'danger',
                    disabled: isSelf || deleteMutation.isPending,
                    title: isSelf ? 'You cannot delete your own account.' : undefined,
                    onClick: () => {
                      setError(null)
                      setDeleteTarget(u)
                    },
                  },
                ]}
              />
            </div>
          )
        },
      },
    ],
    [isAdmin, managesMany, roleOptions, programMutation, programSize, view, leadOptions, leadNameById, teamByLead, projectNamesByLead, sessionFlagById, currentUser, roleMutation, leadMutation, isLead, moveMutation, toggleActiveMutation, deleteMutation],
  )

  const bulkBusy = bulkMutation.isPending
  const bulkSelectClass = 'rounded-lg border border-gray-200 bg-white px-2 py-1.5 text-sm outline-none focus:border-accent'

  if (view === 'leads' && !managesMany) {
    return (
      <div>
        <div className="mb-6">
          <h1 className="flex items-center gap-2 text-3xl font-medium sm:text-4xl text-gray-900">
            <FoldText text={pageTitle} />
          </h1>
          <p className="text-sm text-gray-500">What your team uses in the Tracker.</p>
        </div>
        <TeamSettings />
      </div>
    )
  }

  return (
    <div>
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-3xl font-medium sm:text-4xl text-gray-900">
            <FoldText text={pageTitle} />
          </h1>
          <p className="text-sm text-gray-500">
            {view === 'managers'
              ? 'Each team manager runs one program, Bootcamp or RST: every lead whose team is in it, and their contributors.'
              : view === 'leads'
              ? 'Lead and admin logins, and what each team uses in the Tracker.'
              : managesMany
                ? 'Manage CB logins, roles, and passwords.'
                : "Manage your team's logins and passwords."}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {view === 'leads' && (
            <button
              onClick={() => setTeamSettingsOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-full border border-gray-200 bg-white px-4 py-2 text-sm font-semibold text-gray-600 hover:bg-gray-50"
            >
              <SlidersHorizontal className="h-4 w-4" aria-hidden />
              Team settings
            </button>
          )}
          {/* Bulk import has no lead column, and a team manager's contributors each need one. */}
          {!isTeamManager && <button
            onClick={() => setBulkImporting(true)}
            className="inline-flex items-center gap-1.5 rounded-full border border-gray-200 bg-white px-4 py-2 text-sm font-semibold text-gray-600 hover:bg-gray-50"
          >
            <FileUp className="h-4 w-4" aria-hidden />
            Bulk Import
          </button>}
          <button onClick={openAdd} className="inline-flex items-center gap-1.5 rounded-full bg-accent px-4 py-2 text-sm font-semibold text-accent-foreground">
            <UserPlus className="h-4 w-4" aria-hidden />
            Add Login
          </button>
        </div>
      </div>

      {notice && (
        <div
          role={notice.tone === 'error' ? 'alert' : 'status'}
          className={`mb-4 flex items-start justify-between gap-3 rounded-lg border px-4 py-2.5 text-sm ${NOTICE_CLASSES[notice.tone]}`}
        >
          <span>{notice.text}</span>
          <button onClick={() => setNotice(null)} className="opacity-60 hover:opacity-100" aria-label="Dismiss">
            <X className="h-4 w-4" aria-hidden />
          </button>
        </div>
      )}

      <FilterBar
        active={[search, statusFilter, leadFilter].filter(Boolean).length}
        onReset={clearFilters}
        actions={
          !isLoading && (
            <span className="px-2 text-xs text-gray-400">
              {rows.length === people.length ? plural(people.length, 'login') : `${rows.length} of ${plural(people.length, 'login')}`}
            </span>
          )
        }
      >
        <FilterField label="Status">
          <SegmentedTabs aria-label="Filter by status" value={statusFilter} onChange={(value) => setFilter('status', value)} options={statusTabs} />
        </FilterField>
        <FilterField label="Search" id="users-search">
          <SearchInput
            id="users-search"
            placeholder="Name or email"
            aria-label="Search logins"
            value={search}
            onChange={(value) => {
              setSearch(value)
              setRowSelection({})
            }}
          />
        </FilterField>
        {managesMany && view === 'cbs' && (
          <FilterField label="Lead" id="users-lead">
            <Select
              id="users-lead"
              fullWidth
              value={leadFilter}
              onChange={(value) => setFilter('lead', value)}
              options={[{ value: '', label: 'All Leads' }, { value: 'none', label: 'No Lead Assigned' }, ...leadOptions]}
              className={toolbarControlClass}
            />
          </FilterField>
        )}
      </FilterBar>

      {selectedIds.length > 0 && (
        <div className="sticky top-0 z-10 mb-4 flex flex-wrap items-center gap-3 rounded-lg border border-gray-200 bg-gray-50 px-4 py-2.5 shadow-sm">
          <span className="text-sm font-medium text-gray-700">{selectedIds.length} selected</span>
          {managesMany && (
            <Select
              value=""
              placeholder="Set role..."
              aria-label="Set role for selected logins"
              disabled={bulkBusy}
              onChange={(value) => bulkSetRole(value as User['role'])}
              options={roleOptions}
              className={bulkSelectClass}
            />
          )}
          {managesMany && (
            <Select
              value=""
              placeholder="Set lead..."
              aria-label="Set lead for selected logins"
              disabled={bulkBusy}
              onChange={(value) => bulkSetLead(value === '__none__' ? null : value)}
              // A team manager's contributors always have a lead in their program.
              options={[...(isAdmin ? [{ value: '__none__', label: '— No lead —' }] : []), ...leadOptions]}
              className={bulkSelectClass}
            />
          )}
          {isLead && view === 'cbs' && (
            <Select
              value=""
              placeholder="Move to lead..."
              aria-label="Move selected contributors to another lead"
              disabled={bulkBusy}
              onChange={(value) => void bulkMove(value)}
              options={leadOptions.filter((lead) => lead.value !== currentUser?.id)}
              className={bulkSelectClass}
            />
          )}
          {view === 'cbs' && (
            <button
              onClick={() => setBulkAssigningProjects(true)}
              disabled={bulkBusy}
              className="inline-flex items-center gap-1.5 text-sm font-medium text-sky-700 hover:underline disabled:opacity-50"
            >
              <FolderKanban className="h-4 w-4" aria-hidden />
              Assign projects
            </button>
          )}
          <button
            onClick={() => bulkSetActive(true)}
            disabled={bulkBusy}
            className="inline-flex items-center gap-1.5 text-sm font-medium text-sky-700 hover:underline disabled:opacity-50"
          >
            <UserCheck className="h-4 w-4" aria-hidden />
            Enable
          </button>
          <button
            onClick={() => bulkSetActive(false)}
            disabled={bulkBusy}
            className="inline-flex items-center gap-1.5 text-sm font-medium text-status-danger-text hover:underline disabled:opacity-50"
          >
            <UserMinus className="h-4 w-4" aria-hidden />
            Disable
          </button>
          <button
            onClick={() => {
              setError(null)
              setBulkDeleteConfirm(true)
            }}
            disabled={bulkBusy}
            className="inline-flex items-center gap-1.5 text-sm font-medium text-status-danger-text hover:underline disabled:opacity-50"
          >
            <Trash2 className="h-4 w-4" aria-hidden />
            Delete
          </button>
          {bulkBusy && <span className="text-xs text-gray-500">Working...</span>}
          <button onClick={() => setRowSelection({})} className="ml-auto inline-flex items-center gap-1.5 text-sm font-medium text-gray-500 hover:underline">
            <X className="h-4 w-4" aria-hidden />
            Clear selection
          </button>
        </div>
      )}

      <DataTable
        columns={columns}
        data={rows}
        getRowId={(u) => u.id}
        rowSelection={rowSelection}
        onRowSelectionChange={setRowSelection}
        isLoading={isLoading}
        emptyMessage={
          people.length > 0
            ? 'No users match these filters.'
            : managesMany
              ? 'No users yet.'
              : 'No one is assigned to you yet. New logins you add will appear here once they are on your team.'
        }
        rowClassName={(u) => (!u.is_active ? 'opacity-60' : '')}
      />
      {teamSettingsOpen && (
        <Modal title="Team settings" onClose={() => setTeamSettingsOpen(false)} maxWidthClassName="max-w-6xl">
          <TeamSettings bare />
        </Modal>
      )}

      {bulkImporting && (
        <BulkImportUsersModal
          existingEmails={new Set((data ?? []).map((u) => u.email.toLowerCase()))}
          canSetRole={isAdmin}
          onClose={() => setBulkImporting(false)}
        />
      )}

      {adding && (
        <Modal title="Add Login" onClose={() => setAdding(false)}>
          <form onSubmit={handleCreate} className="flex flex-col gap-3">
            <div>
              <label className="mb-1 block text-sm font-medium text-gray-700">Name</label>
              <input
                required
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                className="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm outline-none focus:border-accent"
              />
            </div>
            <div>
              <label className="mb-1 block text-sm font-medium text-gray-700">Email</label>
              <input
                type="email"
                required
                value={form.email}
                onChange={(e) => setForm({ ...form, email: e.target.value })}
                className="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm outline-none focus:border-accent"
              />
            </div>
            <div>
              <label className="mb-1 block text-sm font-medium text-gray-700">Temporary Password</label>
              <input
                type="text"
                minLength={8}
                placeholder="Leave blank to make one up"
                value={form.password}
                onChange={(e) => setForm({ ...form, password: e.target.value })}
                className="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm outline-none focus:border-accent"
              />
            </div>
            {managesMany && (
              <div>
                <label className="mb-1 block text-sm font-medium text-gray-700">Role</label>
                <Select
                  fullWidth
                  value={form.role}
                  onChange={(value) => setForm({ ...form, role: value as User['role'] })}
                  options={roleOptions}
                  className="rounded-lg border border-gray-200 px-3 py-2 text-sm outline-none focus:border-accent"
                />
              </div>
            )}
            {managesMany && form.role === 'contributor' && (
              <div>
                <label className="mb-1 block text-sm font-medium text-gray-700">
                  Lead{isAdmin && <span className="font-normal text-gray-400"> (optional)</span>}
                </label>
                <Select
                  fullWidth
                  value={form.lead_id}
                  placeholder="Choose a lead..."
                  aria-label="Lead"
                  onChange={(value) => setForm({ ...form, lead_id: value })}
                  options={leadOptions}
                  className="rounded-lg border border-gray-200 px-3 py-2 text-sm outline-none focus:border-accent"
                />
              </div>
            )}
            {isAdmin && form.role === 'team_manager' && (
              <div>
                <label className="mb-1 block text-sm font-medium text-gray-700">Program</label>
                <Select
                  fullWidth
                  value={form.program}
                  placeholder="Bootcamp or RST..."
                  aria-label="Program"
                  onChange={(value) => setForm({ ...form, program: value })}
                  options={PROGRAM_OPTIONS}
                  className="rounded-lg border border-gray-200 px-3 py-2 text-sm outline-none focus:border-accent"
                />
                <p className="mt-1 text-xs text-gray-500">They manage every lead and contributor in this program.</p>
              </div>
            )}
            {error && <div className="text-sm text-status-danger-text">{error}</div>}
            <div className="mt-2 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setAdding(false)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-gray-200 px-4 py-2 text-sm font-medium text-gray-600"
              >
                <X className="h-4 w-4" aria-hidden />
                Cancel
              </button>
              <button
                type="submit"
                disabled={createMutation.isPending}
                className="inline-flex items-center gap-1.5 rounded-full bg-accent px-4 py-2 text-sm font-semibold text-accent-foreground disabled:opacity-50"
              >
                <UserPlus className="h-4 w-4" aria-hidden />
                {createMutation.isPending ? 'Saving...' : 'Add Login'}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {resetTarget && (
        <Modal title={`Reset Password — ${resetTarget.name}`} onClose={() => setResetTarget(null)}>
          <form onSubmit={handleReset} className="flex flex-col gap-3">
            <div>
              <label className="mb-1 block text-sm font-medium text-gray-700">New Password</label>
              <input
                type="text"
                required
                minLength={8}
                value={resetPassword}
                onChange={(e) => setResetPassword(e.target.value)}
                className="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm outline-none focus:border-accent"
              />
            </div>
            {error && <div className="text-sm text-status-danger-text">{error}</div>}
            <div className="mt-2 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setResetTarget(null)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-gray-200 px-4 py-2 text-sm font-medium text-gray-600"
              >
                <X className="h-4 w-4" aria-hidden />
                Cancel
              </button>
              <button
                type="submit"
                disabled={resetMutation.isPending}
                className="inline-flex items-center gap-1.5 rounded-full bg-accent px-4 py-2 text-sm font-semibold text-accent-foreground disabled:opacity-50"
              >
                <KeyRound className="h-4 w-4" aria-hidden />
                {resetMutation.isPending ? 'Saving...' : 'Set Password'}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {deleteTarget && (
        <Modal title={`Delete ${deleteTarget.name}'s login?`} onClose={() => setDeleteTarget(null)}>
          <form onSubmit={handleDelete} className="flex flex-col gap-3">
            <p className="text-sm text-gray-600">
              This permanently removes <span className="font-medium text-gray-900">{deleteTarget.name}</span>'s ({deleteTarget.email}) login. This
              cannot be undone.
            </p>
            {error && <div className="text-sm text-status-danger-text">{error}</div>}
            <div className="mt-2 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-gray-200 px-4 py-2 text-sm font-medium text-gray-600"
              >
                <X className="h-4 w-4" aria-hidden />
                Cancel
              </button>
              <button
                type="submit"
                disabled={deleteMutation.isPending}
                className="inline-flex items-center gap-1.5 rounded-full bg-status-danger-text px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
              >
                <Trash2 className="h-4 w-4" aria-hidden />
                {deleteMutation.isPending ? 'Deleting...' : 'Delete Login'}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {bulkAssigningProjects && (
        <BulkAssignProjectsModal
          users={rows.filter((u) => selectedIds.includes(u.id))}
          leadNameById={leadNameById}
          onClose={() => setBulkAssigningProjects(false)}
          onDone={({ tone, text, failedIds }) => {
            setBulkAssigningProjects(false)
            setRowSelection(Object.fromEntries(failedIds.map((id) => [id, true])))
            setNotice({ tone, text })
          }}
        />
      )}

      {bulkDeleteConfirm && (
        <Modal title={`Delete ${selectedIds.length} login${selectedIds.length === 1 ? '' : 's'}?`} onClose={() => setBulkDeleteConfirm(false)}>
          <form onSubmit={handleBulkDelete} className="flex flex-col gap-3">
            <p className="text-sm text-gray-600">
              This permanently removes <span className="font-medium text-gray-900">{selectedIds.length}</span> selected login
              {selectedIds.length === 1 ? '' : 's'}. This cannot be undone.
            </p>
            {error && <div className="text-sm text-status-danger-text">{error}</div>}
            <div className="mt-2 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setBulkDeleteConfirm(false)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-gray-200 px-4 py-2 text-sm font-medium text-gray-600"
              >
                <X className="h-4 w-4" aria-hidden />
                Cancel
              </button>
              <button
                type="submit"
                disabled={bulkMutation.isPending}
                className="inline-flex items-center gap-1.5 rounded-full bg-status-danger-text px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
              >
                <Trash2 className="h-4 w-4" aria-hidden />
                {bulkMutation.isPending ? 'Deleting...' : `Delete ${selectedIds.length} Login${selectedIds.length === 1 ? '' : 's'}`}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  )
}

function SessionFlagChip({ flag }: { flag: SessionFlag }) {
  const text = flag.active_places >= 2 ? `${flag.active_places} places` : 'New device'
  const title =
    flag.active_places >= 2
      ? `Active from ${flag.active_places} places right now (different device or IP). Open the profile to see the devices.`
      : 'Signed in on a new device this week. Open the profile to see the devices.'
  return (
    <span title={title} className="inline-flex items-center gap-1 rounded-full bg-status-warning-bg px-2 py-0.5 text-xs font-medium text-status-warning-text">
      <TriangleAlert className="h-3 w-3" aria-hidden />
      {text}
    </span>
  )
}
