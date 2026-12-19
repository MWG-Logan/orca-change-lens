import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkRef, refChoices, shortRef } from './refs'

const HEAD = 'a'.repeat(40)
const line = (ref: string, object: string, peeled = '', date = '2026-12-01') => [ref, object, peeled, date].join('\t')

test('splits branches from tags and drops the ones on HEAD', () => {
  const listed = refChoices(
    [
      line('refs/heads/feature', HEAD),
      line('refs/remotes/origin/HEAD', 'b'.repeat(40)),
      line('refs/remotes/origin/main', 'b'.repeat(40)),
      line('refs/tags/v2', 'c'.repeat(40), HEAD),
      line('refs/tags/v1', 'd'.repeat(40), 'e'.repeat(40), '2026-11-01'),
      ''
    ].join('\n'),
    HEAD
  )
  assert.deepEqual(listed.branches, [{ ref: 'refs/remotes/origin/main', name: 'origin/main', date: '2026-12-01' }])
  assert.deepEqual(listed.tags, [{ ref: 'refs/tags/v1', name: 'v1', date: '2026-11-01' }])
})

test('keeps only the newest few of each', () => {
  const many = Array.from({ length: 20 }, (_, index) => [
    line(`refs/heads/b${index}`, String(index).padStart(40, '0')),
    line(`refs/tags/t${index}`, String(index).padStart(40, '1'))
  ]).flat()
  const listed = refChoices(many.join('\n'), HEAD)
  assert.equal(listed.branches.length, 8)
  assert.equal(listed.tags.length, 6)
  assert.equal(listed.branches[0]?.name, 'b0')
})

test('a typed ref is trimmed, and refused when it could read as an option', () => {
  assert.equal(checkRef('  HEAD~3 '), 'HEAD~3')
  assert.equal(checkRef('refs/tags/v1.0'), 'refs/tags/v1.0')
  for (const bad of ['', '   ', '--output=x', '-n', 'a b', 'a\nb', 7, null, 'x'.repeat(201)])
    assert.throws(() => checkRef(bad), /not a ref/)
})

test('short names drop the refs prefix only', () => {
  assert.equal(shortRef('refs/remotes/origin/main'), 'origin/main')
  assert.equal(shortRef('HEAD~1'), 'HEAD~1')
})
