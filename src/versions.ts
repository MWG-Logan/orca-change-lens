// Which Projections CLI the plugin works with.

/** The oldest CLI the plugin is tested with. */
export const MINIMUM_CLI = '0.11.0'

/** Whether version `a` comes before `b`, both `x.y.z`. A prerelease comes before its release;
 *  two prereleases of one version count as equal. False when either is not a version. */
export function isOlder(a: string, b: string): boolean {
  const parse = (version: string) => /^v?(\d+)\.(\d+)\.(\d+)(-)?/.exec(version.trim())
  const [left, right] = [parse(a), parse(b)]
  if (!left || !right) return false
  for (const part of [1, 2, 3]) {
    const difference = Number(left[part]) - Number(right[part])
    if (difference) return difference < 0
  }
  return Boolean(left[4]) && !right[4]
}
