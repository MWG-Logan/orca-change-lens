window.addEventListener('error', (event) => {
  const busy = document.getElementById('busy')
  busy.className = 'busy error'
  busy.textContent = 'Script error: ' + event.message
})
window.addEventListener('unhandledrejection', (event) => {
  const busy = document.getElementById('busy')
  busy.className = 'busy error'
  busy.textContent = 'Error: ' + (event.reason?.message ?? event.reason)
})
;(() => {
// Change Lens panel. Two views of one render: the CLI's own interactive page (Explore) and
// the changed entities as a list (Changes). Everything
// arrives through orca.plugin.request; the frame has no network or file access of its own.
const $ = (id) => document.getElementById(id)
const el = {
  meta: $('meta'),
  counts: $('counts'),
  tabs: { page: $('tab-page'), list: $('tab-list') },
  views: { page: $('view-page'), list: $('view-list') },
  embed: $('embed'),
  pageNote: $('page-note'),
  pageOpen: $('page-open'),
  listCount: $('list-count'),
  filter: $('filter'),
  list: $('list'),
  dot: $('dot'),
  cli: $('cli'),
  cliGo: $('cli-go'),
  cliAsk: $('cli-ask'),
  cliAskText: $('cli-ask-text'),
  cliYes: $('cli-yes'),
  cliNo: $('cli-no'),
  render: $('render'),
  workspace: $('workspace'),
  against: $('against'),
  againstRef: $('against-ref'),
  projection: $('projection'),
  renderGo: $('render-go'),
  setupGo: $('setup-go'),
  setup: $('view-setup'),
  setupTitle: $('setup-title'),
  setupList: $('setup-list'),
  setupCancel: $('setup-cancel'),
  setupAdopt: $('setup-adopt'),
  setupAll: $('setup-all'),
  setupAllText: $('setup-all-text'),
  busy: $('busy')
}
const TABS = ['page', 'list']
const SIGN = { added: '+', removed: '−', modified: '~' }
const HEADING = { modified: 'Changed', added: 'Added', removed: 'Removed' }

let state = null
let current = null // the selected RunSummary
let tab = 'page'
let tabWanted = null // the tab the next selected run opens on
let generation = 0 // bumps on every run switch, so stale loads stop
// Explore: the embeddable page is a few MB, so keep the last couple rather than refetching.
const embeds = new Map()
let embedShown = null // the run whose page is in the frame
// The CLI's page assumes a wide window, so a few things are adjusted for a sidebar. Its details
// header squeezes the title and the id onto one line and truncates both: let the title wrap
// onto a line of its own. Its docked details pane has a fixed width: take the width from a
// variable that the script below sets while its left edge is dragged.
const EMBED_STYLE = `
.ph-detail-panel-header h3{flex-wrap:wrap;row-gap:0;padding-block:4px}
.ph-detail-panel-header h3>span:first-child{flex:1 0 100%;white-space:normal;overflow-wrap:anywhere}
@media (min-width:40rem){
.pi-docked-details{width:var(--cl-details,20rem)!important;max-width:calc(100% - 10rem)}
html.cl-edge .pi-docked-details{border-left-color:var(--pj-ring,#58a6ff);box-shadow:-1px 0 0 var(--pj-ring,#58a6ff)}
html.cl-edge,html.cl-edge *{cursor:col-resize!important}
html.cl-drag{user-select:none}}`
// Runs inside the embedded page. The pane is re-created on every selection, so nothing is
// attached to it: the document watches for a press on the pane's left edge instead. Capturing
// the pointer keeps the drag alive while it passes over the renderer's own frame.
function embedResize() {
  const root = document.documentElement
  const GRIP = 6
  let pane = null
  const paneAt = (event) => {
    const found = document.querySelector('.pi-docked-details')
    if (!found || !matchMedia('(min-width:40rem)').matches) return null
    const left = found.getBoundingClientRect().left
    return event.clientX >= left - 1 && event.clientX <= left + GRIP ? found : null
  }
  document.addEventListener('pointermove', (event) => {
    if (!pane) return root.classList.toggle('cl-edge', Boolean(paneAt(event)))
    const box = pane.getBoundingClientRect()
    const width = Math.max(200, Math.min(box.right - event.clientX, root.clientWidth - 160))
    root.style.setProperty('--cl-details', width + 'px')
  })
  document.addEventListener('pointerdown', (event) => {
    const found = event.button === 0 ? paneAt(event) : null
    if (!found) return
    event.preventDefault()
    pane = found
    pane.setPointerCapture(event.pointerId)
    root.classList.add('cl-drag', 'cl-edge')
  }, true)
  const stop = () => {
    pane = null
    root.classList.remove('cl-drag')
  }
  document.addEventListener('pointerup', stop)
  document.addEventListener('pointercancel', stop)
  document.addEventListener('dblclick', (event) => {
    if (paneAt(event)) root.style.removeProperty('--cl-details')
  })
  document.addEventListener('pointerleave', () => pane || root.classList.remove('cl-edge'))
}
const EMBED_HEAD = `<style>${EMBED_STYLE}</style><script>(${embedResize})()</` + `script></head>`
// The CLI's page takes the host's colors over postMessage: its embedding bridge, in
// docs/contracts/embedding-bridge.md of githubnext/projections. It listens once its own script
// has started, which can be after the frame loads, so `hello` repeats until it answers `ready`.
const BRIDGE = { protocol: 'projections-embed', version: 1 }
const HELLO_EVERY_MS = 250
/** Then give up: a render made before CLI 0.10 never answers, and keeps the system's colors. */
const HELLO_FOR_MS = 30_000
const TOKENS = {
  'bgColor-default': '--orca-background',
  'fgColor-default': '--orca-foreground',
  'fgColor-muted': '--orca-muted-foreground',
  'borderColor-default': '--orca-border',
  'fgColor-accent': '--orca-ring',
  'focus-outlineColor': '--orca-ring'
}
let greeting = null // the timer repeating `hello`, while the page has not answered
let bridged = false // whether the page in the frame has answered

// Changes
const changes = new Map()

function node(tag, className, text) {
  const made = document.createElement(tag)
  if (className) made.className = className
  if (text !== undefined) made.textContent = text
  return made
}

function note(target, title, text, progress) {
  target.hidden = false
  target.querySelector('.empty-title').textContent = title ?? ''
  target.querySelector('.empty-text').textContent = text ?? ''
  const bar = target.querySelector('.progress')
  if (bar) {
    bar.hidden = progress === undefined
    if (progress !== undefined) bar.firstElementChild.style.width = `${Math.round(progress * 100)}%`
  }
}

function say(message, error) {
  el.busy.className = error ? 'busy error' : 'busy'
  el.busy.textContent = message ?? ''
}
const fail = (error) => say(`Error: ${error?.message ?? error}`, true)

// ---- Explore -------------------------------------------------------------------------------

const tell = (message) => el.embed.contentWindow?.postMessage({ ...BRIDGE, ...message }, '*')

function stopGreeting() {
  clearInterval(greeting)
  greeting = null
}

/** Opens the bridge to the page that has just loaded in the frame. */
function greet() {
  stopGreeting()
  bridged = false
  const until = Date.now() + HELLO_FOR_MS
  tell({ type: 'hello' })
  greeting = setInterval(() => (Date.now() < until ? tell({ type: 'hello' }) : stopGreeting()), HELLO_EVERY_MS)
}

/** Orca's colors as the bridge takes them. One value it cannot read refuses the whole message,
 *  so each is resolved by the browser first: that leaves no `var()` or `color-mix()` behind. */
function orcaColors() {
  const probe = node('span')
  probe.hidden = true
  document.body.append(probe)
  const tokens = {}
  for (const [token, variable] of Object.entries(TOKENS)) {
    if (!getComputedStyle(probe).getPropertyValue(variable).trim()) continue
    probe.style.color = `var(${variable})`
    tokens[token] = getComputedStyle(probe).color
  }
  probe.remove()
  return tokens
}

function sendTheme() {
  if (!bridged) return
  const colorMode = document.documentElement.classList.contains('light') ? 'light' : 'dark'
  tell({ type: 'theme', colorMode, tokens: orcaColors() })
}

// Emptying the frame loads a blank page, which has no bridge.
el.embed.addEventListener('load', () => embedShown && greet())
window.addEventListener('message', (event) => {
  const message = event.data
  if (event.source !== el.embed.contentWindow || message?.protocol !== BRIDGE.protocol) return
  if (message.version !== BRIDGE.version || message.type !== 'ready') return
  // It answers every `hello`. Only the first counts, and never one from the page shown before.
  if (greeting === null) return
  stopGreeting()
  bridged = true
  sendTheme()
})

async function showPage(run) {
  el.pageOpen.hidden = !run.pageSize
  if (!run.embedSize) {
    el.embed.hidden = true
    embedShown = null
    note(
      el.pageNote,
      'No interactive view for this render',
      run.pageSize
        ? 'It was made before the embeddable export. Render it again, or open the standalone page in your browser.'
        : 'Render it again to get one.'
    )
    return
  }
  if (embedShown === run.id) return
  const mine = generation
  let html = embeds.get(run.id)
  if (html === undefined) {
    el.embed.hidden = true
    html = ''
    for (;;) {
      note(el.pageNote, 'Loading the interactive view', '', html.length / run.embedSize)
      const answer = await orca.plugin.request('lens.page', { runId: run.id, offset: html.length, kind: 'embed' })
      if (mine !== generation) return
      html += answer.chunk
      if (answer.done || !answer.chunk.length) break
    }
    embeds.set(run.id, html)
    if (embeds.size > 2) embeds.delete(embeds.keys().next().value)
  }
  // Orca's panel frame refuses blob: frames, which the CLI's standalone page uses. Its
  // embeddable export frames the renderer with srcdoc instead, so that one can live here.
  el.embed.srcdoc = html.replace('</head>', () => EMBED_HEAD)
  el.embed.hidden = false
  el.pageNote.hidden = true
  embedShown = run.id
}

// ---- Changes -------------------------------------------------------------------------------

function drawList(run) {
  const data = changes.get(run.id)
  if (!data) return
  const query = el.filter.value.trim().toLowerCase()
  const items = query
    ? data.items.filter((item) => `${item.label} ${item.kind} ${item.where} ${item.detail}`.toLowerCase().includes(query))
    : data.items
  const rows = []
  let group = null
  for (const item of items) {
    if (item.status !== group) {
      group = item.status
      const heading = node('div', `group ${group}`)
      heading.append(node('span', '', HEADING[group]), node('span', '', String(items.filter((other) => other.status === group).length)))
      rows.push(heading)
    }
    const row = node('div', `row ${item.status}`)
    const name = node('div', 'name')
    name.append(node('span', 'label', item.label), node('span', 'kind', item.kind))
    row.append(node('span', 'sign', SIGN[item.status]), name)
    if (item.detail) row.append(node('div', 'detail', item.detail))
    if (item.where) row.append(node('div', 'where', item.where))
    row.title = [item.label, item.detail, item.where].filter(Boolean).join('\n')
    rows.push(row)
  }
  if (!items.length)
    rows.push(node('div', 'more', data.items.length ? 'Nothing matches the filter.' : 'No entities changed in this range.'))
  else if (!query && data.total > data.items.length)
    rows.push(node('div', 'more', `Showing ${data.items.length} of ${data.total}. Explore has the rest.`))
  el.list.replaceChildren(...rows)
}

async function showList(run) {
  if (!changes.has(run.id)) {
    const mine = generation
    el.list.replaceChildren(node('div', 'more', 'Loading changes…'))
    const answer = await orca.plugin.request('lens.changes', { runId: run.id })
    changes.set(run.id, answer)
    if (mine !== generation) return
  }
  drawList(run)
}

// ---- Shell ---------------------------------------------------------------------------------

function showTab(which) {
  tab = TABS.includes(which) ? which : 'page'
  for (const name of TABS) {
    el.tabs[name].setAttribute('aria-selected', String(name === tab))
    el.tabs[name].tabIndex = name === tab ? 0 : -1
    el.views[name].hidden = name !== tab
  }
  if (!current) return
  void (tab === 'page' ? showPage : showList)(current).catch(fail)
}

function chip(kind, value, word) {
  const made = node('span', `chip ${kind}${value ? '' : ' zero'}`)
  made.append(`${SIGN[kind] ?? ''}${value}`, node('small', '', word))
  made.title = `${value} ${word}`
  return made
}

function select(run) {
  generation++
  current = run
  embedShown = null
  el.embed.hidden = true
  el.embed.removeAttribute('srcdoc')
  stopGreeting()
  bridged = false
  el.filter.value = ''
  el.counts.replaceChildren()
  el.list.replaceChildren()
  el.listCount.hidden = true
  el.meta.textContent = ''
  if (!run) {
    el.pageOpen.hidden = true
    showTab('page')
    note(el.pageNote, 'Nothing rendered here yet', firstStep())
    return
  }
  const range = `${run.against ? `${run.against} (${run.base})` : run.base}..${run.head}`
  el.meta.textContent = `${run.repo} · ${range}`
  el.meta.title = `${run.repo} · ${run.projection} · ${range}`
  if (run.counts) {
    el.counts.append(
      chip('added', run.counts.added, 'added'),
      chip('removed', run.counts.removed, 'removed'),
      chip('modified', run.counts.modified, 'changed')
    )
    if (run.counts.links) el.counts.append(chip('links', run.counts.links, 'links'))
    const entities = run.counts.added + run.counts.removed + run.counts.modified
    el.listCount.hidden = false
    el.listCount.textContent = String(entities)
  }
  showTab(tabWanted ?? (run.embedSize ? 'page' : 'list'))
  tabWanted = null
}

/** What stands between this person and a first render. */
function firstStep() {
  if (!state?.cli.ok) return `${state?.cli.error ?? 'The projections CLI is not available.'} ${state?.cli.action ? 'Press Install at the bottom.' : 'See github.com/githubnext/projections.'}`
  if (!state.workspaces.length) return 'Live renders need a git workspace on this machine, and Orca lists none.'
  const chosen = target()
  if (!chosen) return 'The focused workspace is not on this machine. Pick a local one at the top.'
  if (!chosen.projections.length) return `${labelOf(chosen)} has no projections yet. Choose Set up at the top.`
  if (chosenAgainst() === undefined) return 'Type the ref or SHA to compare against, then press Enter.'
  if (state.busy) return 'A render is running. This one can start when it finishes.'
  return 'This comparison has not been rendered. Press ↻ to render it; that runs the repository\'s build.'
}

// ---- What is shown -------------------------------------------------------------------------

// Three choices decide the render on screen: a workspace, what its branch is compared against,
// and a projection. Changing the projection or the comparison shows that render, and makes it
// first when there is none. Changing the workspace only ever shows what exists.
let picked = null // the workspace chosen here; null follows the one focused in Orca
let projectionWanted = null // a projection to select when the list is next drawn
let againstWanted // a comparison to select when its list is next drawn; undefined keeps the choice
let pinned = null // a render shown by id that no workspace here accounts for
let forced = null // a render to draw again although it is already the one shown
let headOf = null // the chosen workspace's HEAD, to tell when its render is behind
const OTHER = '?' // the comparison entry that shows the box for typing a ref

const labelOf = (workspace) =>
  `${workspace.project && workspace.project !== workspace.name ? `${workspace.project} / ` : ''}${workspace.name}`
const shortRef = (ref) => ref.replace(/^refs\/(heads|tags|remotes)\//, '')
const plainPath = (path) => path.replace(/[\\/]+$/, '').replace(/\\/g, '/').toLowerCase()
function target() {
  const id = picked ?? state?.focused?.id
  return state?.workspaces.find((workspace) => workspace.id === id) ?? null
}
/** A workspace's renders, newest first. Ones made before the path was recorded go by name. */
function runsOf(workspace) {
  return state.runs.filter((run) =>
    run.path ? plainPath(run.path) === plainPath(workspace.path) : run.repo === (workspace.project ?? workspace.name)
  )
}
/** The comparison chosen: null is the branch point, undefined a ref not typed yet. */
function chosenAgainst() {
  if (el.against.value === OTHER) return shortRef(el.againstRef.value.trim()) || undefined
  return el.against.value ? shortRef(el.against.value) : null
}
function setAgainst(label) {
  const match = label == null ? null : [...el.against.options].find((made) => made.value && made.value !== OTHER && shortRef(made.value) === label)
  if (label === undefined) el.against.value = OTHER
  else if (label === null) el.against.value = ''
  else if (match) el.against.value = match.value
  else {
    el.against.value = OTHER
    el.againstRef.value = label
  }
  el.againstRef.hidden = el.against.value !== OTHER
}

function show(run) {
  if (run || current) select(run)
  else note(el.pageNote, 'Nothing rendered here yet', firstStep())
}

/** Puts the render the three choices name on screen. `make` renders it when there is none. */
function sync(make) {
  if (pinned) return
  const chosen = target()
  const projection = el.projection.value
  if (!chosen || !projection) return show(null)
  const against = chosenAgainst()
  const run = against === undefined ? null : runsOf(chosen).find((made) => made.projection === projection && (made.against ?? null) === against)
  const behind = Boolean(run && headOf && run.head !== headOf)
  el.renderGo.classList.toggle('stale', behind)
  el.renderGo.title = `${behind ? `The branch has moved on since this render (${run.head}). ` : ''}Render again. Runs the repository's own build.`
  if (run) {
    if (run.id !== current?.id || forced === run.id) select(run)
    forced = null
    return
  }
  show(null)
  if (make && against !== undefined && !state.busy && state.cli.ok) void startRender().catch(fail)
}

/** Points the three choices at a render, or pins it when no workspace here made it. */
function adopt(run) {
  const chosen = target()
  // A render of a projection its workspace no longer has cannot be reached through the lists.
  const made = (workspace) => runsOf(workspace).includes(run) && workspace.projections.includes(run.projection)
  const home = chosen && made(chosen) ? chosen : state.workspaces.find(made)
  if (!home) {
    pinned = run.id
    return select(run)
  }
  pinned = null
  if (home.id !== chosen?.id) picked = home.id
  projectionWanted = run.projection
  againstWanted = run.against ?? null
}

async function startRender() {
  const chosen = target()
  const against = el.against.value === OTHER ? el.againstRef.value.trim() : el.against.value
  if (!chosen || !el.projection.value) return
  if (el.against.value === OTHER && !against) return el.againstRef.focus()
  const answer = await orca.plugin.request('lens.render', { projection: el.projection.value, path: chosen.path, against })
  if (!answer.started) return say(answer.reason ?? 'Could not start.', true)
  el.renderGo.disabled = true
  el.dot.className = 'dot working'
}

function option(value, text) {
  const made = node('option', '', text)
  made.value = value
  return made
}

function drawWorkspaces() {
  if (picked && !state.workspaces.some((workspace) => workspace.id === picked)) picked = null
  const follow = option('', `Follow focus: ${state.focused ? state.focused.name : 'nothing focused'}${state.focused && !state.focused.local ? ' (not on this machine)' : ''}`)
  const group = (label, list) => {
    const made = node('optgroup')
    made.label = `${label} (${list.length})`
    for (const workspace of list) {
      const count = workspace.projections.length
      made.append(option(workspace.id, `${labelOf(workspace)}${workspace.branch && workspace.branch !== workspace.name ? ` · ${workspace.branch}` : ''}${count ? ` · ${count} projection${count === 1 ? '' : 's'}` : ''}`))
    }
    return made
  }
  const ready = state.workspaces.filter((workspace) => workspace.projections.length)
  const bare = state.workspaces.filter((workspace) => !workspace.projections.length)
  el.workspace.replaceChildren(follow, ...(ready.length ? [group('Ready to render', ready)] : []), ...(bare.length ? [group('Not set up', bare)] : []))
  el.workspace.value = picked ?? ''

  const chosen = target()
  const ids = chosen?.projections ?? []
  const keep = projectionWanted ?? el.projection.value
  projectionWanted = null
  // Grouped by how they draw, which is fixed by the projection and not something the viewer offers.
  const kinds = [['graph', 'Graphs'], ['table', 'Tables'], ['map', 'Maps'], [null, 'Other']]
  const groups = kinds.flatMap(([kind, label]) => {
    const mine = ids.filter((id) => (chosen.displays?.[id] ?? null) === kind)
    if (!mine.length) return []
    const made = node('optgroup')
    made.label = label
    made.append(...mine.map((id) => option(id, kind ? `${id} · ${kind}` : id)))
    return [made]
  })
  el.projection.replaceChildren(...(ids.length ? groups : [option('', chosen ? 'No projections yet' : 'No workspace on this machine')]))
  el.projection.disabled = !ids.length
  if (ids.includes(keep)) el.projection.value = keep
  else if (ids.length) {
    // Nothing chosen yet for this workspace: start on its newest render.
    const newest = runsOf(chosen).find((run) => ids.includes(run.projection))
    if (newest) {
      el.projection.value = newest.projection
      againstWanted = newest.against ?? null
    }
  }
  el.setupGo.hidden = !chosen
  el.setupGo.className = ids.length ? 'ghost' : 'primary'
  el.setupGo.disabled = !state.cli.ok
  el.renderGo.disabled = !ids.length || Boolean(state.busy) || !state.cli.ok
  el.against.disabled = !ids.length
  if (ids.length) return void drawAgainst(chosen).catch(fail)
  againstFor = null
  headOf = null
  el.against.replaceChildren(option('', 'Branch point'))
  el.againstRef.hidden = true
  sync(false)
}

let againstFor = null // the workspace the comparison list was last drawn for
async function drawAgainst(workspace) {
  const answer = await orca.plugin.request('lens.refs', { path: workspace.path })
  if (target()?.id !== workspace.id) return
  const group = (label, list) => {
    const made = node('optgroup')
    made.label = label
    made.append(...list.map((choice) => option(choice.ref, `${choice.name}${choice.date ? ` · ${choice.date}` : ''}`)))
    return made
  }
  const keep = againstWanted !== undefined ? againstWanted : againstFor === workspace.id ? chosenAgainst() : null
  againstWanted = undefined
  againstFor = workspace.id
  headOf = answer.head
  el.against.replaceChildren(
    option('', answer.branchPoint ? `Branch point · ${answer.branchPoint}` : 'Branch point (none yet: previous commit)'),
    ...(answer.previous ? [option('HEAD~1', `Previous commit · ${answer.previous}`)] : []),
    ...(answer.branches.length ? [group('Branches', answer.branches)] : []),
    ...(answer.tags.length ? [group('Tags', answer.tags)] : []),
    option(OTHER, 'Other ref or SHA…')
  )
  setAgainst(keep)
  sync(false)
}

// ---- Setup ---------------------------------------------------------------------------------

let setupFor = null // the workspace the setup sheet is open on
function closeSetup() {
  setupFor = null
  el.setup.hidden = true
}

function countPicked() {
  const open = el.setupList.querySelectorAll('input:not(:disabled)').length
  const count = el.setupList.querySelectorAll('input:checked:not(:disabled)').length
  el.setupAdopt.disabled = !count
  el.setupAdopt.textContent = count ? `Adopt ${count}` : 'Adopt'
  el.setupAll.disabled = !open
  el.setupAll.checked = open > 0 && count === open
  el.setupAll.indeterminate = count > 0 && count < open
  el.setupAllText.textContent = open ? `Select all ${open}` : 'Select all'
}

async function openSetup() {
  const workspace = target()
  if (!workspace) return
  setupFor = workspace
  el.setup.hidden = false
  el.setupTitle.textContent = `Projections for ${labelOf(workspace)}`
  el.setupList.replaceChildren(node('div', 'more', 'Looking at the repository…'))
  countPicked()
  let answer
  try {
    answer = await orca.plugin.request('lens.candidates', { path: workspace.path }, { timeoutMs: 120000 })
  } catch (error) {
    if (setupFor === workspace) el.setupList.replaceChildren(node('div', 'more', `Could not list projections: ${error?.message ?? error}`))
    return
  }
  if (setupFor !== workspace) return
  if (!answer.candidates.length)
    return el.setupList.replaceChildren(node('div', 'more', 'The CLI found nothing it can project in this repository.'))
  el.setupList.replaceChildren(
    ...answer.candidates.map((candidate) => {
      const row = node('label', `candidate${candidate.adopted ? ' done' : ''}`)
      const box = node('input')
      box.type = 'checkbox'
      box.value = candidate.id
      box.checked = box.disabled = candidate.adopted
      const name = node('span', 'name', candidate.title)
      if (candidate.adopted) name.append(node('span', 'tag added', 'adopted'))
      if (candidate.requiresTrust) {
        const tag = node('span', 'tag modified', 'builds the repo')
        tag.title = "Rendering this one runs the repository's own build."
        name.append(tag)
      }
      row.append(box, name, node('span', 'sub', [candidate.id, candidate.description].filter(Boolean).join(' · ')))
      return row
    })
  )
  countPicked()
}

async function adoptPicked() {
  const workspace = setupFor
  const ids = [...el.setupList.querySelectorAll('input:checked:not(:disabled)')].map((box) => box.value)
  if (!workspace || !ids.length) return
  el.setupAdopt.disabled = true
  el.setupAdopt.textContent = 'Adopting…'
  try {
    const answer = await orca.plugin.request('lens.adopt', { path: workspace.path, ids }, { timeoutMs: 120000 })
    const fixed = answer.patched.length
    say(`Adopted ${answer.adopted.length} in ${labelOf(workspace)}.${fixed ? ` Added the Windows .NET variables to ${fixed}.` : ''}`)
    closeSetup()
  } catch (error) {
    fail(error)
    countPicked()
  }
}

// ---- The CLI -------------------------------------------------------------------------------

function drawCli() {
  const { ok, version, latest, action, error, outdated, minimum } = state.cli
  el.cli.className = ok && !outdated ? 'cli' : 'cli bad'
  el.cli.textContent = ok
    ? `projections ${version}${outdated ? ` (Change Lens needs ${minimum} or newer)` : ''}`
    : `Live renders are off: ${error}`
  el.cliGo.hidden = !action
  el.cliGo.disabled = Boolean(state.busy)
  el.cliGo.textContent = `${action === 'install' ? 'Install' : 'Update'}${latest ? ` ${latest}` : ''}`
  if (!action || state.busy) el.cliAsk.hidden = true
}

/** Says what will be written and where, before anything is. */
function askCli() {
  const { version, latest, action, target: file } = state.cli
  const next = latest ? `Projections ${latest}` : 'the newest Projections'
  el.cliAskText.textContent =
    action === 'install'
      ? `Download ${next} from GitHub (about 60 MB), verify it, and save it as ${file}?`
      : `Download ${next} from GitHub (about 60 MB), verify it, and replace version ${version} at ${file}?`
  el.cliYes.textContent = action === 'install' ? 'Install' : 'Replace'
  el.cliAsk.hidden = false
  el.cliYes.focus()
}

async function installCli() {
  el.cliAsk.hidden = true
  const answer = await orca.plugin.request('lens.install')
  if (!answer.started) return say(answer.reason ?? 'Could not start.', true)
  el.cliGo.disabled = true
  el.renderGo.disabled = true
  el.dot.className = 'dot working'
}

async function refresh(preferId) {
  state = await orca.plugin.request('lens.state')
  const made = preferId ? state.runs.find((run) => run.id === preferId) : null
  if (made) {
    forced = made.id
    adopt(made)
  }
  if (pinned && !state.runs.some((run) => run.id === pinned)) pinned = null

  drawCli()
  el.dot.className = `dot ${state.busy ? 'working' : state.cli.ok ? 'ok' : 'bad'}`
  el.render.hidden = !state.workspaces.length
  if (state.workspaces.length) drawWorkspaces()
  else show(state.runs.find((run) => run.id === current?.id) ?? state.runs[0] ?? null)
  if (state.busy) say(state.busy)
  else if (state.lastError) say(`Last render failed: ${state.lastError}`, true)
}

for (const name of TABS) el.tabs[name].addEventListener('click', () => showTab(name))
$('tab-page').parentElement.addEventListener('keydown', (event) => {
  if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return
  const step = event.key === 'ArrowRight' ? 1 : TABS.length - 1
  showTab(TABS[(TABS.indexOf(tab) + step) % TABS.length])
  el.tabs[tab].focus()
})
el.filter.addEventListener('input', () => current && drawList(current))
el.pageOpen.addEventListener('click', async () => {
  if (!current) return
  const answer = await orca.plugin.request('lens.open', { runId: current.id })
  say(answer.opened ? 'Opened in your browser.' : 'Could not open the page.', !answer.opened)
})
el.cliGo.addEventListener('click', askCli)
el.cliNo.addEventListener('click', () => {
  el.cliAsk.hidden = true
})
el.cliYes.addEventListener('click', () => void installCli().catch(fail))
el.renderGo.addEventListener('click', () => void startRender().catch(fail))
el.workspace.addEventListener('change', () => {
  picked = el.workspace.value || null
  pinned = null
  closeSetup()
  drawWorkspaces()
})
el.projection.addEventListener('change', () => {
  pinned = null
  sync(true)
})
el.against.addEventListener('change', () => {
  pinned = null
  el.againstRef.hidden = el.against.value !== OTHER
  if (!el.againstRef.hidden) el.againstRef.focus()
  sync(true)
})
el.againstRef.addEventListener('change', () => sync(true))
el.setupGo.addEventListener('click', () => void openSetup())
el.setupCancel.addEventListener('click', closeSetup)
el.setupAdopt.addEventListener('click', () => void adoptPicked())
el.setupList.addEventListener('change', countPicked)
el.setupAll.addEventListener('change', () => {
  for (const box of el.setupList.querySelectorAll('input:not(:disabled)')) box.checked = el.setupAll.checked
  countPicked()
})

orca.plugin.on('lens.progress', ({ message }) => {
  if (message !== null) return say(message, message.startsWith('Failed'))
  el.renderGo.disabled = el.projection.disabled || !state?.cli.ok
  el.cliGo.disabled = false
  el.dot.className = `dot ${state?.cli.ok ? 'ok' : 'bad'}`
})
orca.plugin.on('lens.changed', ({ runId }) => {
  if (runId) {
    embeds.delete(runId)
    changes.delete(runId)
    say('')
  }
  void refresh(runId ?? undefined).catch(fail)
})
orca.plugin.on('lens.show', ({ runId, tab: wanted }) => {
  const run = state?.runs.find((candidate) => candidate.id === runId)
  if (!run) return
  closeSetup()
  if (run.id === current?.id) return showTab(wanted)
  tabWanted = wanted
  adopt(run)
  if (!pinned) drawWorkspaces()
})
orca.plugin.on('lens.setup', ({ workspaceId }) => {
  if (!state?.workspaces.some((workspace) => workspace.id === workspaceId)) return
  picked = workspaceId
  pinned = null
  drawWorkspaces()
  void openSetup()
})
// Orca has already changed the --orca-* variables and the class on <html> by now.
orca.on('theme', sendTheme)
orca.on('workspace.changed', () => void refresh().catch(fail))

void refresh().catch(fail)
})()
