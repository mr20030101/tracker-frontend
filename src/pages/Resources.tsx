import { useMemo, useState, type FormEvent } from 'react'
import { FoldText } from '../components/FoldText'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Eye, EyeOff, Pencil, Plus, Save, Trash2, X } from 'lucide-react'
import { api, errorMessage, supabase } from '../lib/api'
import { openResourceFile, resourceFileFolder, resourceFilePath, resourceFolder, uploadResourceFile } from '../lib/resourceFiles'
import { useAuth } from '../lib/auth'
import type { Project, Resource } from '../types'
import { Modal } from '../components/Modal'
import { ActionsMenu } from '../components/ActionsMenu'
import { Select } from '../components/Select'
import { BrowserExtensionCard } from '../components/BrowserExtensionCard'
import { confirmDialog, alertDialog } from '../lib/dialog'
import { usePageTitle } from '../lib/usePageTitle'
import { MANAGER_ROLES } from '../lib/roles'
import { useMessaging } from '../lib/messagingContext'
import { useManagedLeadIds } from '../lib/useManagedLeadIds'


// lead_id: '' for everyone on the project, or the lead whose team alone can see it.
const emptyForm = { category: '', title: '', url: '', project_id: '', lead_id: '' }

// An uploaded file lives in the folder for its project and team, which decides who can open it, so
// it can't follow the resource to another one: the URL is cleared, to be uploaded again there.
function withFileKept(url: string, projectId: string, leadId: string): string {
  const path = resourceFilePath(url)
  const folder = path ? resourceFileFolder(path) : null
  return folder !== null && folder !== resourceFolder(projectId ? Number(projectId) : null, leadId || null) ? '' : url
}

// A Canva share link (edit or view) turned into its embeddable form, so it can be shown in an
// iframe here instead of sending people to canva.com. Canva's own embed convention: any
// /design/<id>/<shareId>/... URL becomes /design/<id>/<shareId>/view?embed.
function canvaEmbedUrl(url: string): string | null {
  try {
    const parsed = new URL(url)
    if (!parsed.hostname.endsWith('canva.com')) return null
    const match = parsed.pathname.match(/^\/design\/([^/]+)\/([^/]+)/)
    if (!match) return null
    return `https://www.canva.com/design/${match[1]}/${match[2]}/view?embed`
  } catch {
    return null
  }
}

