// Installs or updates the Projections CLI from its GitHub releases, the way its install guide
// says to: docs/agents/install.md in githubnext/projections. Nothing is put in place unverified.
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { chmod, lstat, mkdir, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { isOlder } from './versions'

const REPOSITORY = 'githubnext/projections'
const RELEASES = `https://github.com/${REPOSITORY}/releases`
/** The repository's ID, which one that later took its name would not have. */
const REPOSITORY_ID = '1457238537'
const DOWNLOAD_TIMEOUT_MS = 10 * 60_000
const LATEST_TIMEOUT_MS = 10_000
const VERIFY_TIMEOUT_MS = 2 * 60_000
/** Virus scanners hold a program's first start while they read all of it. */
const FIRST_START_TIMEOUT_MS = 5 * 60_000

export type Run = (file: string, args: string[], cwd?: string, timeout?: number) => Promise<string>
export type Fetch = (url: string, init?: RequestInit) => Promise<Response>

/** The release's executable for a machine, or null when it has none. */
export function assetFor(platform: string, arch: string): string | null {
  const system = { win32: 'windows', darwin: 'darwin', linux: 'linux' }[platform]
  const machine = { x64: 'amd64', arm64: 'arm64' }[arch]
  return system && machine ? `gh-projections-${system}-${machine}${platform === 'win32' ? '.exe' : ''}` : null
}

/** What the panel offers to do about the CLI. Nothing when it is there but cannot start: a new
 *  copy would be blocked the same way. */
export function cliAction(cli: {
  missing: boolean
  version?: string
  outdated: boolean
  latest: string | null
}): 'install' | 'update' | null {
  if (cli.missing) return 'install'
  if (!cli.version) return null
  return cli.outdated || (cli.latest && isOlder(cli.version, cli.latest)) ? 'update' : null
}

/** The newest release's version, read from where its page redirects; needs no token. */
export async function latestVersion(get: Fetch): Promise<string> {
  const answer = await get(`${RELEASES}/latest`, { redirect: 'manual', signal: AbortSignal.timeout(LATEST_TIMEOUT_MS) })
  const version = /\/releases\/tag\/v(\d+\.\d+\.\d+)$/.exec(answer.headers.get('location') ?? '')?.[1]
  if (!version) throw new Error('Could not tell which Projections release is the newest.')
  return version
}

/** The digest a `.sha256` file gives for `asset`. */
export function digestFor(text: string, asset: string): string | null {
  for (const line of text.split('\n')) {
    const [, digest, name] = /^([0-9a-f]{64})\s+\*?(\S+)$/i.exec(line.trim()) ?? []
    if (digest && name === asset) return digest.toLowerCase()
  }
  return null
}

/** Whether `gh attestation verify --format json` names the repository by its ID, in every entry. */
export function isFromRepository(output: string): boolean {
  type Entry = { verificationResult?: { signature?: { certificate?: { sourceRepositoryIdentifier?: string } } } }
  try {
    const entries = JSON.parse(output) as Entry[]
    return (
      Array.isArray(entries) &&
      entries.length > 0 &&
      entries.every((entry) => entry.verificationResult?.signature?.certificate?.sourceRepositoryIdentifier === REPOSITORY_ID)
    )
  } catch {
    return false
  }
}

async function download(get: Fetch, url: string): Promise<Buffer> {
  const answer = await get(url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) })
  if (!answer.ok) throw new Error(`GitHub answered ${answer.status} for ${basename(url)}.`)
  return Buffer.from(await answer.arrayBuffer())
}

/** Downloads the newest release, verifies it, and puts it at `target`. Whatever was there stays
 *  in place until the new one has been verified, and is put back if the new one does not start.
 *  Returns the version installed. */
