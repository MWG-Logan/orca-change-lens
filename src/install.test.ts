import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { assetFor, cliAction, digestFor, type Fetch, installCli, isFromRepository, latestVersion, type Run } from './install'

const ASSET = 'gh-projections-windows-amd64.exe'
const signedBy = (id: string) =>
  JSON.stringify([{ verificationResult: { signature: { certificate: { sourceRepositoryIdentifier: id } } } }])
const OURS = signedBy('1457238537')
const sha = (text: string) => createHash('sha256').update(text).digest('hex')

/** GitHub's answers, for a release 0.12.0 whose executable is the text `new`. */
function github(digest = sha('new')): Fetch {
  return async (url) => {
    if (url.endsWith('/latest'))
      return new Response(null, { status: 302, headers: { location: 'https://github.com/githubnext/projections/releases/tag/v0.12.0' } })
    if (url.endsWith('.sha256')) return new Response(`${digest}  ${ASSET}\n`)
    return new Response(url.endsWith('.sigstore.json') ? '{}' : 'new')
  }
}

/** Installs over a folder holding `old`, and says what the folder holds afterwards. */
async function attempt(options: { get?: Fetch; run?: Run }) {
  const folder = await mkdtemp(join(tmpdir(), 'change-lens-test-'))
  const target = join(folder, 'projections.exe')
  await writeFile(target, 'old')
  const calls: string[][] = []
  const run: Run = async (file, args) => {
    calls.push([file, ...args])
    return options.run ? options.run(file, args) : file === 'gh' ? OURS : 'projections 0.12.0'
  }
  try {
    const result = await installCli({ target, asset: ASSET, run, get: options.get ?? github(), say: () => undefined }).then(
      (version) => ({ version, error: null }),
      (error: Error) => ({ version: null, error: error.message })
    )
    return { ...result, calls, target, content: await readFile(target, 'utf8'), files: await readdir(folder) }
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
}

test('names the release file for each machine', () => {
  assert.equal(assetFor('win32', 'x64'), ASSET)
  assert.equal(assetFor('darwin', 'arm64'), 'gh-projections-darwin-arm64')
  assert.equal(assetFor('linux', 'x64'), 'gh-projections-linux-amd64')
  assert.equal(assetFor('linux', 'ia32'), null)
  assert.equal(assetFor('freebsd', 'x64'), null)
})

test('offers an install or an update only when one is needed', () => {
  assert.equal(cliAction({ missing: true, outdated: false, latest: null }), 'install')
  assert.equal(cliAction({ missing: false, version: '0.9.0', outdated: true, latest: null }), 'update')
  assert.equal(cliAction({ missing: false, version: '0.11.0', outdated: false, latest: '0.12.0' }), 'update')
  assert.equal(cliAction({ missing: false, version: '0.12.0', outdated: false, latest: '0.12.0' }), null)
  assert.equal(cliAction({ missing: false, version: '0.12.0', outdated: false, latest: null }), null)
  assert.equal(cliAction({ missing: false, outdated: false, latest: '0.12.0' }), null, 'blocked from starting')
})

test('reads the newest version from the redirect, and refuses anything else', async () => {
  assert.equal(await latestVersion(github()), '0.12.0')
  await assert.rejects(latestVersion(async () => new Response('', { status: 200 })))
})

test('reads a digest only for the file it names', () => {
  assert.equal(digestFor(`${'A'.repeat(64)} *${ASSET}`, ASSET), 'a'.repeat(64))
  assert.equal(digestFor(`${'a'.repeat(64)}  another.exe`, ASSET), null)
})

test('accepts only signatures from the Projections repository', () => {
  assert.equal(isFromRepository(OURS), true)
  assert.equal(isFromRepository(signedBy('1')), false)
  assert.equal(isFromRepository('[]'), false)
  assert.equal(isFromRepository('not json'), false)
})

test('puts a verified release in place and leaves nothing else behind', async () => {
  const done = await attempt({})
  assert.equal(done.error, null)
  assert.equal(done.version, '0.12.0')
  assert.equal(done.content, 'new')
  assert.deepEqual(done.files, ['projections.exe'])
  const gh = done.calls[0]
  assert.equal(gh[0], 'gh')
  assert.equal(gh[gh.indexOf('--source-ref') + 1], 'refs/tags/v0.12.0')
  assert.match(gh[gh.indexOf('--cert-identity') + 1], /release-approval\.yml@refs\/tags\/v0\.12\.0$/)
})

test('starts the release only from where it is installed', async () => {
  const done = await attempt({})
  const started = done.calls.filter(([file]) => file !== 'gh')
  assert.deepEqual(started, [[done.target, '--version']])
})

test('leaves nothing behind when a first install will not start', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'change-lens-test-'))
  const target = join(folder, 'projections.exe')
  const run: Run = async (file) => {
    if (file === 'gh') return OURS
    throw new Error('spawn EPERM')
  }
  try {
    await assert.rejects(installCli({ target, asset: ASSET, run, get: github(), say: () => undefined }), /EPERM/)
    assert.deepEqual(await readdir(folder), [])
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})

test('installs into a folder that does not exist yet', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'change-lens-test-'))
  const target = join(folder, 'new', 'bin', 'projections.exe')
  const run: Run = async (file) => (file === 'gh' ? OURS : 'projections 0.12.0')
  try {
    await installCli({ target, asset: ASSET, run, get: github(), say: () => undefined })
    assert.equal(await readFile(target, 'utf8'), 'new')
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})

const refusals: [string, Parameters<typeof attempt>[0], RegExp][] = [
  ['a wrong checksum', { get: github(sha('tampered')) }, /checksum/],
  ['a signature gh refuses', { run: async () => { throw new Error('no matching attestation') } }, /signature could not be verified/],
  ['a signature from another repository', { run: async () => signedBy('1') }, /not signed by/],
  ['no gh to check it with', { run: async () => { throw new Error('spawn gh ENOENT') } }, /GitHub CLI/],
  ['a program that will not start', { run: async (file) => { if (file === 'gh') return OURS; throw new Error('spawn EPERM') } }, /EPERM/],
  ['a program of another version', { run: async (file) => (file === 'gh' ? OURS : 'projections 0.8.0') }, /0\.8\.0/]
]
for (const [what, options, message] of refusals)
  test(`keeps the old program given ${what}`, async () => {
    const done = await attempt(options)
    assert.match(done.error ?? '', message)
    assert.equal(done.content, 'old')
    assert.deepEqual(done.files, ['projections.exe'])
  })