export function Resources() {
  usePageTitle('Resources')
  const { user } = useAuth()
  const isAdmin = user?.role === 'admin'
  const isManager = Boolean(user && MANAGER_ROLES.includes(user.role))
  const isTeamManager = user?.role === 'team_manager'
  const isLead = user?.role === 'lead'
  const { usersById } = useMessaging()
  const managedLeadIds = useManagedLeadIds(user?.role)
  const queryClient = useQueryClient()
  const [formTarget, setFormTarget] = useState<'new' | Resource | null>(null)
  const [form, setForm] = useState(emptyForm)
  const [error, setError] = useState<string | null>(null)
  const [uploading, setUploading] = useState(false)
  const [previewResource, setPreviewResource] = useState<Resource | null>(null)

  const { data, isLoading } = useQuery({
    queryKey: ['resources'],
    queryFn: async () => (await api.get<Resource[]>('/resources')).data,
  })

  // Only fetched for the Add/Edit form's project picker — a lead can only file a resource under a
  // project they actually lead (RLS enforces this too; this just keeps the dropdown from offering
  // choices that would be rejected).
  const { data: allProjects = [] } = useQuery({
    queryKey: ['projects'],
    queryFn: async () => (await api.get<Project[]>('/projects')).data,
    enabled: isManager,
  })
  const { data: projectLeads = [] } = useQuery({
    queryKey: ['project-leads'],
    queryFn: async () => {
      const { data: rows, error } = await supabase.from('project_leads').select('project_id, lead_id')
      if (error) throw error
      return rows as { project_id: number; lead_id: string }[]
    },
    // Admins too: it lists which leads a resource can be limited to.
    enabled: isManager,
  })
  // The resources this lead hid from their team (20261208_resource_hide_for_team.sql).
  const { data: hiddenIds = new Set<number>() } = useQuery({
    queryKey: ['resources-hidden', user?.id],
    queryFn: async () => {
      const { data: rows, error } = await supabase.from('resource_hidden_for_team').select('resource_id').eq('lead_id', user!.id)
      if (error) throw error
      return new Set((rows as { resource_id: number }[]).map((r) => r.resource_id))
    },
    enabled: isLead,
  })
  // A lead can hide what they didn't add and what isn't limited to one team.
  const canHide = (resource: Resource) => isLead && resource.lead_id === null && resource.created_by !== user?.id
  const hideMutation = useMutation({
    mutationFn: async ({ id, hide }: { id: number; hide: boolean }) => {
      const { error } = hide
        ? await supabase.from('resource_hidden_for_team').insert({ resource_id: id, lead_id: user!.id })
        : await supabase.from('resource_hidden_for_team').delete().eq('resource_id', id).eq('lead_id', user!.id)
      if (error) throw error
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['resources-hidden'] }),
    onError: (err) => alertDialog(errorMessage(err, 'Could not change who sees this resource.')),
  })

  const myProjectIds = useMemo(
    () => new Set(projectLeads.filter((pl) => pl.lead_id === user?.id).map((pl) => pl.project_id)),
    [projectLeads, user?.id],
  )
  const projectOptions = useMemo(() => {
    // A team manager only sees their program's projects, and can file under any of them.
    const projects = isAdmin || user?.role === 'team_manager' ? allProjects : allProjects.filter((p) => myProjectIds.has(p.id))
    const options = projects.map((p) => ({ value: String(p.id), label: p.name }))
    // Only an admin can leave a resource general (visible to everyone) — a lead must pick one of
    // their own projects, enforced server-side too.
    return isAdmin ? [{ value: '', label: '— General (visible to everyone) —' }, ...options] : options
  }, [allProjects, isAdmin, myProjectIds, user?.role])

  // The teams a resource on this project can be limited to: a lead only their own, a team manager
  // their program's, an admin any lead of the project (the database enforces the same).
  const teamLeadIdsFor = (projectId: string): string[] => {
    if (!projectId) return []
    const leadIds = projectLeads.filter((pl) => pl.project_id === Number(projectId)).map((pl) => pl.lead_id)
    if (isAdmin) return leadIds
    if (isTeamManager) return leadIds.filter((id) => managedLeadIds.has(id))
    return leadIds.filter((id) => id === user?.id)
  }
  const visibilityOptions = [
    { value: '', label: 'Everyone on this project' },
    ...teamLeadIdsFor(form.project_id)
      .map((id) => ({ value: id, label: id === user?.id ? 'Only my team' : `Only ${usersById.get(id)?.name ?? 'a lead'}'s team` }))
      .sort((a, b) => a.label.localeCompare(b.label)),
  ]

  function teamLabel(leadId: string): string {
    if (leadId === user?.id || leadId === user?.lead_id) return 'Your team only'
    return `${usersById.get(leadId)?.name ?? 'One lead'}'s team only`
  }

  const saveMutation = useMutation({
    mutationFn: async () => {
      const payload = {
        category: form.category,
        title: form.title,
        url: form.url,
        project_id: form.project_id ? Number(form.project_id) : null,
        lead_id: form.project_id && form.lead_id ? form.lead_id : null,
      }
      if (formTarget && formTarget !== 'new') {
        await api.patch(`/resources/${formTarget.id}`, payload)
      } else {
        await api.post('/resources', payload)
      }
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['resources'] })
      closeForm()
    },
    onError: () => setError('Could not save this resource. Check the fields and try again.'),
  })

  const deleteMutation = useMutation({
    mutationFn: async (id: number) => api.delete(`/resources/${id}`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['resources'] }),
  })

  function openAdd() {
    setForm(emptyForm)
    setError(null)
    setFormTarget('new')
  }

  function openEdit(resource: Resource) {
    setForm({
      category: resource.category,
      title: resource.title,
      url: resource.url,
      project_id: resource.project_id != null ? String(resource.project_id) : '',
      lead_id: resource.lead_id ?? '',
    })
    setError(null)
    setFormTarget(resource)
  }

  function closeForm() {
    setFormTarget(null)
    setForm(emptyForm)
    setError(null)
    setUploading(false)
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault()
    setError(null)
    if (!isAdmin && !form.project_id) {
      setError('Pick a project — as a lead, you can only add resources under one of your own projects.')
      return
    }
    saveMutation.mutate()
  }

  async function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return
    // The file goes into the chosen project's folder, which decides who can open it, so the project
    // has to be picked first.
    if (!isAdmin && !form.project_id) {
      setError('Pick a project before uploading a file.')
      e.target.value = ''
      return
    }
    setUploading(true)
    setError(null)
    try {
      const url = await uploadResourceFile(file, form.project_id ? Number(form.project_id) : null, form.project_id && form.lead_id ? form.lead_id : null)
      setForm((prev) => ({ ...prev, url, title: prev.title || file.name }))
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not upload this file. Try again.')
    } finally {
      setUploading(false)
      e.target.value = ''
    }
  }

  const groups = new Map<string, Resource[]>()
  for (const resource of data ?? []) {
    const list = groups.get(resource.category) ?? []
    list.push(resource)
    groups.set(resource.category, list)
  }

  return (
    <div>
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-3xl font-medium sm:text-4xl text-gray-900">
            <FoldText text="Resources" />
          </h1>
          <p className="text-sm text-gray-500">Guidelines, recordings, and reference links.</p>
        </div>
        {isManager && (
          <button
            onClick={openAdd}
            className="inline-flex items-center gap-1.5 rounded-full bg-accent px-4 py-2 text-sm font-semibold text-accent-foreground"
          >
            <Plus className="h-4 w-4" aria-hidden />
            Add Resource
          </button>
        )}
      </div>

      <BrowserExtensionCard />

      {isLoading && <div className="text-gray-400">Loading...</div>}

      <div className="flex flex-col gap-6">
        {[...groups.entries()].map(([category, items]) => (
          <div key={category} className="overflow-hidden card">
            <div className="border-b border-gray-200 bg-gray-50 px-5 py-3 text-sm font-semibold text-gray-700">
              {category}
            </div>
            <ul className="divide-y divide-gray-100">
              {items.map((item) => {
                const embeddable = canvaEmbedUrl(item.url) !== null
                const filePath = resourceFilePath(item.url)
                return (
                <li key={item.id} className="flex items-center justify-between px-5 py-3">
                  <div>
                    {embeddable ? (
                      <button
                        type="button"
                        onClick={() => setPreviewResource(item)}
                        className="text-sm font-medium text-sky-700 hover:underline"
                      >
                        {item.title}
                      </button>
                    ) : filePath ? (
                      <button
                        type="button"
                        onClick={() =>
                          openResourceFile(filePath).catch((err) => alertDialog(errorMessage(err, 'Could not open this file.')))
                        }
                        className="text-left text-sm font-medium text-sky-700 hover:underline"
                      >
                        {item.title}
                      </button>
                    ) : (
                      <a
                        href={item.url}
                        target="_blank"
                        rel="noreferrer"
                        className="text-sm font-medium text-sky-700 hover:underline"
                      >
                        {item.title}
                      </a>
                    )}
                    {(item.project || item.lead_id || hiddenIds.has(item.id)) && (
                      <div className="text-xs text-gray-400">
                        {[item.project?.name, item.lead_id && teamLabel(item.lead_id), hiddenIds.has(item.id) && 'Hidden from your team']
                          .filter(Boolean)
                          .join(' · ')}
                      </div>
                    )}
                  </div>
                  {isManager && (
                    <div className="flex shrink-0">
                      <ActionsMenu
                        items={[
                          ...(canHide(item)
                            ? [
                                hiddenIds.has(item.id)
                                  ? { label: 'Show to my team', icon: Eye, onClick: () => hideMutation.mutate({ id: item.id, hide: false }) }
                                  : { label: 'Hide from my team', icon: EyeOff, onClick: () => hideMutation.mutate({ id: item.id, hide: true }) },
                              ]
                            : []),
                          { label: 'Edit', icon: Pencil, onClick: () => openEdit(item) },
                          {
                            label: 'Delete',
                            icon: Trash2,
                            variant: 'danger',
                            onClick: async () => {
                              if (await confirmDialog('Delete this resource?', { confirmLabel: 'Delete', danger: true })) {
                                deleteMutation.mutate(item.id)
                              }
                            },
                          },
                        ]}
                      />
                    </div>
                  )}
                </li>
              )})}
            </ul>
          </div>
        ))}
      </div>

      {formTarget && (
        <Modal title={formTarget === 'new' ? 'Add Resource' : 'Edit Resource'} onClose={closeForm}>
          <form onSubmit={handleSubmit} className="flex flex-col gap-3">
            <div>
              <label className="mb-1 block text-sm font-medium text-gray-700">Project</label>
              {!isAdmin && projectOptions.length === 0 ? (
                <p className="text-sm text-status-danger-text">
                  You don't have any projects assigned yet — ask an admin to assign you to a project first.
                </p>
              ) : (
                <Select
                  value={form.project_id}
                  onChange={(value) =>
                    setForm((prev) => {
                      // Keep the team only if that lead also leads the new project.
                      const leadId = teamLeadIdsFor(value).includes(prev.lead_id) ? prev.lead_id : ''
                      return { ...prev, project_id: value, lead_id: leadId, url: withFileKept(prev.url, value, leadId) }
                    })
                  }
                  options={projectOptions}
                  placeholder={isAdmin ? undefined : 'Select a project...'}
                  fullWidth
                  className="rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm outline-none focus:border-accent"
                />
              )}
            </div>
            {visibilityOptions.length > 1 && (
              <div>
                <label className="mb-1 block text-sm font-medium text-gray-700">Visible to</label>
                <Select
                  value={form.lead_id}
                  onChange={(value) =>
                    setForm((prev) => ({ ...prev, lead_id: value, url: withFileKept(prev.url, prev.project_id, value) }))
                  }
                  options={visibilityOptions}
                  fullWidth
                  className="rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm outline-none focus:border-accent"
                />
                <p className="mt-1 text-xs text-gray-400">
                  {form.lead_id
                    ? "Other leads on this project and their contributors won't see it."
                    : "Every lead on this project and their contributors will see it."}
                </p>
              </div>
            )}
            <div>
              <label className="mb-1 block text-sm font-medium text-gray-700">Category</label>
              <input
                required
                value={form.category}
                onChange={(e) => setForm({ ...form, category: e.target.value })}
                className="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm outline-none focus:border-accent"
              />
            </div>
            <div>
              <label className="mb-1 block text-sm font-medium text-gray-700">Title</label>
              <input
                required
                value={form.title}
                onChange={(e) => setForm({ ...form, title: e.target.value })}
                className="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm outline-none focus:border-accent"
              />
            </div>
            <div>
              <label className="mb-1 block text-sm font-medium text-gray-700">URL</label>
              <input
                type="url"
                required
                value={form.url}
                onChange={(e) => setForm({ ...form, url: e.target.value })}
                placeholder="https://... or upload a file below"
                className="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm outline-none focus:border-accent"
              />
            </div>
            <div>
              <label className="mb-1 block text-sm font-medium text-gray-700">Or upload an image/video</label>
              <input
                type="file"
                accept="image/*,video/*"
                disabled={uploading}
                onChange={handleFileChange}
                className="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm outline-none focus:border-accent disabled:opacity-50"
              />
              {uploading && <div className="mt-1 text-xs text-gray-400">Uploading...</div>}
            </div>
            {error && <div className="text-sm text-status-danger-text">{error}</div>}
            <div className="mt-2 flex justify-end gap-2">
              <button
                type="button"
                onClick={closeForm}
                className="inline-flex items-center gap-1.5 rounded-lg border border-gray-200 px-4 py-2 text-sm font-medium text-gray-600"
              >
                <X className="h-4 w-4" aria-hidden />
                Cancel
              </button>
              <button
                type="submit"
                disabled={saveMutation.isPending || uploading || (!isAdmin && projectOptions.length === 0)}
                className="inline-flex items-center gap-1.5 rounded-full bg-accent px-4 py-2 text-sm font-semibold text-accent-foreground disabled:opacity-50"
              >
                {formTarget === 'new' ? <Plus className="h-4 w-4" aria-hidden /> : <Save className="h-4 w-4" aria-hidden />}
                {saveMutation.isPending ? 'Saving...' : formTarget === 'new' ? 'Add Resource' : 'Save Changes'}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {previewResource && (
        <Modal title={previewResource.title} onClose={() => setPreviewResource(null)} maxWidthClassName="max-w-4xl">
          <div className="flex flex-col gap-3">
            <div className="relative w-full overflow-hidden rounded-lg border border-gray-200" style={{ paddingTop: '56.25%' }}>
              <iframe
                src={canvaEmbedUrl(previewResource.url) ?? undefined}
                loading="lazy"
                allow="fullscreen"
                allowFullScreen
                className="absolute inset-0 h-full w-full"
              />
            </div>
            <a
              href={previewResource.url}
              target="_blank"
              rel="noreferrer"
              className="self-end text-xs font-medium text-sky-700 hover:underline"
            >
              Open in Canva ↗
            </a>
          </div>
        </Modal>
      )}
    </div>
  )
}
