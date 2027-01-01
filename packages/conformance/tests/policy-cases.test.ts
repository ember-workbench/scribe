// The suite must find a server that ignores an answer of a policy hook (docs/protocol.md, "The
// policy hooks"). Each test here puts one fault in the fake server, and the named case must fail.
import { describe, expect, it } from 'vitest'
import { FakeCommandServer, FakeSearchProvider, conformanceApp } from '@scribe-ts/test-support'
import {
  BOOKS,
  BOOKS_SCHEMA,
  ConformanceError,
  commandCases,
  httpClient,
  searchEndpointCases,
  tokenCases,
} from '../src/index.ts'

type User = 'ada' | 'bob'

/** The request that the server answers now, and the store of the server. */
interface Now {
  /** The method and the path, for example `POST /undos`. */
  route: string
  server: FakeCommandServer
}

/** What a fault can replace: the policy hooks of the conformance app, and the HTTP answer. */
interface Hooks {
  command(now: Now, id: string, user: string, context: Record<string, string>): boolean | void
  history(user: string, scope: string): boolean | void
  search(user: string): boolean | void
  token(user: string, provider: string): boolean | void
  /** Replaces the HTTP answer of the server. */
  answer(now: Now, response: Response): Response
}

/** The conformance app. A hook of `fault` that gives a boolean replaces the answer of the app. */
function faultyServer(fault: Partial<Hooks>) {
  const app = conformanceApp()
  const { tokens, readsAllHistory } = app
  if (!tokens) throw new Error('The conformance app mints tokens.')
  const server: FakeCommandServer = new FakeCommandServer({
    ...app,
    commands: app.commands.map(command => ({
      ...command,
      allowed: (user, context) =>
        fault.command?.({ route, server }, command.id, user, context) ??
        (command.allowed ? command.allowed(user, context) : true),
    })),
    readsAllHistory: (user, scope) =>
      fault.history?.(user, scope) ?? readsAllHistory?.(user, scope) ?? false,
    search: {
      books: {
        provider: new FakeSearchProvider({ books: { schema: BOOKS_SCHEMA, docs: BOOKS } }),
        schema: BOOKS_SCHEMA,
        allowed: user => fault.search?.(user) ?? user !== 'bob',
      },
    },
    tokens: {
      ...tokens,
      allowed: (user, provider, index) =>
        fault.token?.(user, provider) ?? tokens.allowed?.(user, provider, index) ?? false,
    },
  })
  let route = ''
  return httpClient('http://fake/scribe', async request => {
    route = `${request.method} ${new URL(request.url).pathname.replace('/scribe', '')}`
    const response = await server.fetch(request)
    return fault.answer?.({ route, server }, response) ?? response
  })
}

/** The names of the cases that fail against a server with this fault. */
async function failures(fault: Partial<Hooks>): Promise<string[]> {
  const client = faultyServer(fault)
  const failed: string[] = []
  for (const { name, run } of [...commandCases(), ...searchEndpointCases(), ...tokenCases()]) {
    await client.request('POST', '/test/reset')
    try {
      await run(client)
    } catch (caught) {
      // Another error is a defect of the suite, not a finding about the server.
      if (!(caught instanceof ConformanceError)) throw caught
      failed.push(name)
    }
  }
  return failed
}

const CATALOG = 'GET /commands'
const OPTIONS = 'GET /commands/policy.none/options'
const RUN = 'POST /command-runs'
const UNDO = 'POST /undos'
const REDO = 'POST /redos'

/** The hook of `id` permits `user` on one route, whatever the app answers. */
const permits = (id: string, route: string, user: User, note?: string): Partial<Hooks> => ({
  command: (now, command, who, context) =>
    (command === id && now.route === route && who === user && context['note'] === note) ||
    undefined,
})

/** The hook of `note.delete` refuses `user` on one route, whatever the app answers. */
const refuses = (route: string, user: User, note: string): Partial<Hooks> => ({
  command: (now, command, who, context) =>
    command === 'note.delete' && now.route === route && who === user && context['note'] === note
      ? false
      : undefined,
})

/** The server answers 403 to Bob on one route, but it does the work before the answer. */
const worksFirst = (route: string, work: (server: FakeCommandServer) => void): Partial<Hooks> => ({
  command: (now, command, who) => {
    if (command === 'note.delete' && now.route === route && who === 'bob') work(now.server)
  },
})

const FAULTS: Record<string, [fault: string, hooks: Partial<Hooks>][]> = {
  'hides and refuses a command whose policy hook gives nothing': [
    ['lists the command for Ada', permits('policy.none', CATALOG, 'ada')],
    ['lists the command for Bob', permits('policy.none', CATALOG, 'bob')],
    ['gives its options to Ada', permits('policy.none', OPTIONS, 'ada')],
    ['gives its options to Bob', permits('policy.none', OPTIONS, 'bob')],
    ['runs it for Ada', permits('policy.none', RUN, 'ada')],
    ['runs it for Bob', permits('policy.none', RUN, 'bob')],
  ],
  'refuses a run when the policy hook gives nothing or false for its context': [
    ['takes nothing as a yes', permits('note.delete', RUN, 'bob', '1')],
    ['takes false as a yes', permits('note.delete', RUN, 'bob', '3')],
    [
      'deletes the note and then refuses',
      worksFirst(RUN, server => server.store.remove('note', '1')),
    ],
    [
      'answers 201 to a run that it refuses',
      {
        answer: ({ route }, response) =>
          route === RUN && response.status === 403 ? new Response('{}', { status: 201 }) : response,
      },
    ],
    ['refuses the note that the hook permits', refuses(RUN, 'bob', '2')],
  ],
  'refuses an undo and a redo when the policy hook gives nothing': [
    ['takes nothing as a yes for an undo', permits('note.delete', UNDO, 'bob', '1')],
    ['takes nothing as a yes for a redo', permits('note.delete', REDO, 'bob', '1')],
    [
      'does the undo and then refuses',
      worksFirst(UNDO, ({ store }) => store.put('note', { id: '1', title: 'Alpha', version: 2 })),
    ],
    [
      'does the redo and then refuses',
      worksFirst(REDO, server => server.store.remove('note', '1')),
    ],
  ],
  'takes only true from the hook of the history': [
    [
      'takes a text as a yes',
      { history: (user, scope) => (user === 'bob' && scope === 'text:1') || undefined },
    ],
    [
      'takes true as a no',
      { history: (user, scope) => (user === 'ada' && scope === 'text:1' ? false : undefined) },
    ],
  ],
  'refuses a search when the policy hook of the index gives nothing': [
    ['takes nothing as a yes', { search: () => true }],
  ],
  'refuses a token that the policy refuses': [
    ['takes false as a yes', { token: (_user, provider) => provider === 'algolia' || undefined }],
  ],
  'refuses a token when the policy hook gives nothing': [
    [
      'takes nothing as a yes',
      { token: (_user, provider) => provider === 'meilisearch' || undefined },
    ],
  ],
}

describe('the policy cases', () => {
  it('pass against a server that obeys each policy hook', async () => {
    expect(await failures({})).toEqual([])
  })

  describe.each(Object.entries(FAULTS))('"%s" fails', (name, faults) => {
    it.each(faults)('when the server %s', async (_fault, hooks) => {
      expect(await failures(hooks)).toContain(name)
    })
  })
})
