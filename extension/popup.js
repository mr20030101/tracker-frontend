const STAGE_LABELS = { attempt: 'Attempt', l0: 'L0', l1: 'L1', l10: 'L10' }
const REQUEST_STATUS = {
  pending: { label: 'Pending', tone: 'warning' },
  approved: { label: 'Approved', tone: 'success' },
  denied: { label: 'Denied', tone: 'danger' },
}
const REQUEST_HELP = {
  extension: 'More time on a task before it’s marked expired. Octet Mind and RST: you file it yourself on the open form, which opens next.',
  reclaim: 'Get a task back that was taken or expired. Octet Mind and RST: you file it yourself on the open form, which opens next.',
  unclaim: 'Release an Octet Mind task from your queue. You file it yourself on the TASK ISSUES form, which opens next.',
}
const REQUEST_LABELS = { extension: 'Extension', reclaim: 'Reclaim', unclaim: 'Unclaim' }
const REASON_PLACEHOLDERS = {
  extension: 'Why do you need more time?',
  reclaim: 'Why does this task need to be reclaimed?',
  unclaim: 'Why are you unclaiming this task?',
}

const $ = (id) => document.getElementById(id)

// Opened from the floating button on a Remotasks page (content.js) instead of the toolbar: the
// page's address comes in the URL, and again in a message whenever Remotasks moves to another task.
const PARAMS = new URLSearchParams(location.search)
const EMBEDDED = PARAMS.has('embedded')
let pageUrl = PARAMS.get('page')
const PAGE_ORIGIN = (() => {
  try {
    const url = new URL(pageUrl ?? '')
    return /(^|\.)remotasks\.com$/.test(url.hostname) ? url.origin : null
  } catch {
    return null
  }
})()
if (EMBEDDED) document.documentElement.classList.add('embedded')

function tellPage(message) {
  if (EMBEDDED && PAGE_ORIGIN) window.parent.postMessage(message, PAGE_ORIGIN)
}

if (EMBEDDED && PAGE_ORIGIN) {
  window.addEventListener('message', (event) => {
    if (event.source !== window.parent || event.origin !== PAGE_ORIGIN) return
    if (event.data?.type === 'gotracker:page' && typeof event.data.url === 'string') {
      pageUrl = event.data.url
      fillFromPage()
    }
  })
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') tellPage({ type: 'gotracker:close' })
  })
  // The panel grows and shrinks with what's showing.
  new ResizeObserver(() => tellPage({ type: 'gotracker:size', height: document.body.getBoundingClientRect().height })).observe(document.body)
}

async function call(message) {
  const response = await chrome.runtime.sendMessage(message)
  if (!response?.ok) throw new Error(response?.error ?? 'Something went wrong.')
  return response.result
}

function showError(message) {
  $('error-text').textContent = message ?? ''
  $('error').hidden = !message
}

$('error-close').addEventListener('click', () => showError(null))

// Runs an action from a button or form: disables it meanwhile and shows what went wrong.
async function act(button, work) {
  showError(null)
  if (button) button.disabled = true
  try {
    await work()
    await refresh()
  } catch (err) {
    showError(err.message)
  } finally {
    if (button) button.disabled = false
  }
}

