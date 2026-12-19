import assert from 'node:assert/strict'
import { test } from 'node:test'
import { displayOf, WINDOWS_DOTNET_ENVIRONMENT, withWindowsDotnetEnvironment } from './definitions'

const dotnet = {
  id: 'nuget-dependencies',
  execution: { environment: ['HOME', 'USERPROFILE', 'DOTNET_ROOT', 'NUGET_PACKAGES'] },
  renderer: 'dependencies'
}

test('adds the Windows names to a .NET definition, after its own', () => {
  const patched = withWindowsDotnetEnvironment(dotnet)
  assert.deepEqual(patched, {
    id: 'nuget-dependencies',
    execution: {
      environment: ['HOME', 'USERPROFILE', 'DOTNET_ROOT', 'NUGET_PACKAGES', ...WINDOWS_DOTNET_ENVIRONMENT]
    },
    renderer: 'dependencies'
  })
  assert.equal(dotnet.execution.environment.length, 4, 'the input is left alone')
})

test('adds only what is missing, and nothing the second time', () => {
  const partly = { execution: { environment: ['DOTNET_ROOT', 'APPDATA'] } }
  const patched = withWindowsDotnetEnvironment(partly)
  assert.deepEqual(patched?.execution?.environment, [
    'DOTNET_ROOT', 'APPDATA', 'PROCESSOR_ARCHITECTURE', 'ProgramFiles', 'ProgramData', 'LOCALAPPDATA'
  ])
  assert.equal(withWindowsDotnetEnvironment(patched!), null)
})

test('leaves definitions that are not .NET ones alone', () => {
  assert.equal(withWindowsDotnetEnvironment({ id: 'github-actions-jobs-ci' }), null)
  assert.equal(withWindowsDotnetEnvironment({ execution: { environment: ['HOME'] } }), null)
  assert.equal(withWindowsDotnetEnvironment({ execution: {} }), null)
})

test('a renderer is a table, a map or a graph', () => {
  assert.equal(displayOf('api'), 'table')
  assert.equal(displayOf('file-packing'), 'map')
  assert.equal(displayOf('dependencies'), 'graph')
  assert.equal(displayOf('github-actions'), 'graph')
  assert.equal(displayOf(undefined), null)
})
