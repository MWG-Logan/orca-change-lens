// The panel <-> worker contract. src/worker.ts implements it; src/panel.js calls it by name.
export {}

/** Changed entities by status, plus how many relationships (edges) changed alongside them. */
export type Counts = { added: number; removed: number; modified: number; links: number }

/** One changed entity, flattened for the panel's list. */
export type ChangeItem = {
  status: 'added' | 'removed' | 'modified'
  kind: string
  label: string
  /** A version move, a signature, or empty. */
  detail: string
  /** The project or source file it belongs to, when known. */
  where: string
}

export type RunSummary = {
  id: string
  title: string
  repo: string
  projection: string
  base: string
  head: string
  /** `seeded` renders were generated ahead of time; `live` ones by the Render button. */
  source: 'seeded' | 'live'
  createdAt: string
  counts: Counts | null
  /** Size in characters of the self-contained interactive page, or 0 when there is none. */
  pageSize: number
  /** Size of the embeddable page (the CLI's --pr-artifact export), or 0 when there is none. */
  embedSize: number
}

export type LensState = {
  workspace: { id: string | null; name: string; branch: string; path: string | null } | null
  /** Projection ids the focused workspace's checkout defines. */
  projections: string[]
  cli: { ok: boolean; version?: string; error?: string }
  runs: RunSummary[]
  busy: string | null
  /** Why the last live render failed, if it did. */
  lastError: string | null
  /** When this worker process started; a new value means Orca restarted it. */
  workerStartedAt: string
  /** Environment variables the worker had to supply for the CLI's toolchains. */
  envFilled: string[]
}

/** `page` is the interactive view, `list` the change list. */
export type LensTab = 'page' | 'list'

declare module 'orca' {
  interface PluginRequests {
    'lens.state': { output: LensState }
    /** One slice of the run's self-contained interactive HTML page. */
    'lens.page': {
      input: { runId: string; offset: number; kind?: 'page' | 'embed' }
      output: { size: number; offset: number; chunk: string; done: boolean }
    }
    /** Renders the focused workspace's branch against its base. Runs repository code. */
    'lens.render': { input: { projection: string; path?: string }; output: { started: boolean; reason?: string } }
    /** Opens the run's self-contained interactive page in the default browser. */
    'lens.open': { input: { runId: string }; output: { opened: boolean } }
    /** Switches every open panel to a run and tab. */
    'lens.show': { input: { runId: string; tab?: LensTab }; output: { shown: boolean } }
    /** The run's changed entities, capped; `total` is the uncapped count. */
    'lens.changes': { input: { runId: string }; output: { total: number; items: ChangeItem[] } }
  }
  interface PluginPanelEvents {
    'lens.show': { runId: string; tab: LensTab }
    'lens.changed': { runId: string | null }
    'lens.progress': { message: string | null }
  }
}