// Same format as the tracker (formatTimer in src/lib/taskTimer.ts): 75 -> '1:15', 3725 -> '1:02:05'.
function formatTimer(seconds) {
  const h = Math.floor(seconds / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  const s = String(seconds % 60).padStart(2, '0')
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`
}

function timerSeconds(row) {
  const banked = row.timer_elapsed_seconds ?? 0
  if (!row.timer_started_at) return banked
  return banked + Math.max(0, Math.floor((Date.now() - new Date(row.timer_started_at).getTime()) / 1000))
}

function initials(name) {
  const words = String(name ?? '').trim().split(/\s+/).filter(Boolean)
  return ((words[0]?.[0] ?? '') + (words.length > 1 ? words[words.length - 1][0] : '')).toUpperCase() || '?'
}

function checkedValue(name) {
  return document.querySelector(`input[name="${name}"]:checked`)?.value
}

function setChecked(name, value) {
  const input = document.querySelector(`input[name="${name}"][value="${value}"]`)
  if (input) input.checked = true
}

let state = null

function renderTask() {
  const current = state?.current
  const row = current?.row
  $('task').hidden = !row
  $('empty').hidden = Boolean(row)
  if (!row) return

  const inProgress = row.status === 'in_progress'
  const running = Boolean(row.timer_started_at)
  const status = !inProgress
    ? row.status === 'submitted'
      ? ['Submitted', 'pill-done']
      : row.status === 'expired'
        ? ['Expired', 'pill-expired']
        : row.status === 'rejected'
          ? ['Rejected/SBQ', 'pill-expired']
          : [row.status, 'pill-paused']
    : running
      ? ['Recording', 'pill-recording']
      : ['Paused', 'pill-paused']
  $('task-status').textContent = status[0]
  $('task-status').className = `pill ${status[1]}`
  if ($('copy-task').textContent !== 'Copied') $('copy-task').textContent = current.taskId
  $('timer').textContent = formatTimer(timerSeconds(row))
  const project = state.projects?.find((p) => p.id === row.project_id)
  $('task-meta').textContent = [STAGE_LABELS[row.stage], project?.name].filter(Boolean).join(' · ')


  // The saved link, unless one is being typed: the field follows the tracker until it's edited.
  const screenshot = $('screenshot')
  const saved = row.snipboard_url ?? ''
  if (screenshot.dataset.row !== String(row.id) || screenshot.value === screenshot.dataset.saved) screenshot.value = saved
  screenshot.dataset.row = String(row.id)
  screenshot.dataset.saved = saved

  $('mark-submitted').hidden = !inProgress
  $('finish-other').hidden = !inProgress
  $('pause').hidden = !inProgress || !running
  $('resume').hidden = !inProgress || running
  $('reset').hidden = !$('reset-confirm').hidden
}

function render() {
  const signedIn = Boolean(state?.session && state.profile)
  $('sign-in-view').hidden = signedIn
  $('app-view').hidden = !signedIn
  if (!signedIn) return

  const { profile, projects = [], settings = {} } = state
  renderUnclaim()
  $('avatar').textContent = initials(profile.name ?? profile.email)
  $('name').textContent = profile.name ?? profile.email
  $('cb-email').textContent = profile.email
  $('remotasks-id').textContent = profile.remotasks_id ?? 'Not set'
  $('remotasks-id').title = profile.remotasks_id ?? ''
  $('no-remotasks-id').hidden = Boolean(profile.remotasks_id)

  const project = $('project')
  // No "Choose a project" option: your project is picked already (background.js loadAccount).
  if (project.options.length !== projects.length || [...project.options].some((o, i) => o.value !== String(projects[i]?.id))) {
    project.replaceChildren(...projects.map((p) => new Option(p.name, String(p.id))))
  }
  if (document.activeElement !== project) project.value = String(settings.projectId ?? projects[0]?.id ?? '')
  setChecked('stage', settings.stage ?? 'attempt')

  $('request-task').placeholder = state.current?.taskId ?? 'Paste the task ID'
  renderTask()
}

// --- tabs ---------------------------------------------------------------------------------

function showTab(name) {
  for (const tab of document.querySelectorAll('.tab')) tab.setAttribute('aria-selected', String(tab.dataset.tab === name))
  $('tab-timer').hidden = name !== 'timer'
  $('tab-requests').hidden = name !== 'requests'
  if (name === 'requests') renderRequests()
}

for (const tab of document.querySelectorAll('.tab')) tab.addEventListener('click', () => showTab(tab.dataset.tab))

// --- requests -----------------------------------------------------------------------------

// The request form's task: whatever's typed there, or else the current task.
function requestTaskId() {
  return $('request-task').value.trim() || state?.current?.taskId || ''
}

function renderRequestType() {
  const type = checkedValue('request-type')
  $('request-help').textContent = REQUEST_HELP[type]
  $('request-reason').placeholder = REASON_PLACEHOLDERS[type]
}

// Unclaim is Octet Mind only. Shown from sign-in when you're tagged with Octet Mind; once a task
// is looked up, its own project decides.
let taskCanUnclaim

function renderUnclaim() {
  const show = taskCanUnclaim ?? Boolean(state?.canUnclaim)
  $('request-unclaim').hidden = !show
  if (!show && checkedValue('request-type') === 'unclaim') {
    document.querySelector('input[name="request-type"][value="extension"]').checked = true
    renderRequestType()
  }
}

async function renderRequests() {
  const list = $('requests')
  const taskId = requestTaskId()
  let result = { requests: [] }
  if (taskId) {
    try {
      result = await call({ type: 'get-requests', taskId })
    } catch (err) {
      result = { requests: [], note: `Couldn’t load the requests: ${err.message}` }
    }
  }
  // A slower earlier load mustn't overwrite the list for the ID now in the box.
  if (taskId !== requestTaskId()) return
  const { requests, note, canUnclaim } = result
  taskCanUnclaim = canUnclaim
  renderUnclaim()
  if (requests.length === 0) {
    const li = document.createElement('li')
    li.className = 'list-empty'
    li.textContent = note ?? (taskId ? 'No requests for this task yet.' : 'Start a task or paste a task ID above.')
    list.replaceChildren(li)
    return
  }
  list.replaceChildren(
    ...requests.map((r) => {
      const li = document.createElement('li')
      const main = document.createElement('div')
      main.className = 'list-main'
      const title = Object.assign(document.createElement('div'), {
        className: 'list-title',
        textContent: REQUEST_LABELS[r.type] ?? r.type,
      })
      const when = new Date(r.requested_at).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
      const meta = Object.assign(document.createElement('div'), { className: 'muted small truncate', textContent: `${when} · ${r.reason ?? ''}` })
      main.append(title, meta)
      const status = REQUEST_STATUS[r.status] ?? { label: r.status, tone: 'neutral' }
      const pill = Object.assign(document.createElement('span'), { className: `pill pill-${status.tone}`, textContent: status.label })
      li.append(main, pill)
      return li
    }),
  )
}

// --- data ---------------------------------------------------------------------------------

async function refresh() {
  try {
    state = await call({ type: 'get-state' })
    render()
    if (!$('tab-requests').hidden) await renderRequests()
  } catch (err) {
    showError(err.message)
  }
}

// --- actions ------------------------------------------------------------------------------

$('sign-in').addEventListener('submit', (event) => {
  event.preventDefault()
  act(event.submitter, async () => {
    await call({ type: 'sign-in', email: $('email').value, password: $('password').value })
    $('password').value = ''
  })
})

$('sign-out').addEventListener('click', (event) => act(event.currentTarget, () => call({ type: 'sign-out' })))

// Clears a finished task (submitted, expired or gone from the tracker) and brings the rest up to date.
$('reload').addEventListener('click', (event) =>
  act(event.currentTarget, async () => {
    await call({ type: 'reload' })
    $('reset-confirm').hidden = true
    await fillFromPage()
  }),
)

function saveSettings() {
  const projectId = $('project').value ? Number($('project').value) : null
  act(null, () => call({ type: 'set-settings', settings: { projectId, stage: checkedValue('stage') } }))
}
$('project').addEventListener('change', saveSettings)
for (const input of document.querySelectorAll('input[name="stage"]')) input.addEventListener('change', saveSettings)

$('start').addEventListener('submit', (event) => {
  event.preventDefault()
  act($('start-button'), async () => {
    await call({ type: 'start', taskId: $('task-input').value })
    $('task-input').value = ''
  })
})

$('copy-task').addEventListener('click', async () => {
  const id = state?.current?.taskId
  if (!id) return
  await navigator.clipboard.writeText(id).catch(() => {})
  $('copy-task').textContent = 'Copied'
  setTimeout(() => {
    $('copy-task').textContent = id
  }, 1000)
})

$('screenshot-form').addEventListener('submit', (event) => {
  event.preventDefault()
  act($('screenshot-save'), () => call({ type: 'set-screenshot', screenshot: $('screenshot').value }))
})

// Each also saves the screenshot link typed in.
for (const [id, status] of [['mark-submitted', 'submitted'], ['mark-rejected', 'rejected'], ['mark-expired', 'expired']]) {
  $(id).addEventListener('click', (event) =>
    act(event.currentTarget, () => call({ type: 'mark-status', status, screenshot: $('screenshot').value })),
  )
}
$('pause').addEventListener('click', (event) => act(event.currentTarget, () => call({ type: 'pause' })))
$('resume').addEventListener('click', (event) => act(event.currentTarget, () => call({ type: 'resume' })))

// Reset asks what to do with the task: take it out of the tracker (a wrong ID), or only stop
// showing it here, leaving it in the tracker with its timer paused.
$('reset').addEventListener('click', () => {
  const current = state?.current
  if (!current?.taskId) return
  const inProgress = current.row?.status === 'in_progress'
  $('reset-message').textContent = inProgress
    ? `Wrong task? Remove ${current.taskId} from the tracker (with any requests on it), or just clear it here and keep it in the tracker with its timer paused.`
    : `Clear ${current.taskId} from here? It stays in the tracker.`
  $('reset-remove').hidden = !inProgress
  $('reset-confirm').hidden = false
  $('reset').hidden = true
})

function closeResetConfirm() {
  $('reset-confirm').hidden = true
  renderTask()
}

$('reset-no').addEventListener('click', closeResetConfirm)

for (const [id, remove] of [
  ['reset-remove', true],
  ['reset-clear', false],
]) {
  $(id).addEventListener('click', (event) =>
    act(event.currentTarget, async () => {
      await call({ type: 'reset', remove })
      closeResetConfirm()
    }),
  )
}

for (const input of document.querySelectorAll('input[name="request-type"]')) input.addEventListener('change', renderRequestType)
$('request-task').addEventListener('change', renderRequests)

$('request').addEventListener('submit', (event) => {
  event.preventDefault()
  $('request-sent').hidden = true
  act(event.submitter, async () => {
    const taskId = requestTaskId()
    if (!taskId) throw new Error('Paste the task ID to request for.')
    const result = await call({ type: 'send-request', taskId, requestType: checkedValue('request-type'), reason: $('request-reason').value })
    $('request-reason').value = ''
    $('request-sent').textContent =
      result?.selfFiled === 'rst'
        ? 'Recorded. The RST extension form opened in a new tab: check it there and submit it.'
        : result?.selfFiled
          ? 'Recorded. The TASK ISSUES form opened in a new tab: pick the reason category there and submit it.'
          : 'Request sent to your lead.'
    $('request-sent').hidden = false
  })
})

// On a Remotasks task page (when the popup opens, and on Reload): its ID goes into both task ID
// boxes, unless one is typed already. An ID filled in from an earlier page is replaced, so the panel
// on the page follows Remotasks to the next task.
let filledTaskId = null
async function fillFromPage() {
  const address = EMBEDDED ? pageUrl : (await chrome.tabs.query({ active: true, currentWindow: true }))[0]?.url
  let taskId = null
  try {
    const url = new URL(address ?? '')
    const id = url.searchParams.get('sceneId')
    if (/(^|\.)remotasks\.com$/.test(url.hostname) && /^[0-9a-f]{24}$/i.test(id ?? '')) taskId = id.toLowerCase()
  } catch {
    // Not a page with a URL we can read.
  }
  if (!taskId) return
  const fillable = (input) => !input.value || input.value === filledTaskId
  if (fillable($('task-input'))) $('task-input').value = taskId
  if (fillable($('request-task')) && $('request-task').value !== taskId) {
    $('request-task').value = taskId
    renderRequests()
  }
  filledTaskId = taskId
}

// --- updates ------------------------------------------------------------------------------

// Written by `npm run pack:extension` next to the zip the Resources page serves.
const SITE = 'https://www.greyowlstracker.space'
const VERSION_URL = `${SITE}/downloads/extension-version.json`
const DOWNLOAD_URL = `${SITE}/downloads/grey-owls-tracker-extension.zip`

function isNewer(latest, current) {
  const a = String(latest).split('.').map(Number)
  const b = String(current).split('.').map(Number)
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0)
  }
  return false
}

async function checkForUpdate() {
  const current = chrome.runtime.getManifest().version
  let latest = null
  try {
    const res = await fetch(VERSION_URL, { cache: 'no-store' })
    if (res.ok) latest = (await res.json()).version
  } catch {
    // Offline or the site is down: no banner.
  }
  const { updateStarted } = await chrome.storage.local.get('updateStarted')
  if (!latest || !isNewer(latest, current)) {
    if (updateStarted) await chrome.storage.local.remove('updateStarted')
    return
  }
  $('update-versions').textContent = `${current} → ${latest}`
  $('update-steps').hidden = !updateStarted
  $('update-reload').hidden = !updateStarted
  $('update-download').textContent = updateStarted ? 'Download again' : 'Update'
  $('update').hidden = false
}

// The browser won't let an unpacked extension replace its own files, so this downloads the zip and
// opens the extensions page; the person unzips it over the folder and reloads from here.
$('update-download').addEventListener('click', async () => {
  await chrome.storage.local.set({ updateStarted: true })
  $('update-steps').hidden = false
  $('update-reload').hidden = false
  await chrome.tabs.create({ url: DOWNLOAD_URL, active: false })
  await chrome.tabs.create({ url: `chrome://extensions/?id=${chrome.runtime.id}` })
})

$('update-reload').addEventListener('click', () => chrome.runtime.reload())

// --- floating button ----------------------------------------------------------------------

// Kept apart from settings, which are per account, so signing out doesn't bring it back.
chrome.storage.local.get('floatingButton').then(({ floatingButton }) => {
  $('floating-button').checked = floatingButton !== false
})
$('floating-button').addEventListener('change', (event) => {
  chrome.storage.local.set({ floatingButton: event.currentTarget.checked })
})

renderRequestType()
checkForUpdate()
refresh()
fillFromPage()
// The timer ticks here; the stored state is re-read now and then in case it changed in the tracker.
setInterval(() => state && renderTask(), 1000)
setInterval(refresh, 10000)
