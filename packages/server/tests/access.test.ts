// The user of a run, and the policy hook of an undo and a redo.
import { describe, expect, it } from 'vitest'
import {
  Command,
  CommandRegistry,
  createServer,
  memoryStore,
  record,
  type Actor,
  type Context,
  type Row,
  type RunContext,
} from '../src/index.ts'
import { conformanceServer } from './conformance/app.ts'

const GROUP = '00000000-0000-4000-8000-000000000009'
const CLIENT = '00000000-0000-4000-8000-000000000010'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

type Body = {
  errors?: { code: string; title: string }[]
  data?: { id: string; attributes: Record<string, unknown> }
}
type Fetch = (request: Request) => Promise<Response>

/** The requests of one user. */
const as = (fetch: Fetch, user: string) => {
  const send = async (method: string, path: string, body?: unknown, headers = {}) => {
    const response = await fetch(
      new Request(`http://test/scribe${path}`, {
        method,
        headers: { 'x-test-user': user, ...headers },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    )
    return { status: response.status, body: (await response.json()) as Body }
  }
  return {
    run: (command: string, more: object = {}, headers = {}) =>
      send('POST', '/command-runs', { data: { attributes: { command, ...more } } }, headers),
    poll: (id: string) => send('GET', `/command-runs/${id}`),
    undo: (entry: string) => send('POST', '/undos', { data: { attributes: { entry } } }),
    redo: (entry: string) => send('POST', '/redos', { data: { attributes: { entry } } }),
  }
}

const people = (fetch: Fetch) => ({ ada: as(fetch, 'ada'), bob: as(fetch, 'bob') })
const idOf = (answer: { body: Body }) => answer.body.data?.id ?? ''

describe('GET /command-runs/{id}', () => {
  it('gives a run to its user, and answers 404 to each other user', async () => {
    const { ada, bob } = people(conformanceServer().fetch)
    const id = idOf(await ada.run('note.create', { arguments: { title: 'Delta' } }))
    expect((await ada.poll(id)).body.data?.attributes).toMatchObject({ result: { id: '4' } })
    expect(await bob.poll(id)).toEqual({
      status: 404,
      body: { errors: [{ status: '404', code: 'not-found', title: `Run ${id} does not exist` }] },
    })
  })

  it('moves a job on only for its user', async () => {
    const { ada, bob } = people(conformanceServer().fetch)
    const id = idOf(await ada.run('note.export'))
    for (let i = 0; i < 3; i++) expect((await bob.poll(id)).status).toBe(404)
    expect((await ada.poll(id)).body.data?.attributes).toMatchObject({ progress: 0.5 })
  })

  it('gives a run with no user to a request with no user', async () => {
    class Hello extends Command {
      static id = 'hello'
      static title = 'Hello'
      run() {
        return 'hello'
      }
    }
    const server = createServer({
      commands: new CommandRegistry([Hello]),
      store: memoryStore(),
      user: request => {
        const id = request.headers.get('x-test-user')
        return id ? { id } : null
      },
    })
    const nobody = as(server.fetch, '')
    const id = idOf(await nobody.run('hello'))
    expect((await nobody.poll(id)).status).toBe(200)
    expect((await as(server.fetch, 'ada').poll(id)).status).toBe(404)
  })

  it('has a new UUID as the id of each run', async () => {
    const { ada } = people(conformanceServer().fetch)
    const ids = [idOf(await ada.run('nav.home')), idOf(await ada.run('nav.home'))]
    for (const id of ids) expect(id).toMatch(UUID)
    expect(new Set(ids).size).toBe(2)
  })
})

/**
 * A host with one note for each user. A user can rename the own note, and no other note. `userOf`
 * makes the user object of a request from the name.
 */
function host(userOf: (name: string) => unknown = id => ({ id })) {
  const names = new Map<Actor | null, string>()
  const rows = new Map<string, Row>(
    ['ada', 'bob'].map(id => [id, { id, title: 'Start', version: 1 }]),
  )
  const seen: [string | undefined, Context][] = []
  const save = (id: string, title: string) => {
    const before = rows.get(id) as Row
    const after = { ...before, title, version: before.version + 1 }
    rows.set(id, after)
    record('note', before, after)
  }
  class Rename extends Command {
    static id = 'note.rename'
    static title = 'Rename'
    static needs = ['note'] as const
    allowed(user: Actor | null, context: Context) {
      const name = names.get(user)
      seen.push([name, context])
      return !context['note'] || context['note'] === name
    }
    run({ context }: RunContext<typeof Rename>) {
      save(context.note, 'Renamed')
    }
  }
  const server = createServer({
    commands: new CommandRegistry([Rename]),
    store: memoryStore(),
    scope: () => 'notes:1',
    // These tests are on the policy hook of the command, so each user reads the history.
    readsAllHistory: () => true,
    user: request => {
      const name = request.headers.get('x-test-user') ?? ''
      const user = userOf(name) as Actor
      names.set(user, name)
      return user
    },
    reverters: {
      note: {
        find: id => rows.get(id) ?? null,
        put: row => void rows.set(row.id, row),
        remove: id => void rows.delete(id),
      },
    },
  })
  /** A write of a host route, with the command of `X-Command`. */
  const write = (command: string) =>
    server.logged(
      new Request('http://test/notes/ada', {
        method: 'PATCH',
        headers: {
          'x-test-user': 'ada',
          'x-command': `${command}; scope=notes:1`,
          'x-command-client-id': CLIENT,
        },
      }),
      () => {
        save('ada', 'Written')
        return new Response('Written')
      },
    )
  const history = async () => {
    const url = 'http://test/scribe/history-entries?filter[scope]=notes:1'
    const response = await server.fetch(new Request(url, { headers: { 'x-test-user': 'ada' } }))
    const body = (await response.json()) as { data: { attributes: { actor: Actor | null } }[] }
    return body.data
  }
  return { ...people(server.fetch), rows, seen, write, history }
}

describe('the policy hook of an undo and a redo', () => {
  it('refuses a user that may not run the command, and changes nothing', async () => {
    const { ada, bob } = people(conformanceServer().fetch)
    await ada.run('admin.purge')
    const forbidden = { status: 403, body: { errors: [{ code: 'forbidden' }] } }
    expect(await bob.undo('notes:1/1')).toMatchObject(forbidden)
    expect((await ada.undo('notes:1/1')).status).toBe(201)
    expect(await bob.redo('notes:1/1')).toMatchObject(forbidden)
    expect((await ada.redo('notes:1/1')).status).toBe(201)
  })

  it('checks each command of a group', async () => {
    const { ada, bob } = people(conformanceServer().fetch)
    const headers = { 'x-command-group': GROUP }
    await ada.run('admin.purge', {}, headers)
    await ada.run('note.create', { arguments: { title: 'Delta' } }, headers)
    expect((await bob.undo(GROUP)).status).toBe(403)
    expect((await ada.undo(GROUP)).status).toBe(201)
  })

  it('answers 404 for an entry that does not exist', async () => {
    const { bob } = people(conformanceServer().fetch)
    expect((await bob.undo('notes:1/1')).status).toBe(404)
  })

  it('gives the context of the run of another user to the hook', async () => {
    const { ada, bob, rows, seen } = host()
    await ada.run('note.rename', { context: { note: 'ada' } }, { 'x-command-client-id': CLIENT })
    seen.length = 0
    expect((await bob.undo('notes:1/1')).status).toBe(403)
    expect(seen).toEqual([['bob', { note: 'ada' }]])
    expect(rows.get('ada')).toMatchObject({ title: 'Renamed', version: 2 })
  })

  it('gives an empty context to the hook for an own run', async () => {
    const { ada, rows, seen } = host()
    await ada.run('note.rename', { context: { note: 'ada' } }, { 'x-command-client-id': CLIENT })
    seen.length = 0
    expect((await ada.undo('notes:1/1')).status).toBe(201)
    expect(seen).toEqual([['ada', {}]])
    expect(rows.get('ada')).toMatchObject({ title: 'Start', version: 3 })
  })

  it('gives an empty context for a run with no client id, and for a write of a host route', async () => {
    const plain = host()
    await plain.ada.run('note.rename', { context: { note: 'ada' } })
    const wrapped = host()
    await wrapped.write('note.rename')
    for (const { bob, seen } of [plain, wrapped]) {
      seen.length = 0
      await bob.undo('notes:1/1')
      expect(seen).toEqual([['bob', {}]])
    }
  })

  it('has no hook for a command that is not in the registry', async () => {
    const { ada, seen, write } = host()
    await write('note.local')
    expect((await ada.undo('notes:1/1')).status).toBe(201)
    expect(seen).toEqual([])
  })
})

/** The forms of one user id that a host with no type check can give, one for each request. */
const FORMS: [name: string, ids: (() => unknown)[]][] = [
  ['a number, then the same number as text', [() => 1, () => '1']],
  ['a new object with `toString` for each request', [() => ({ toString: () => '1' })]],
  ['a bigint', [() => 1n]],
]

/** A server with one note. The header `x-test-user` with `me` gives the next form of the id. */
function formsHost(ids: (() => unknown)[]) {
  const rows = new Map<string, Row>([['7', { id: '7', title: 'Start', version: 1 }]])
  const seen: Context[] = []
  class Rename extends Command {
    static id = 'note.rename'
    static title = 'Rename'
    static needs = ['note'] as const
    allowed(_user: Actor | null, context: Context) {
      seen.push(context)
      return true
    }
    run({ context }: RunContext<typeof Rename>) {
      const before = rows.get(context.note) as Row
      const after = { ...before, title: 'Renamed', version: before.version + 1 }
      rows.set(context.note, after)
      record('note', before, after)
    }
  }
  const store = memoryStore()
  /** The user part of the key of each reply that the server keeps or looks for. */
  const keys: unknown[] = []
  let request = 0
  const server = createServer({
    commands: new CommandRegistry([Rename]),
    store: {
      ...store,
      replay(actor, clientId) {
        keys.push(actor)
        return store.replay(actor, clientId)
      },
      async open() {
        const tx = await store.open()
        return {
          ...tx,
          saveReplay(actor, clientId, replay) {
            keys.push(actor)
            return tx.saveReplay(actor, clientId, replay)
          },
        }
      },
    },
    scope: () => 'notes:1',
    readsAllHistory: () => true,
    user: ({ headers }) => {
      const name = headers.get('x-test-user')
      const id = name === 'me' ? ids[request++ % ids.length]?.() : name
      return { id, name } as Actor
    },
    reverters: {
      note: {
        find: id => rows.get(id) ?? null,
        put: row => void rows.set(row.id, row),
        remove: id => void rows.delete(id),
      },
    },
  })
  const start = () =>
    me.run('note.rename', { context: { note: '7' } }, { 'x-command-client-id': CLIENT })
  const me = as(server.fetch, 'me')
  return { me, other: as(server.fetch, 'other'), start, keys, seen }
}

describe.each(FORMS)('a user id that is %s', (_name, ids) => {
  it('gives a run to its user, and to no other user', async () => {
    const { me, other, start } = formsHost(ids)
    const id = idOf(await start())
    expect((await me.poll(id)).status).toBe(200)
    expect((await me.poll(id)).status).toBe(200)
    expect((await other.poll(id)).status).toBe(404)
  })

  it('is text in the log and in the key of a retry', async () => {
    const { me, start, keys } = formsHost(ids)
    const first = await start()
    expect((await start()).body).toEqual(first.body)
    expect(new Set(keys)).toEqual(new Set(['1']))
    const entry = (await me.undo('notes:1/1')).body.data
    expect(entry?.attributes['actor']).toEqual({ id: '1', name: 'me' })
  })

  it('gives the hook of an undo the context of a run only for another user', async () => {
    const { me, other, start, seen } = formsHost(ids)
    await start()
    seen.length = 0
    expect((await me.undo('notes:1/1')).status).toBe(201)
    expect((await other.redo('notes:1/1')).status).toBe(201)
    expect(seen).toEqual([{}, { note: '7' }])
  })
})

/** The number of requests until now, so that a host can give a new form for each request. */
let count = 0

class Account {
  constructor(readonly email: string) {}
  get id() {
    return this.email.slice(0, 3)
  }
}

class Profile {
  readonly #secret = 'hidden'
  constructor(
    readonly id: string,
    readonly email: string,
  ) {}
  toJSON() {
    return { email: this.email, hidden: this.#secret.length > 0 }
  }
}

/** The user objects that a host can give for a name, and the id of Ada in the log. */
const USERS: [name: string, userOf: (name: string) => unknown, ada: string][] = [
  ['an object', user => ({ id: { org: 1, user } }), '{"org":1,"user":"ada"}'],
  [
    'an object with the keys in a different order for each request',
    user => ({ id: count++ % 2 ? { org: 1, user } : { user, org: 1 } }),
    '{"org":1,"user":"ada"}',
  ],
  ['a list with an object', user => ({ id: [{ user }] }), '[{"user":"ada"}]'],
  [
    'an object with no prototype',
    user => ({ id: Object.assign(Object.create(null), { user }) as unknown }),
    '{"user":"ada"}',
  ],
  ['a getter of a class', name => new Account(`${name}@example.com`), 'ada'],
  ['a field that `toJSON` leaves out', name => new Profile(name, `${name}@example.com`), 'ada'],
]

describe.each(USERS)('two users whose id is %s', (_name, userOf, adaId) => {
  const headers = { 'x-command-client-id': CLIENT }
  const rename = (note: string) => ['note.rename', { context: { note } }, headers] as const

  it('gives a run only to its user', async () => {
    const { ada, bob } = host(userOf)
    const id = idOf(await ada.run(...rename('ada')))
    expect((await ada.poll(id)).status).toBe(200)
    expect((await ada.poll(id)).status).toBe(200)
    expect((await bob.poll(id)).status).toBe(404)
  })

  it('keeps one answer for each user for the same client id', async () => {
    const { ada, bob, rows } = host(userOf)
    const first = await ada.run(...rename('ada'))
    const other = await bob.run(...rename('bob'))
    expect(other.status).toBe(201)
    expect(idOf(other)).not.toBe(idOf(first))
    expect((await ada.run(...rename('ada'))).body).toEqual(first.body)
    expect([...rows.values()].map(row => row.version)).toEqual([2, 2])
  })

  it('refuses the undo of the entry of the other user', async () => {
    const { ada, bob, rows, seen } = host(userOf)
    await ada.run(...rename('ada'))
    seen.length = 0
    expect((await bob.undo('notes:1/1')).status).toBe(403)
    expect(rows.get('ada')).toMatchObject({ title: 'Renamed', version: 2 })
    expect((await ada.undo('notes:1/1')).status).toBe(201)
    expect(seen).toEqual([
      ['bob', { note: 'ada' }],
      ['ada', {}],
    ])
  })

  it('has the id in the history and in the error of a stale record', async () => {
    const { ada, history, rows } = host(userOf)
    await ada.run(...rename('ada'))
    const [entry] = await history()
    expect(entry?.attributes.actor).toMatchObject({ id: adaId })
    rows.set('ada', { id: 'ada', title: 'Later', version: 3 })
    expect((await ada.undo('notes:1/1')).body.errors).toMatchObject([
      { code: 'stale', meta: { actor: { id: adaId } } },
    ])
  })
})

it('refuses a user whose id has no text, and writes nothing', async () => {
  const { ada, rows } = host(name => ({ id: new Map([['user', name]]) }))
  expect((await ada.run('note.rename', { context: { note: 'ada' } })).status).toBe(500)
  expect(rows.get('ada')).toMatchObject({ title: 'Start', version: 1 })
})
