// Change Lens worker: finds renders the Projections CLI wrote, feeds them to the panel in
// answer-sized pieces, and can make a new render of the focused workspace's branch.
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, delimiter, join } from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import { changeItems, countsOf, type Comparison } from './changes'
import { displayOf, withWindowsDotnetEnvironment } from './definitions'
import { assetFor, cliAction, installCli, latestVersion } from './install'
import type { Candidate, Counts, LensState, LocalWorkspace, RunSummary } from './protocol'
import { checkRef, REF_FORMAT, refChoices, shortRef } from './refs'
import { isOlder, MINIMUM_CLI } from './versions'

const RUNS = join(process.env.LOCALAPPDATA ?? join(homedir(), '.cache'), 'change-lens', 'runs')
/** Characters of page HTML per `lens.page` answer; JSON escaping can nearly double them. */
const PAGE_CHUNK = 400_000
/** A cold render restores and builds both revisions, which can take many minutes. */
const RENDER_TIMEOUT_MS = 20 * 60_000
/** Only the newest render of each repository and projection is kept, and at most this many of
 *  those: a warm re-render takes seconds, so older ones are not worth their 10 MB each. */
const RUNS_KEPT = 6

type Meta = {
  id: string
  title: string
  repo: string
  projection: string
  base: string
  head: string
  against?: string | null
  /** The checkout it was rendered from. */
  path?: string
  source: 'seeded' | 'live'
  createdAt: string
  counts?: Counts | null
  /** Version of the cached counts; older summaries are recomputed. */
  summary?: number
}
const SUMMARY_VERSION = 3
/** Rows per `lens.changes` answer; a wide comparison can have thousands. */
const CHANGE_LIMIT = 600

let busy: string | null = null
let lastError: string | null = null
const startedAt = new Date().toISOString()
/** The pages last read, newest last; each is a few MB, so only a couple are kept. */
const pages = new Map<string, string>()
const PAGES_KEPT = 2

/** A run's folder. Run ids come from the panel, so anything that is not a plain name is refused. */
function runDir(runId: string): string {
  if (typeof runId !== 'string' || !/^[\w.-]+$/.test(runId) || /^\.+$/.test(runId)) throw new Error('Unknown render.')
  return join(RUNS, runId)
}

function forget(runId: string): void {
  pages.delete(`${runId}/page`)
  pages.delete(`${runId}/embed`)
}

/** Where the CLI goes when there is none yet. */
const CLI_FOLDER = join(homedir(), '.local', 'bin')
const CLI_FILE = process.platform === 'win32' ? 'projections.exe' : 'projections'

/** Orca starts plugin workers with a trimmed environment. `dotnet` and NuGet need the standard
 *  Windows locations, and the CLI can only pass on variables that exist, so fill in what is
 *  missing from what is known. Returns the names it added. */
function toolEnvironment(): { env: NodeJS.ProcessEnv; filled: string[] } {
  const env: NodeJS.ProcessEnv = { ...process.env }
  const filled: string[] = []
  // Windows spells it `Path`. Last, so anything already on PATH still wins.
  const path = Object.keys(env).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH'
  const folders = (env[path] ?? '').split(delimiter).filter(Boolean)
  if (!folders.some((folder) => samePath(folder, CLI_FOLDER))) env[path] = [...folders, CLI_FOLDER].join(delimiter)
  if (process.platform !== 'win32') return { env, filled }
  const has = (name: string) => Object.keys(env).some((key) => key.toLowerCase() === name.toLowerCase())
  const put = (name: string, value: string | undefined) => {
    if (value && !has(name)) {
      env[name] = value
      filled.push(name)
    }
  }
  const home = env.USERPROFILE ?? homedir()
  const drive = env.SystemDrive ?? 'C:'
  put('USERPROFILE', home)
  put('APPDATA', join(home, 'AppData', 'Roaming'))
  put('LOCALAPPDATA', join(home, 'AppData', 'Local'))
  put('ProgramData', `${drive}\\ProgramData`)
  put('ProgramFiles', `${drive}\\Program Files`)
  put('PROCESSOR_ARCHITECTURE', process.arch === 'arm64' ? 'ARM64' : 'AMD64')
  return { env, filled }
}
const tools = toolEnvironment()

