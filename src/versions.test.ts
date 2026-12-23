import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isOlder, MINIMUM_CLI } from './versions'

test('compares versions by number, not by text', () => {
  assert.equal(isOlder('0.9.0', '0.11.0'), true)
  assert.equal(isOlder('0.11.0', '0.9.0'), false)
  assert.equal(isOlder('0.11.0', 'v0.11.1'), true)
  assert.equal(isOlder('1.0.0', '0.12.0'), false)
  assert.equal(isOlder(MINIMUM_CLI, MINIMUM_CLI), false)
})

test('a prerelease comes before its release', () => {
  assert.equal(isOlder('0.12.0-rc.1', '0.12.0'), true)
  assert.equal(isOlder('0.12.0', '0.12.0-rc.1'), false)
})

test('says nothing about what is not a version', () => {
  assert.equal(isOlder('dev', '0.11.0'), false)
  assert.equal(isOlder('0.11.0', ''), false)
})
