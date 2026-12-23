// What the plugin does to a projection definition it has just adopted.

/** What `dotnet` and NuGet read on Windows to find the SDK, its workloads and the package caches. */
export const WINDOWS_DOTNET_ENVIRONMENT = [
  'PROCESSOR_ARCHITECTURE',
  'ProgramFiles',
  'ProgramData',
  'APPDATA',
  'LOCALAPPDATA'
]

type Definition = { execution?: { environment?: unknown } } & Record<string, unknown>

/** The CLI runs an extractor with only the variables its definition names, and the names it
 *  proposes for .NET projections leave out where Windows keeps a person's own NuGet settings.
 *  Since 0.11 the CLI supplies the machine's folders itself, but points `APPDATA` at an empty one
 *  unless it is named. A repository without its own nuget.config then fails to render, with
 *  "Duplicate JSON object key" for nuget.org (seen on 0.11.0 and 0.12.0). Returns the definition
 *  with the missing names added, or null when it is not a .NET one or already has them. */
export function withWindowsDotnetEnvironment(definition: Definition): Definition | null {
  const names = definition.execution?.environment
  if (!Array.isArray(names) || !names.includes('DOTNET_ROOT')) return null
  const missing = WINDOWS_DOTNET_ENVIRONMENT.filter((name) => !names.includes(name))
  if (!missing.length) return null
  return { ...definition, execution: { ...definition.execution, environment: [...names, ...missing] } }
}

/** How a renderer draws, so the panel can say what a projection will look like before it is
 *  picked. Null when the definition names none; a renderer not known here is a graph, as all
 *  but these are. */
export function displayOf(renderer: unknown): 'graph' | 'table' | 'map' | null {
  if (typeof renderer !== 'string' || !renderer) return null
  if (renderer === 'api') return 'table'
  if (renderer === 'file-packing') return 'map'
  return 'graph'
}