/** The CLI file that runs: the first on PATH, or where an install would put it. */
function cliFile(): string {
  const path = Object.entries(tools.env).find(([key]) => key.toUpperCase() === 'PATH')?.[1] ?? ''
  const files = path.split(delimiter).filter(Boolean).map((folder) => join(folder, CLI_FILE))
  return files.find((file) => existsSync(file)) ?? join(CLI_FOLDER, CLI_FILE)
}

function run(file: string, args: string[], cwd?: string, timeout = 30_000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      { cwd, timeout, env: tools.env, windowsHide: true, maxBuffer: 32 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) {
          // A failing extractor repeats itself: one line per type it could not load, say.
          const lines = (stderr || error.message)
            .split('\n')
            .map((line) => line.trim())
            .filter((line) => line && !/flat projection layout/.test(line))
          reject(new Error([...new Set(lines)].slice(0, 8).join(' | ')))
        }
        else resolve(stdout.trim())
      }
    )
  })
}

async function readJson<T>(file: string): Promise<T | null> {
  try {
    return JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, '')) as T
  } catch {
    return null
  }
}

/** Counts from the comparison document, computed once and kept in meta.json. */
async function summarize(dir: string, meta: Meta): Promise<Meta> {
  if (meta.summary === SUMMARY_VERSION) return meta
  const document = await readJson<Comparison>(join(dir, 'compare.json'))
  meta.counts = countsOf(document)
  meta.summary = SUMMARY_VERSION
  await writeFile(join(dir, 'meta.json'), JSON.stringify(meta, null, 2), 'utf8')
  return meta
}

async function sizeOf(file: string): Promise<number> {
  try {
    return (await stat(file)).size
  } catch {
    return 0
  }
}

