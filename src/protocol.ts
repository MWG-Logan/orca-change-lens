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
  /** The ref the base was picked by, such as `v1.2.0`; null when it is the branch point. */
  against: string | null
  /** The checkout it was rendered from; null for renders made before this was recorded. */
  path: string | null
  /** `seeded` renders were generated ahead of time; `live` ones by the Render button. */
  source: 'seeded' | 'live'
  createdAt: string
  counts: Counts | null
  /** Size in characters of the self-contained interactive page, or 0 when there is none. */
  pageSize: number
  /** Size of the embeddable page (the CLI's --pr-artifact export), or 0 when there is none. */
  embedSize: number
}

/** A workspace on this machine that is a git checkout, so the CLI can run in it. */
export type LocalWorkspace = {
  id: string
  name: string
  project: string | null
  branch: string | null
  path: string
  /** Projection ids its checkout defines; empty means it is not set up. */
  projections: string[]
  /** How each of them draws, by id; null when its definition does not say. */
  displays: Record<string, 'graph' | 'table' | 'map' | null>
}

/** A branch or tag a render can be compared against. */
export type RefChoice = {
  /** The full name, such as `refs/tags/v1.2.0`. */
  ref: string
  name: string
  date: string
}

/** A projection the CLI proposes for a checkout. */
export type Candidate = {
  id: string
  title: string
  description: string
  /** Rendering it runs the repository's own build. */
  requiresTrust: boolean
  adopted: boolean
}

export type LensState = {
  /** The workspace focused in Orca; `local` is false when it is on another host or not a checkout. */
  focused: { id: string | null; name: string; local: boolean } | null
  workspaces: LocalWorkspace[]
  /** `outdated` when the CLI is older than `minimum`, the oldest one the plugin supports. */
  cli: {
    ok: boolean
    version?: string
    minimum: string
    outdated: boolean
    error?: string
    /** The newest release, once known. */
    latest: string | null
    /** What the panel offers to do, or null when nothing is needed or this machine has no release. */
    action: 'install' | 'update' | null
    /** The file `action` would write. */
    target: string
  }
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
    /** Renders a checkout's branch: the focused workspace's unless `path` names another.
     *  It is compared with `against`, any ref or SHA, or with where the branch left the
     *  default branch when that is left out. Runs repository code. */
    'lens.render': {
      input: { projection: string; path?: string; against?: string }
      output: { started: boolean; reason?: string }
    }
    /** What a local workspace's branch can be compared against. `head`, `branchPoint` and
     *  `previous` are short SHAs; `branchPoint` is null when the branch has not left the default one. */
    'lens.refs': {
      input: { path: string }
      output: { head: string; branchPoint: string | null; previous: string | null; branches: RefChoice[]; tags: RefChoice[] }
    }
    /** Opens the setup sheet for a local workspace in every open panel. */
    'lens.setup': { input: { path: string }; output: { shown: boolean } }
    /** The projections the CLI proposes for a local workspace. Runs no repository code. */
    'lens.candidates': { input: { path: string }; output: { candidates: Candidate[] } }
    /** Writes definitions for these candidates into the workspace's .github/projections.
     *  `patched` are the ones given the Windows .NET variables. Runs no repository code. */
    'lens.adopt': { input: { path: string; ids: string[] }; output: { adopted: string[]; patched: string[] } }
    /** Downloads the newest CLI release, verifies it, and puts it at the state's `cli.target`. */
    'lens.install': { output: { started: boolean; reason?: string } }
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
    'lens.setup': { workspaceId: string }
    'lens.progress': { message: string | null }
  }
}
