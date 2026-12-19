// Reads a Projections comparison document (`projections compare --output`) into what the panel
// shows. Kept free of file and Orca access so it can be tested on plain objects.
import type { ChangeItem, Counts } from './protocol'

export type Entity = {
  id: string
  kind?: string
  label?: string
  data?: { version?: string; target?: string; signature?: string }
  evidence?: { source?: string }[]
}
export type Change = {
  id: string
  status?: string
  collection?: string
  before?: string[]
  after?: string[]
}
export type Comparison = {
  before?: { extraction?: { entities?: Entity[] } }
  after?: { extraction?: { entities?: Entity[] } }
  comparison?: { changes?: Change[] }
}

const entityChanges = (document: Comparison | null): Change[] =>
  (document?.comparison?.changes ?? []).filter((change) => change.collection === 'entities')

/** Changed entities by status; `links` is every other change (relationships). Null when the
 *  document has no change list at all. */
export function countsOf(document: Comparison | null): Counts | null {
  const changes = document?.comparison?.changes
  if (!changes) return null
  const entities = entityChanges(document)
  const count = (status: string) => entities.filter((change) => change.status === status).length
  return {
    added: count('added'),
    removed: count('removed'),
    modified: count('modified'),
    links: changes.length - entities.length
  }
}

/** `nuget-library:Api%2FApi.csproj:net10.0:name` names its project; most ids name nothing. */
export function ownerOf(id: string): string {
  const project = id
    .split(':')
    .map((part) => {
      try {
        return decodeURIComponent(part)
      } catch {
        return part
      }
    })
    .find((part) => /\.\w*proj$/.test(part))
  return project ? project.replace(/^.*[\\/]/, '').replace(/\.\w*proj$/, '') : ''
}

const ORDER = { modified: 0, added: 1, removed: 2 }

/** The changed entities as list rows: changed first, then added, then removed, each by name. */
export function changeItems(document: Comparison | null, limit: number): { total: number; items: ChangeItem[] } {
  const index = (list?: Entity[]) => new Map((list ?? []).map((entity) => [entity.id, entity]))
  const before = index(document?.before?.extraction?.entities)
  const after = index(document?.after?.extraction?.entities)
  const changed = entityChanges(document)
  const items = changed.map((change): ChangeItem => {
    const was = before.get(change.before?.[0] ?? change.id)
    const now = after.get(change.after?.[0] ?? change.id)
    const entity = now ?? was
    const from = was?.data?.version
    const to = now?.data?.version
    const owner = ownerOf(change.id)
    const target = entity?.data?.target
    return {
      status: change.status === 'added' || change.status === 'removed' ? change.status : 'modified',
      kind: entity?.kind ?? '',
      label: entity?.label ?? change.id,
      detail: from && to && from !== to ? `${from} → ${to}` : (to ?? from ?? entity?.data?.signature ?? ''),
      where: owner ? (target ? `${owner} · ${target}` : owner) : (entity?.evidence?.[0]?.source ?? '')
    }
  })
  items.sort((a, b) => ORDER[a.status] - ORDER[b.status] || a.label.localeCompare(b.label))
  return { total: changed.length, items: items.slice(0, limit) }
}