async function listRuns(): Promise<RunSummary[]> {
  if (!existsSync(RUNS)) return []
  const runs: RunSummary[] = []
  for (const entry of await readdir(RUNS, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const dir = join(RUNS, entry.name)
    const raw = await readJson<Meta>(join(dir, 'meta.json'))
    if (!raw) continue
    const meta = await summarize(dir, raw)
    runs.push({
      id: meta.id,
      title: meta.title,
      repo: meta.repo,
      projection: meta.projection,
      base: meta.base,
      head: meta.head,
      against: meta.against ?? null,
      path: meta.path ?? null,
      source: meta.source,
      createdAt: meta.createdAt,
      counts: meta.counts ?? null,
      pageSize: await sizeOf(join(dir, 'page.html')),
      embedSize: await sizeOf(join(dir, 'embed.html'))
    })
  }
  return runs.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}

/** Removes superseded renders, and anything an interrupted render left behind. */
async function prune(): Promise<void> {
  if (!existsSync(RUNS)) return
  const kept = new Set<string>()
  const seen = new Set<string>()
  for (const run of await listRuns()) {
    const key = `${run.repo}\n${run.projection}`
    if (seen.has(key) || kept.size >= RUNS_KEPT) continue
    seen.add(key)
    kept.add(run.id)
  }
  for (const entry of await readdir(RUNS, { withFileTypes: true })) {
    if (!entry.isDirectory() || kept.has(entry.name)) continue
    // A folder without meta.json is unfinished; leave it alone while a render is writing one.
    if (busy && entry.name.endsWith('.partial')) continue
    await rm(join(RUNS, entry.name), { recursive: true, force: true }).catch(() => undefined)
    forget(entry.name)
  }
}

async function pageOf(runId: string, kind: 'page' | 'embed' = 'page'): Promise<string> {
  if (kind !== 'page' && kind !== 'embed') throw new Error('Unknown page.')
  const key = `${runId}/${kind}`
  let page = pages.get(key)
  if (page === undefined) {
    page = await readFile(join(runDir(runId), `${kind}.html`), 'utf8')
    pages.set(key, page)
    if (pages.size > PAGES_KEPT) pages.delete(pages.keys().next().value as string)
  }
  return page
}

/** Opens a file with the system's handler for it, without a shell parsing the path. */
function openFile(file: string): Promise<string> {
  if (process.platform === 'win32') return run('rundll32', ['url.dll,FileProtocolHandler', file])
  return run(process.platform === 'darwin' ? 'open' : 'xdg-open', [file])
}

/** The focused workspace, and every workspace the CLI can run in: on this machine and a git
 *  checkout. */
async function workspaces(orca: OrcaWorkerApi): Promise<Pick<LensState, 'focused' | 'workspaces'>> {
  const context = await orca.host.call('workspace.readContext').catch(() => null)
  const rows = await orca.host
    .call('workspace.list')
    .then((answer) => answer.workspaces)
    .catch(() => [])
  const local = rows.filter(
    (row) => (row.hostId === null || row.hostId === 'local') && existsSync(join(row.path, '.git'))
  )
  const list: LocalWorkspace[] = await Promise.all(
    local.map(async (row) => {
      const found = await projectionsIn(row.path).catch(() => [])
      return {
        id: row.id,
        name: row.name,
        project: row.project ?? null,
        branch: row.branch,
        path: row.path,
        projections: found.map((projection) => projection.id),
        displays: Object.fromEntries(found.map((projection) => [projection.id, displayOf(projection.renderer)]))
      }
    })
  )
  list.sort((a, b) => (a.project ?? a.name).localeCompare(b.project ?? b.name) || a.name.localeCompare(b.name))
  return {
    focused: context
      ? {
          id: context.workspaceId ?? null,
          name: context.displayName,
          local: list.some((workspace) => workspace.id === context.workspaceId)
        }
      : null,
    workspaces: list
  }
}

function samePath(a: string, b: string): boolean {
  const plain = (path: string) => path.replace(/[\\/]+$/, '').replace(/\\/g, '/').toLowerCase()
  return plain(a) === plain(b)
}

/** The local workspace at `path`. Setup writes files, so it only works on a workspace Orca
 *  lists, never on whatever path a caller names. */
async function workspaceAt(orca: OrcaWorkerApi, path: string): Promise<LocalWorkspace> {
  const found = (await workspaces(orca)).workspaces.find((workspace) => samePath(workspace.path, String(path)))
  if (!found) throw new Error('That is not a local workspace in Orca.')
  return found
}

export async function candidatesIn(path: string): Promise<Candidate[]> {
  type Listed = { candidates?: { id: string; title?: string; description?: string; requiresTrust?: boolean; adopted?: unknown }[] }
  const listed = JSON.parse(await run('projections', ['explore', '--list', '--json'], path, 120_000)) as Listed
  return (listed.candidates ?? []).map((candidate) => ({
    id: candidate.id,
    title: candidate.title ?? candidate.id,
    description: candidate.description ?? '',
    requiresTrust: candidate.requiresTrust === true,
    adopted: candidate.adopted != null
  }))
}

/** Adopts without bookmarks, which is the part of `adopt` that would run extractors. */
export async function adopt(path: string, ids: string[]): Promise<{ adopted: string[]; patched: string[] }> {
  if (!Array.isArray(ids) || !ids.length || ids.some((id) => typeof id !== 'string' || !/^[\w.-]+$/.test(id)))
    throw new Error('Choose at least one projection.')
  type Adopted = { adopted?: string[]; files?: { path: string }[] }
  const result = JSON.parse(
    await run('projections', ['adopt', ...ids, '--bookmarks', '0', '--json'], path, 120_000)
  ) as Adopted
  const patched: string[] = []
  if (process.platform === 'win32') {
    for (const file of result.files ?? []) {
      const full = join(path, file.path)
      const definition = await readJson<{ id?: string } & Record<string, unknown>>(full)
      const fixed = definition && withWindowsDotnetEnvironment(definition)
      if (!fixed) continue
      await writeFile(full, `${JSON.stringify(fixed, null, 2)}\n`, 'utf8')
      patched.push(definition.id ?? file.path)
    }
  }
  return { adopted: result.adopted ?? [], patched }
}

/** Ids under .github/projections: `<id>.json` (CLI before 0.5) or `<id>/projection.json`. */
async function projectionsIn(path: string | null): Promise<{ id: string; renderer: unknown }[]> {
  if (!path) return []
  const dir = join(path, '.github', 'projections')
  if (!existsSync(dir)) return []
  const found: { id: string; file: string }[] = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.isFile() && entry.name.endsWith('.json') && entry.name !== 'environment.json')
      found.push({ id: entry.name.slice(0, -5), file: join(dir, entry.name) })
    else if (entry.isDirectory() && existsSync(join(dir, entry.name, 'projection.json')))
      found.push({ id: entry.name, file: join(dir, entry.name, 'projection.json') })
  }
  found.sort((a, b) => a.id.localeCompare(b.id))
  return Promise.all(
    found.map(async ({ id, file }) => ({ id, renderer: (await readJson<{ renderer?: unknown }>(file))?.renderer }))
  )
}

