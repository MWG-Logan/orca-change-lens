// What a render can be compared against: reading git's list of branches and tags, and checking
// a ref someone typed before it becomes a git argument.
import type { RefChoice } from './protocol'

/** One line per ref: full name, commit (tag object for an annotated tag), the commit an
 *  annotated tag points at, and the date it was made. */
export const REF_FORMAT = '%(refname)%09%(objectname)%09%(*objectname)%09%(creatordate:short)'
const BRANCHES_SHOWN = 8
const TAGS_SHOWN = 6

/** A ref or SHA from outside. It is passed to git as an argument, so it may not read as an
 *  option, and nothing git would not accept in a revision is worth forwarding. */
export function checkRef(ref: unknown): string {
  const text = typeof ref === 'string' ? ref.trim() : ''
  if (!text || text.length > 200 || text.startsWith('-') || /[\s\x00-\x1f\x7f]/.test(text))
    throw new Error('That is not a ref or SHA.')
  return text
}

/** How a ref reads in the panel: `refs/tags/v1` is `v1`, `refs/remotes/origin/main` is `origin/main`. */
export function shortRef(ref: string): string {
  return ref.replace(/^refs\/(heads|tags|remotes)\//, '')
}

/** The newest branches and tags from `git for-each-ref --sort=-creatordate`, leaving out any
 *  that sit on `head`: comparing a commit with itself shows nothing. */
export function refChoices(output: string, head: string): { branches: RefChoice[]; tags: RefChoice[] } {
  const branches: RefChoice[] = []
  const tags: RefChoice[] = []
  for (const line of output.split('\n')) {
    const [ref, object, peeled, date] = line.trim().split('\t')
    if (!ref || !object || /^refs\/remotes\/[^/]+\/HEAD$/.test(ref)) continue
    if ((peeled || object) === head) continue
    const into = ref.startsWith('refs/tags/') ? tags : branches
    if (into.length < (into === tags ? TAGS_SHOWN : BRANCHES_SHOWN))
      into.push({ ref, name: shortRef(ref), date: date ?? '' })
  }
  return { branches, tags }
}
