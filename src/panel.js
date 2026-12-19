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
  run: $('run'),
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
  render: $('render'),
  workspace: $('workspace'),
  renderRow: $('render-row'),
  against: $('against'),
  againstRef: $('against-ref'),
  projection: $('projection'),
  renderGo: $('render-go'),
  setupRow: $('setup-row'),
  setupHint: $('setup-hint'),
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
let generation = 0 // bumps on every run switch, so stale loads stop
// Explore: the embeddable page is a few MB, so keep the last couple rather than refetching.
const embeds = new Map()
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
  el.filter.value = ''
  el.counts.replaceChildren()
  el.list.replaceChildren()
  el.listCount.hidden = true
  el.meta.textContent = ''
  if (!run) {
    el.pageOpen.hidden = true
    showTab('page')
    note(el.pageNote, 'No renders yet', firstStep())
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
  showTab(run.embedSize ? 'page' : 'list')
}

/** What stands between this person and a first render. */
function firstStep() {
  if (!state?.cli.ok) return `${state?.cli.error ?? 'The projections CLI is not available.'} Install it from github.com/githubnext/projections.`
  if (!state.workspaces.length) return 'Live renders need a git workspace on this machine, and Orca lists none.'
  const chosen = target()
  if (!chosen) return 'The focused workspace is not on this machine. Pick a local one at the bottom.'
  if (!chosen.projections.length) return `${labelOf(chosen)} has no projections yet. Choose Set up projections at the bottom.`
  return 'Pick a projection at the bottom and choose Render branch.'
}

// ---- Workspace and setup -------------------------------------------------------------------

// The workspace renders and setup act on: the one picked here, else the one focused in Orca.
let picked = null
const labelOf = (workspace) =>
  `${workspace.project && workspace.project !== workspace.name ? `${workspace.project} / ` : ''}${workspace.name}`
function target() {
  const id = picked ?? state?.focused?.id
  return state?.workspaces.find((workspace) => workspace.id === id) ?? null
}

function drawWorkspaces() {
  if (picked && !state.workspaces.some((workspace) => workspace.id === picked)) picked = null
  const follow = node('option', '', `Follow focus: ${state.focused ? state.focused.name : 'nothing focused'}${state.focused && !state.focused.local ? ' (not on this machine)' : ''}`)
  follow.value = ''
  const group = (label, list) => {
    const made = node('optgroup')
    made.label = `${label} (${list.length})`
    for (const workspace of list) {
      const count = workspace.projections.length
      const option = node('option', '', `${labelOf(workspace)}${workspace.branch && workspace.branch !== workspace.name ? ` · ${workspace.branch}` : ''}${count ? ` · ${count} projection${count === 1 ? '' : 's'}` : ''}`)
      option.value = workspace.id
      made.append(option)
    }
    return made
  }
  const ready = state.workspaces.filter((workspace) => workspace.projections.length)
  const bare = state.workspaces.filter((workspace) => !workspace.projections.length)
  el.workspace.replaceChildren(follow, ...(ready.length ? [group('Ready to render', ready)] : []), ...(bare.length ? [group('Not set up', bare)] : []))
  el.workspace.value = picked ?? ''

  const chosen = target()
  const keep = el.projection.value
  el.projection.replaceChildren(
    ...(chosen?.projections ?? []).map((id) => {
      const option = node('option', '', id)
      option.value = id
      return option
    })
  )
  // Adopting more lives at the end of the list it adds to.
  const more = node('option', '', 'Add projections…')
  more.value = ADD
  el.projection.append(more)
  if (chosen?.projections.includes(keep)) el.projection.value = keep
  projectionShown = el.projection.value
  el.renderRow.hidden = !chosen?.projections.length
  el.against.disabled = el.renderRow.hidden
  if (el.renderRow.hidden) {
    againstFor = null
    el.against.replaceChildren(node('option', '', 'Branch point'))
    el.againstRef.hidden = true
  } else void drawAgainst(chosen).catch(fail)
  el.setupRow.hidden = !el.renderRow.hidden
  el.setupGo.hidden = !chosen
  el.setupGo.title = chosen ? `${labelOf(chosen)} has no projections yet. This lists the ones the CLI proposes for it.` : ''
  el.setupHint.hidden = Boolean(chosen)
  el.setupHint.textContent = 'Pick a workspace on this machine to render.'
  if (!current) note(el.pageNote, 'No renders yet', firstStep())
}

