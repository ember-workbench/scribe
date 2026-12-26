// The requests and the checks that the cases of the command suite share.
import { ensure, ensureEqual } from './check'
import type { ConformanceClient, ConformanceResponse, Json } from './client'

/** The scope of each `note.*` write of the conformance app. */
export const SCOPE = 'notes:1'

/** Reads a value from JSON by a path of keys and indexes. Gives undefined if a step is missing. */
export function at(value: Json | undefined, ...path: (string | number)[]): Json | undefined {
  let current: Json | undefined = value
  for (const key of path) {
    if (current === null || current === undefined || typeof current !== 'object') return undefined
    current = Array.isArray(current) ? current[key as number] : current[key as string]
  }
  return current
}

export function list(value: Json | undefined): Json[] {
  return Array.isArray(value) ? value : []
}

export function ids(response: ConformanceResponse): string[] {
  return list(at(response.body, 'data')).map(item => String(at(item, 'id')))
}

export function expectStatus(response: ConformanceResponse, status: number, what: string): void {
  ensureEqual(
    response.status,
    status,
    `${what}: HTTP status (body ${JSON.stringify(response.body)})`,
  )
}

export function expectError(
  response: ConformanceResponse,
  status: number,
  code: string,
  what: string,
) {
  expectStatus(response, status, what)
  const errors = list(at(response.body, 'errors'))
  ensure(errors.length > 0, `${what}: the body has an errors list`)
  ensureEqual(at(errors[0], 'status'), String(status), `${what}: errors[0].status`)
  ensureEqual(at(errors[0], 'code'), code, `${what}: errors[0].code`)
  return errors
}

function runBody(
  command: string,
  args: Record<string, Json> = {},
  context?: Record<string, string>,
) {
  return {
    data: {
      type: 'command-runs',
      attributes: { command, arguments: args, ...(context ? { context } : {}) },
    },
  }
}

export const run = (
  client: ConformanceClient,
  command: string,
  args: Record<string, Json> = {},
  context?: Record<string, string>,
  init: { headers?: Record<string, string>; user?: 'ada' | 'bob' } = {},
) => client.request('POST', '/command-runs', { body: runBody(command, args, context), ...init })

export async function openOptions(client: ConformanceClient, q: string): Promise<string[]> {
  const response = await client.request(
    'GET',
    `/commands/note.open/options?filter[step]=note&filter[q]=${encodeURIComponent(q)}`,
  )
  expectStatus(response, 200, 'note.open options')
  return list(at(response.body, 'data')).map(item => String(at(item, 'attributes', 'label')))
}

export async function history(client: ConformanceClient): Promise<Json[]> {
  const response = await client.request('GET', `/history-entries?filter[scope]=${SCOPE}`)
  expectStatus(response, 200, 'history')
  return list(at(response.body, 'data'))
}

export async function titles(client: ConformanceClient): Promise<string[]> {
  return openOptions(client, '')
}

export const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
