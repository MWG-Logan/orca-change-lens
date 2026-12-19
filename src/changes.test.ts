import assert from 'node:assert/strict'
import { test } from 'node:test'
import { changeItems, countsOf, ownerOf, type Comparison } from './changes'

const PLAYWRIGHT = 'nuget-library:E2E%2FE2E.csproj:net10.0:microsoft.playwright'
const document: Comparison = {
  before: {
    extraction: {
      entities: [
        { id: PLAYWRIGHT, kind: 'package', label: 'Microsoft.Playwright', data: { version: '1.63.0', target: 'net10.0' } },
        { id: 'api:Shared:T:Old', kind: 'type', label: 'Old', evidence: [{ source: 'Shared/Old.cs' }] }
      ]
    }
  },
  after: {
    extraction: {
      entities: [
        { id: PLAYWRIGHT, kind: 'package', label: 'Microsoft.Playwright', data: { version: '1.65.1', target: 'net10.0' } },
        { id: 'api:Shared:F:Max', kind: 'field', label: 'Max', data: { signature: 'public const int Max = 10' } }
      ]
    }
  },
  comparison: {
    changes: [
      { id: 'api:Shared:T:Old', status: 'removed', collection: 'entities', before: ['api:Shared:T:Old'], after: [] },
      { id: 'api:Shared:F:Max', status: 'added', collection: 'entities', before: [], after: ['api:Shared:F:Max'] },
      { id: PLAYWRIGHT, status: 'modified', collection: 'entities', before: [PLAYWRIGHT], after: [PLAYWRIGHT] },
      { id: 'contains:a:b', status: 'added', collection: 'relationships' }
    ]
  }
}

test('counts entities by status and relationships apart', () => {
  assert.deepEqual(countsOf(document), { added: 1, removed: 1, modified: 1, links: 1 })
  assert.equal(countsOf({}), null)
  assert.equal(countsOf(null), null)
})

test('names the owning project from an id, when it has one', () => {
  assert.equal(ownerOf(PLAYWRIGHT), 'E2E')
  assert.equal(ownerOf('nuget-library:src%5CApi%5CApi.fsproj:net10.0:x'), 'Api')
  assert.equal(ownerOf('api:Shared:T:Old'), '')
  assert.equal(ownerOf('bad%escape:thing'), '')
})

test('lists changed entities: changed, added, removed', () => {
  const { total, items } = changeItems(document, 10)
  assert.equal(total, 3)
  assert.deepEqual(items, [
    { status: 'modified', kind: 'package', label: 'Microsoft.Playwright', detail: '1.63.0 → 1.65.1', where: 'E2E · net10.0' },
    { status: 'added', kind: 'field', label: 'Max', detail: 'public const int Max = 10', where: '' },
    { status: 'removed', kind: 'type', label: 'Old', detail: '', where: 'Shared/Old.cs' }
  ])
})

test('caps the list but reports the full total', () => {
  const { total, items } = changeItems(document, 1)
  assert.equal(total, 3)
  assert.equal(items.length, 1)
  assert.equal(items[0].status, 'modified')
})