type Probe = Omit<LensState['cli'], 'latest' | 'action' | 'target'> & { missing: boolean }
let cliChecked: { at: number; value: Probe } | null = null

let latest: string | null = null
let latestDue = 0
/** Asks GitHub for the newest release, at most every six hours and only while a panel is open.
 *  The panel does not wait for it: it is told when the answer changes what it shows. */
function checkLatest(orca: OrcaWorkerApi): void {
  if (Date.now() < latestDue) return
  latestDue = Date.now() + 6 * 60 * 60_000
  latestVersion(fetch).then(
    (version) => {
      if (version === latest) return
      latest = version
      orca.panels.post('lens.changed', { runId: null })
    },
    () => {
      // Offline, most likely. The button for a missing or outdated CLI does not need the answer.
      latestDue = Date.now() + 30 * 60_000
    }
  )
}

/** Replaces the CLI, or adds it, as the panel's button asks. */
async function install(orca: OrcaWorkerApi): Promise<void> {
  const say = (message: string | null) => {
    busy = message
    orca.panels.post('lens.progress', { message })
  }
  const asset = assetFor(process.platform, process.arch)
  if (!asset) throw new Error('Projections has no release for this kind of machine.')
  const version = await installCli({ target: cliFile(), asset, run, get: fetch, say })
  latest = version
  cliChecked = null
  busy = null
  orca.panels.post('lens.changed', { runId: null })
  orca.panels.post('lens.progress', {
    message: `Projections ${version} is installed. Agent sessions already open use it once they restart.`
  })
  orca.panels.post('lens.progress', { message: null })
}

async function cli(): Promise<LensState['cli']> {
  const { missing, ...found } = await probed()
  const wanted = cliAction({ missing, version: found.version, outdated: found.outdated, latest })
  return { ...found, latest, action: assetFor(process.platform, process.arch) ? wanted : null, target: cliFile() }
}

/** Remembered for a minute: a blocked launch is slow to fail. */
async function probed(): Promise<Probe> {
  if (cliChecked && Date.now() - cliChecked.at < 60_000) return cliChecked.value
  const value = await probeCli()
  cliChecked = { at: Date.now(), value }
  return value
}

async function probeCli(): Promise<Probe> {
  try {
    const version = (await run('projections', ['--version'])).replace(/^projections\s+/, '')
    return { ok: true, missing: false, version, minimum: MINIMUM_CLI, outdated: isOlder(version, MINIMUM_CLI) }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return {
      ok: false,
      missing: /ENOENT/.test(message),
      minimum: MINIMUM_CLI,
      outdated: false,
      error: /EPERM|EACCES|denied/i.test(message)
        ? 'Windows blocked projections.exe from running (Defender attack surface reduction).'
        : /ENOENT/.test(message)
          ? 'The projections CLI is not on PATH.'
          : message
    }
  }
}

async function state(orca: OrcaWorkerApi): Promise<LensState> {
  const runs = await listRuns()
  const latest = runs[0]?.counts
  void orca.host
    .call('statusBar.update', {
      id: 'summary',
      text: latest ? `+${latest.added} −${latest.removed} ~${latest.modified}` : 'Change Lens',
      tooltip: runs[0] ? `Change Lens: ${runs[0].title}` : 'Change Lens: no renders yet'
    })
    .catch(() => undefined)
  return {
    ...(await workspaces(orca)),
    cli: await cli(),
    runs,
    busy,
    lastError,
    workerStartedAt: startedAt,
    envFilled: tools.filled
  }
}

