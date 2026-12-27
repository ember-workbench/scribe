// `pnpm conformance`: each case of the command suite against each server of `servers.d/`.
//
// An entry of kind `in-process` is the fake server. An entry of kind `http` is a real server:
// the suite runs `start` in `cwd` (relative to the repo root), waits until `GET <url>/commands`
// answers, runs the cases, and stops the process. `servers.d/README.md` has the fields.
import { spawn, type ChildProcess } from 'node:child_process'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest'
import type { Feature } from '@scribe-ts/core'
import { FakeCommandServer, FakeSearchProvider, conformanceApp } from '@scribe-ts/test-support'
import {
  BOOKS,
  BOOKS_SCHEMA,
  commandCases,
  endpointProvider,
  httpClient,
  searchCases,
  searchEndpointCases,
  tokenCases,
} from '../src/index.ts'
import type { ConformanceClient } from '../src/index.ts'

interface ServerEntry {
  name: string
  kind: 'in-process' | 'http'
  url?: string
  start?: string
  cwd?: string
  env?: Record<string, string>
  /** Seconds to wait for the first answer. The default is 60. */
  timeout?: number
  /** Environment variables that must be set, or the suite skips the server. */
  requires?: string[]
  search?: { features: Feature[] }
  tokens?: boolean
}

const root = join(import.meta.dirname, '../../..')
const folder = join(import.meta.dirname, '../servers.d')
const servers = readdirSync(folder)
  .filter(file => file.endsWith('.json'))
  .sort()
  .map(file => JSON.parse(readFileSync(join(folder, file), 'utf8')) as ServerEntry)
  .filter(server => (server.requires ?? []).every(name => process.env[name]))

/** The fake server with the search and token parts of the conformance app. */
function fakeServer(): FakeCommandServer {
  return new FakeCommandServer({
    ...conformanceApp(),
    search: {
      books: {
        provider: new FakeSearchProvider({ books: { schema: BOOKS_SCHEMA, docs: BOOKS } }),
        schema: BOOKS_SCHEMA,
        // For Bob, the hook gives nothing. The type of a hook is a boolean.
        allowed: user => (user === 'bob' ? undefined : true) as boolean,
      },
    },
  })
}

async function waitFor(url: string, seconds: number, process: ChildProcess, log: () => string) {
  const end = Date.now() + seconds * 1000
  while (Date.now() < end) {
    if (process.exitCode !== null)
      throw new Error(`the server stopped (${process.exitCode}):\n${log()}`)
    try {
      const response = await fetch(`${url}/commands`)
      if (response.status < 500) return
    } catch {
      // Not listening yet.
    }
    await new Promise(resolve => setTimeout(resolve, 250))
  }
  throw new Error(`no answer from ${url} after ${seconds}s:\n${log()}`)
}

for (const server of servers) {
  describe(`command suite: ${server.name}`, () => {
    let client: ConformanceClient
    let child: ChildProcess | undefined

    beforeAll(
      async () => {
        if (server.kind === 'in-process') {
          const fake = fakeServer()
          client = httpClient('http://fake/scribe', request => fake.fetch(request))
          return
        }
        if (!server.url) throw new Error(`servers.d: ${server.name} has no url`)
        if (server.start) {
          let output = ''
          child = spawn(server.start, {
            cwd: join(root, server.cwd ?? '.'),
            env: { ...process.env, ...server.env },
            shell: true,
            detached: true,
          })
          child.stdout?.on('data', chunk => (output += String(chunk)))
          child.stderr?.on('data', chunk => (output += String(chunk)))
          await waitFor(server.url, server.timeout ?? 60, child, () => output.slice(-4000))
        }
        client = httpClient(server.url)
      },
      ((server.timeout ?? 60) + 5) * 1000,
    )

    afterAll(() => {
      // The shell and the server are one process group, so one signal stops both.
      if (child?.pid) process.kill(-child.pid, 'SIGTERM')
    })

    beforeEach(async () => {
      const reset = await client.request('POST', '/test/reset')
      if (reset.status >= 300)
        throw new Error(`${server.name}: POST /test/reset gave ${reset.status}`)
    })

    for (const testCase of commandCases()) it(testCase.name, () => testCase.run(client))

    const search = server.search
    if (search) {
      describe('search endpoint', () => {
        for (const testCase of searchEndpointCases()) it(testCase.name, () => testCase.run(client))
        for (const testCase of searchCases()) {
          // A case for a feature that the server does not have is not a test of that server.
          if (testCase.requires.every(feature => search.features.includes(feature)))
            it(testCase.name, () => testCase.run(endpointProvider(client, search.features)))
        }
      })
    }

    if (server.tokens) {
      describe('search tokens', () => {
        for (const testCase of tokenCases()) it(testCase.name, () => testCase.run(client))
      })
    }
  })
}