export async function installCli(options: {
  target: string
  asset: string
  run: Run
  get: Fetch
  say: (message: string) => void
}): Promise<string> {
  const { target, asset, run, get, say } = options
  if (existsSync(target) && (await lstat(target)).isSymbolicLink())
    throw new Error(`${target} is a link, so another tool manages it. Update it with that tool.`)

  say('Finding the newest Projections release…')
  const version = await latestVersion(get)
  const tag = `v${version}`
  const from = `${RELEASES}/download/${tag}/${asset}`
  say(`Downloading Projections ${version}…`)
  const [program, sums, bundle] = await Promise.all([
    download(get, from),
    download(get, `${from}.sha256`),
    download(get, `${from}.sigstore.json`)
  ])

  say(`Verifying Projections ${version}…`)
  if (createHash('sha256').update(program).digest('hex') !== digestFor(sums.toString('utf8'), asset))
    throw new Error('The download does not match its checksum, so it was not installed.')
  const folder = dirname(target)
  await mkdir(folder, { recursive: true })
  // Beside the target, so moving it into place is a rename.
  const stamp = `change-lens-${Date.now()}`
  const fresh = join(folder, `projections-${stamp}.download`)
  const proof = join(folder, `projections-${stamp}.sigstore.json`)
  const old = `${target}.${stamp}.old`
  try {
    await writeFile(fresh, program)
    await writeFile(proof, bundle)
    await verify(run, fresh, proof, tag)
    await chmod(fresh, 0o755)
    const had = await swap(fresh, target, old)
    try {
      // Started from where it will live: a rule that lets the program run names that path, and
      // would block the same program under any other name.
      say(`Starting Projections ${version} for the first time…`)
      const started = (await run(target, ['--version'], undefined, FIRST_START_TIMEOUT_MS)).replace(/^projections\s+/, '')
      if (started !== version) throw new Error(`The download says it is version ${started}, not ${version}, so it was not installed.`)
    } catch (error) {
      // Moved back out rather than deleted: Windows may still hold a program it has just run.
      await rename(target, fresh)
      if (had) await rename(old, target)
      throw error
    }
  } finally {
    await rm(fresh, { force: true }).catch(() => undefined)
    await rm(proof, { force: true }).catch(() => undefined)
  }
  await removeOld(target)
  return version
}

async function verify(run: Run, file: string, bundle: string, tag: string): Promise<void> {
  const args = [
    'attestation', 'verify', file,
    '--hostname', 'github.com',
    '--repo', REPOSITORY,
    '--bundle', bundle,
    '--source-ref', `refs/tags/${tag}`,
    '--cert-identity', `https://github.com/${REPOSITORY}/.github/workflows/release-approval.yml@refs/tags/${tag}`,
    '--format', 'json'
  ]
  const output = await run('gh', args, undefined, VERIFY_TIMEOUT_MS).catch((error: Error) => {
    if (/ENOENT/.test(error.message))
      throw new Error('Checking the download needs the GitHub CLI (gh), which is not on PATH. Nothing was installed.')
    throw new Error(`The download's signature could not be verified, so it was not installed. ${error.message}`)
  })
  if (!isFromRepository(output)) throw new Error('The download was not signed by the Projections repository, so it was not installed.')
}

/** Windows will not overwrite a program that is running, but will rename it. Returns whether
 *  there was a program at `target`, which is now at `old`. */
async function swap(fresh: string, target: string, old: string): Promise<boolean> {
  const had = existsSync(target)
  if (had) await rename(target, old)
  try {
    await rename(fresh, target)
  } catch (error) {
    if (had) await rename(old, target)
    throw error
  }
  return had
}

/** Removes the copies earlier updates moved aside. One still running stays for the next update. */
async function removeOld(target: string): Promise<void> {
  const prefix = `${basename(target)}.change-lens-`
  for (const name of await readdir(dirname(target)).catch(() => []))
    if (name.startsWith(prefix) && /^\d+\.old$/.test(name.slice(prefix.length)))
      await rm(join(dirname(target), name), { force: true }).catch(() => undefined)
}