/** Where the branch left the default branch, or null when it has not (or there is no remote). */
async function branchPoint(cwd: string, head: string): Promise<string | null> {
  const base = await run('git', ['merge-base', 'HEAD', 'origin/HEAD'], cwd).catch(() => null)
  return base && base !== head ? base : null
}

/** Whether a commit holds this projection's definition, in either layout `projectionsIn` reads. */
async function definedAt(cwd: string, commit: string, projection: string): Promise<boolean> {
  for (const file of [`${projection}/projection.json`, `${projection}.json`]) {
    const found = await run('git', ['cat-file', '-e', `${commit}:./.github/projections/${file}`], cwd).then(
      () => true,
      () => false
    )
    if (found) return true
  }
  return false
}

async function refsIn(cwd: string) {
  const head = await run('git', ['rev-parse', 'HEAD'], cwd)
  const previous = await run('git', ['rev-parse', '--verify', '--quiet', 'HEAD~1'], cwd).catch(() => null)
  const listed = await run(
    'git',
    ['for-each-ref', '--sort=-creatordate', `--format=${REF_FORMAT}`, 'refs/heads', 'refs/remotes', 'refs/tags'],
    cwd
  )
  return {
    head: head.slice(0, 7),
    branchPoint: (await branchPoint(cwd, head))?.slice(0, 7) ?? null,
    previous: previous?.slice(0, 7) ?? null,
    ...refChoices(listed, head)
  }
}

async function render(orca: OrcaWorkerApi, projection: string, checkout?: string, against?: string): Promise<void> {
  const known = await workspaces(orca)
  const listed = checkout
    ? known.workspaces.find((workspace) => samePath(workspace.path, checkout))
    : known.workspaces.find((workspace) => workspace.id === known.focused?.id)
  if (!listed && !checkout) throw new Error('Pick a local workspace first.')
  // A path Orca does not list still renders, so an agent or a terminal can point at any checkout.
  const cwd = listed?.path ?? (checkout as string)
  const repo = listed ? (listed.project ?? listed.name) : basename(cwd)
  const branch = listed?.branch ?? (await run('git', ['rev-parse', '--abbrev-ref', 'HEAD'], cwd))
  const say = (message: string | null) => {
    busy = message
    orca.panels.post('lens.progress', { message })
  }
  say('Finding the base commit…')
  const head = await run('git', ['rev-parse', 'HEAD'], cwd)
  let base: string
  if (against) {
    const ref = checkRef(against)
    base = await run('git', ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], cwd).catch(() => {
      throw new Error(`${shortRef(ref)} is not a commit in this repository.`)
    })
    if (base === head) throw new Error(`${shortRef(ref)} is the commit this branch is on, so there is nothing to compare.`)
  } else base = (await branchPoint(cwd, head)) ?? (await run('git', ['rev-parse', 'HEAD~1'], cwd))
  const id = `${repo}-${projection}-${head.slice(0, 7)}`.replace(/[^\w.-]+/g, '-')
  // Built beside its final place and swapped in at the end, so a failed render neither shows up
  // half-made nor takes the previous render of this commit with it.
  const dir = join(RUNS, `${id}.partial`)
  await rm(dir, { recursive: true, force: true })
  await mkdir(dir, { recursive: true })
  try {
    await build()
  } catch (error) {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined)
    throw error
  }
  await rm(join(RUNS, id), { recursive: true, force: true })
  await rename(dir, join(RUNS, id))
  forget(id)
  await prune().catch(() => undefined)
  say(null)
  orca.panels.post('lens.changed', { runId: id })

  async function build(): Promise<void> {
    const range = `${base}..${head}`
    const common = ['compare', range, '-p', projection, '--trust']
    // The CLI applies the base commit's definition, and refuses when only the head has one: a
    // projection added on this branch, compared with a commit from before it.
    if (!(await definedAt(cwd, base, projection)) && (await definedAt(cwd, head, projection))) {
      common.push('--definition', 'head')
    }
    say(`Rendering ${projection} (this runs the repository's build)…`)
    await run(
      'projections',
      [
        ...common,
        '--html', join(dir, 'page.html'),
        // The embeddable export frames its renderer with srcdoc, which Orca's panel frame allows.
        '--pr-artifact', join(dir, 'embed.html'),
        '--output', join(dir, 'compare.json')
      ],
      cwd,
      RENDER_TIMEOUT_MS
    )
    const meta: Meta = {
      id,
      title: `${projection}: ${branch}`,
      repo,
      projection,
      base: base.slice(0, 7),
      head: head.slice(0, 7),
      against: against ? shortRef(checkRef(against)) : null,
      path: cwd,
      source: 'live',
      createdAt: new Date().toISOString()
    }
    await writeFile(join(dir, 'meta.json'), JSON.stringify(meta, null, 2), 'utf8')
  }
}

