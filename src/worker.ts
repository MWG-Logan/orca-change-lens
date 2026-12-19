// Change Lens worker: finds renders the Projections CLI wrote, feeds them to the panel in
// answer-sized pieces, and can make a new render of the focused workspace's branch.
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import { changeItems, countsOf, type Comparison } from './changes'
import type { Counts, LensState, RunSummary } from './protocol'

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

/** Orca starts plugin workers with a trimmed environment. `dotnet` and NuGet need the standard
 *  Windows locations, and the CLI can only pass on variables that exist, so fill in what is
 *  missing from what is known. Returns the names it added. */
function toolEnvironment(): { env: NodeJS.ProcessEnv; filled: string[] } {
  const env: NodeJS.ProcessEnv = { ...process.env }
  const filled: string[] = []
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

function run(file: string, args: string[], cwd?: string, timeout = 30_000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      { cwd, timeout, env: tools.env, windowsHide: true, maxBuffer: 32 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) reject(new Error((stderr || error.message).trim().split('\n').filter((line) => !/flat projection layout/.test(line)).slice(0, 12).join(' | ')))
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

async function focused(orca: OrcaWorkerApi): Promise<LensState['workspace']> {
  try {
    const context = await orca.host.call('workspace.readContext')
    if (!context) return null
    let path: string | null = null
    if (context.workspaceId) {
      const { workspaces } = await orca.host.call('workspace.list')
      const row = workspaces.find((workspace) => workspace.id === context.workspaceId)
      if (row && (row.hostId === null || row.hostId === 'local')) path = row.path
    }
    return { id: context.workspaceId ?? null, name: context.displayName, branch: context.branch, path }
  } catch {
    return null
  }
}

/** Ids under .github/projections: `<id>.json` (CLI before 0.5) or `<id>/projection.json`. */
async function projectionsIn(path: string | null): Promise<string[]> {
  if (!path) return []
  const dir = join(path, '.github', 'projections')
  if (!existsSync(dir)) return []
  const ids: string[] = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.isFile() && entry.name.endsWith('.json') && entry.name !== 'environment.json')
      ids.push(entry.name.slice(0, -5))
    else if (entry.isDirectory() && existsSync(join(dir, entry.name, 'projection.json')))
      ids.push(entry.name)
  }
  return ids.sort()
}

let cliChecked: { at: number; value: LensState['cli'] } | null = null

/** Remembered for a minute: a blocked launch is slow to fail. */
async function cli(): Promise<LensState['cli']> {
  if (cliChecked && Date.now() - cliChecked.at < 60_000) return cliChecked.value
  const value = await probeCli()
  cliChecked = { at: Date.now(), value }
  return value
}

async function probeCli(): Promise<LensState['cli']> {
  try {
    return { ok: true, version: (await run('projections', ['--version'])).replace(/^projections\s+/, '') }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return {
      ok: false,
      error: /EPERM|EACCES|denied/i.test(message)
        ? 'Windows blocked projections.exe from running (Defender attack surface reduction).'
        : /ENOENT/.test(message)
          ? 'The projections CLI is not on PATH.'
          : message
    }
  }
}

async function state(orca: OrcaWorkerApi): Promise<LensState> {
  const workspace = await focused(orca)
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
    workspace,
    projections: await projectionsIn(workspace?.path ?? null),
    cli: await cli(),
    runs,
    busy,
    lastError,
    workerStartedAt: startedAt,
    envFilled: tools.filled
  }
}

async function render(orca: OrcaWorkerApi, projection: string, checkout?: string): Promise<void> {
  // An explicit checkout lets an agent or the CLI render a repository that is not focused.
  const workspace = checkout
    ? { id: null, name: basename(checkout), branch: await run('git', ['rev-parse', '--abbrev-ref', 'HEAD'], checkout), path: checkout }
    : await focused(orca)
  if (!workspace?.path) throw new Error('Focus a local workspace first.')
  const { path: cwd, name: repo, branch } = workspace
  const say = (message: string | null) => {
    busy = message
    orca.panels.post('lens.progress', { message })
  }
  say('Finding the base commit…')
  let base: string
  try {
    base = await run('git', ['merge-base', 'HEAD', 'origin/HEAD'], cwd)
  } catch {
    base = await run('git', ['rev-parse', 'HEAD~1'], cwd)
  }
  const head = await run('git', ['rev-parse', 'HEAD'], cwd)
  if (base === head) base = await run('git', ['rev-parse', 'HEAD~1'], cwd)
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
      source: 'live',
      createdAt: new Date().toISOString()
    }
    await writeFile(join(dir, 'meta.json'), JSON.stringify(meta, null, 2), 'utf8')
  }
}

export default function activate(orca: OrcaWorkerApi): void {
  orca.panels.handle('lens.state', () => state(orca))

  orca.panels.handle('lens.page', async ({ runId, offset, kind }) => {
    const page = await pageOf(runId, kind)
    const chunk = page.slice(offset, offset + PAGE_CHUNK)
    return { size: page.length, offset, chunk, done: offset + chunk.length >= page.length }
  })

  orca.panels.handle('lens.render', async ({ projection, path }) => {
    if (busy) return { started: false, reason: 'A render is already running.' }
    busy = 'Starting…'
    lastError = null
    void render(orca, projection, path).catch((error) => {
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