const ADD = '+' // the projection list's last entry, which opens setup instead of selecting
let projectionShown = ''
// What the render is compared with. '' is the branch point; OTHER shows the box for typing a ref.
const OTHER = '?'
let againstFor = null // the workspace the list was last drawn for
async function drawAgainst(workspace) {
  const answer = await orca.plugin.request('lens.refs', { path: workspace.path })
  if (target()?.id !== workspace.id) return
  const option = (value, text) => {
    const made = node('option', '', text)
    made.value = value
    return made
  }
  const group = (label, list) => {
    const made = node('optgroup')
    made.label = label
    made.append(...list.map((choice) => option(choice.ref, `${choice.name}${choice.date ? ` · ${choice.date}` : ''}`)))
    return made
  }
  const keep = againstFor === workspace.id ? el.against.value : ''
  againstFor = workspace.id
  el.against.replaceChildren(
    option('', answer.branchPoint ? `Branch point · ${answer.branchPoint}` : 'Branch point (none yet: previous commit)'),
    ...(answer.previous ? [option('HEAD~1', `Previous commit · ${answer.previous}`)] : []),
    ...(answer.branches.length ? [group('Branches', answer.branches)] : []),
    ...(answer.tags.length ? [group('Tags', answer.tags)] : []),
    option(OTHER, 'Other ref or SHA…')
  )
  el.against.value = [...el.against.options].some((made) => made.value === keep) ? keep : ''
  el.againstRef.hidden = el.against.value !== OTHER
}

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

async function refresh(preferId) {
  state = await orca.plugin.request('lens.state')
  const keep = preferId ?? current?.id
  el.run.replaceChildren(
    ...state.runs.map((run) => {
      const option = node('option', '', run.title)
      option.value = run.id
      return option
    })
  )
  el.run.disabled = !state.runs.length
  const next = state.runs.find((run) => run.id === keep) ?? state.runs[0] ?? null
  if (next) el.run.value = next.id
  if (next?.id !== current?.id || !current || preferId) select(next)

  el.cli.className = state.cli.ok ? 'cli' : 'cli bad'
  el.cli.textContent = state.cli.ok ? `projections ${state.cli.version}` : `Live renders are off: ${state.cli.error}`
  el.dot.className = `dot ${state.busy ? 'working' : state.cli.ok ? 'ok' : 'bad'}`
  el.render.hidden = !(state.cli.ok && state.workspaces.length)
  el.renderGo.disabled = Boolean(state.busy)
  drawWorkspaces()
  if (state.busy) say(state.busy)
  else if (state.lastError) say(`Last render failed: ${state.lastError}`, true)
}

el.run.addEventListener('change', () => select(state.runs.find((run) => run.id === el.run.value) ?? null))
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
el.renderGo.addEventListener('click', async () => {
  const chosen = target()
  if (!chosen) return
  const against = el.against.value === OTHER ? el.againstRef.value.trim() : el.against.value
  if (el.against.value === OTHER && !against) {
    el.againstRef.focus()
    return say('Type a ref or SHA to compare against.', true)
  }
  const answer = await orca.plugin.request('lens.render', { projection: el.projection.value, path: chosen.path, against })
  if (!answer.started) return say(answer.reason ?? 'Could not start.', true)
  el.renderGo.disabled = true
  el.dot.className = 'dot working'
})
el.against.addEventListener('change', () => {
  el.againstRef.hidden = el.against.value !== OTHER
  if (!el.againstRef.hidden) el.againstRef.focus()
})
el.againstRef.addEventListener('keydown', (event) => event.key === 'Enter' && el.renderGo.click())
el.workspace.addEventListener('change', () => {
  picked = el.workspace.value || null
  closeSetup()
  drawWorkspaces()
})
el.setupGo.addEventListener('click', () => void openSetup())
el.projection.addEventListener('change', () => {
  if (el.projection.value !== ADD) return void (projectionShown = el.projection.value)
  el.projection.value = projectionShown
  void openSetup()
})
el.setupCancel.addEventListener('click', closeSetup)
el.setupAdopt.addEventListener('click', () => void adoptPicked())
el.setupList.addEventListener('change', countPicked)
el.setupAll.addEventListener('change', () => {
  for (const box of el.setupList.querySelectorAll('input:not(:disabled)')) box.checked = el.setupAll.checked
  countPicked()
})

orca.plugin.on('lens.progress', ({ message }) => {
  if (message !== null) return say(message, message.startsWith('Failed'))
  el.renderGo.disabled = false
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
  el.run.value = run.id
  if (run.id !== current?.id) select(run)
  showTab(wanted)
})
orca.plugin.on('lens.setup', ({ workspaceId }) => {
  if (!state?.workspaces.some((workspace) => workspace.id === workspaceId)) return
  picked = workspaceId
  drawWorkspaces()
  void openSetup()
})
orca.on('workspace.changed', () => void refresh().catch(fail))

void refresh().catch(fail)
})()