export default function activate(orca: OrcaWorkerApi): void {
  orca.panels.handle('lens.state', () => {
    checkLatest(orca)
    return state(orca)
  })

  orca.panels.handle('lens.install', () => {
    if (busy) return { started: false, reason: 'Wait for what is running to finish first.' }
    busy = 'Starting…'
    void install(orca).catch((error) => {
      busy = null
      const message = error instanceof Error ? error.message : String(error)
      console.error(`install failed: ${message}`)
      orca.panels.post('lens.progress', { message: `Failed: ${message}` })
      orca.panels.post('lens.progress', { message: null })
    })
    return { started: true }
  })

  orca.panels.handle('lens.page', async ({ runId, offset, kind }) => {
    const page = await pageOf(runId, kind)
    const chunk = page.slice(offset, offset + PAGE_CHUNK)
    return { size: page.length, offset, chunk, done: offset + chunk.length >= page.length }
  })

  orca.panels.handle('lens.refs', async ({ path }) => refsIn((await workspaceAt(orca, path)).path))

  orca.panels.handle('lens.render', async ({ projection, path, against }) => {
    if (busy) return { started: false, reason: 'A render is already running.' }
    busy = 'Starting…'
    lastError = null
    void render(orca, projection, path, against || undefined).catch((error) => {
      busy = null
      lastError = error instanceof Error ? error.message : String(error)
      console.error(`render failed: ${lastError}`)
      orca.panels.post('lens.progress', {
        message: `Failed: ${error instanceof Error ? error.message : String(error)}`
      })
      orca.panels.post('lens.progress', { message: null })
    })
    return { started: true }
  })

  orca.panels.handle('lens.open', async ({ runId }) => {
    const file = join(runDir(runId), 'page.html')
    if (!existsSync(file)) return { opened: false }
    await openFile(file)
    return { opened: true }
  })

  orca.panels.handle('lens.changes', async ({ runId }) =>
    changeItems(await readJson<Comparison>(join(runDir(runId), 'compare.json')), CHANGE_LIMIT)
  )

  orca.panels.handle('lens.setup', async ({ path }) => {
    orca.panels.post('lens.setup', { workspaceId: (await workspaceAt(orca, path)).id })
    return { shown: true }
  })

  orca.panels.handle('lens.candidates', async ({ path }) => ({
    candidates: await candidatesIn((await workspaceAt(orca, path)).path)
  }))

  orca.panels.handle('lens.adopt', async ({ path, ids }) => {
    const result = await adopt((await workspaceAt(orca, path)).path, ids)
    orca.panels.post('lens.changed', { runId: null })
    return result
  })

  // Lets an agent or the CLI steer every open panel: `orca plugin dev request . lens.show`.
  orca.panels.handle('lens.show', ({ runId, tab }) => {
    orca.panels.post('lens.show', { runId, tab: tab ?? 'page' })
    return { shown: true }
  })

  orca.commands.register('changeLens.refresh', async () => {
    await state(orca)
    orca.panels.post('lens.changed', { runId: null })
  })

  void prune()
    .catch(() => undefined)
    .then(() => state(orca))
}
