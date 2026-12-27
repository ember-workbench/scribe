// Who reads which rows of the log (ADR 0019): the history, an undo, a redo and the `stale` error.
import { describe, expect, it } from 'vitest'
import {
  Command,
  CommandRegistry,
  StaleError,
  createServer,
  memoryStore,
  record,
  type Actor,
  type CommandStore,
  type Context,
  type Row,
  type RunContext,
  type ScribeServerConfig,
} from '../src/index.ts'

type Entry = {
  id: string
  attributes: {
    actor: Actor | null
    undoable: boolean
    changes: { objectId: string }[]
  }
}
type Body = { errors?: { code: string; meta?: unknown }[]; data?: unknown }

const GROUP = '00000000-0000-4000-8000-000000000009'
const HIDDEN = { actor: null, seq: null }

/** A host with the notes `1` and `2`. The header `x-user` gives the user, or no user. */
function host(more: Partial<ScribeServerConfig> = {}) {
  const rows = new Map<string, Row>(['1', '2'].map(id => [id, { id, title: 'Start', version: 1 }]))
  const asked: Context[] = []
  const save = (id: string) => {
    const before = rows.get(id) as Row
    const after = { ...before, title: 'New', version: before.version + 1 }
    rows.set(id, after)
    record('note', before, after)
  }
  class Rename extends Command {
    static id = 'note.rename'
    static title = 'Rename'
    static needs = ['note'] as const
    allowed(_user: Actor | null, context: Context) {
      asked.push(context)
      return true
    }
    run({ context, checkVersion }: RunContext<typeof Rename>) {
      checkVersion('note', rows.get(context.note) as Row)
      save(context.note)
    }
  }
  const server = createServer({
    commands: new CommandRegistry([Rename]),
    store: memoryStore(),
    user: ({ headers }) => {
      const id = headers.get('x-user')
      return id === null ? null : { id }
    },
    scope: () => 'notes:1',
    reverters: {
      note: {
        find: id => rows.get(id) ?? null,
        put: row => void rows.set(row.id, row),
        remove: id => void rows.delete(id),
      },
    },
    ...more,
  })
  const as = (user: string | null) => {
    const own: Record<string, string> = user === null ? {} : { 'x-user': user }
    const send = async (method: string, path: string, body?: unknown, headers = {}) => {
      const response = await server.fetch(
        new Request(`http://test/scribe${path}`, {
          method,
          headers: { ...own, ...headers },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        }),
      )
      return { status: response.status, body: (await response.json()) as Body }
    }
    return {
      rename: (note: string, headers = {}) =>
        send(
          'POST',
          '/command-runs',
          { data: { attributes: { command: 'note.rename', context: { note } } } },
          headers,
        ),
      history: async (scope = 'notes:1', page = '') => {
        const answer = await send('GET', `/history-entries?filter[scope]=${scope}${page}`)
        return { ...answer, entries: (answer.body.data ?? []) as Entry[] }
      },
      undo: (entry: string) => send('POST', '/undos', { data: { attributes: { entry } } }),
    }
  }
  return { server, rows, asked, as, ada: as('ada'), bob: as('bob') }
}

const actors = (entries: Entry[]) => entries.map(entry => entry.attributes.actor?.id)

describe('a host with no readsAllHistory hook', () => {
  it('gives each user only the own entries', async () => {
    const { ada, bob } = host()
    await ada.rename('1')
    await bob.rename('2')
    expect(actors((await ada.history()).entries)).toEqual(['ada'])
    expect(actors((await bob.history()).entries)).toEqual(['bob'])
  })

  it('lets a user undo only the own entries, and asks no command for the others', async () => {
    const { ada, bob, rows, asked } = host()
    await ada.rename('1')
    asked.length = 0
    expect(await bob.undo('notes:1/1')).toMatchObject({
      status: 403,
      body: { errors: [{ code: 'forbidden' }] },
    })
    expect(asked).toEqual([])
    expect(rows.get('1')).toMatchObject({ title: 'New', version: 2 })
    expect((await ada.undo('notes:1/1')).status).toBe(201)
  })

  it('gives a request with no user no entry, also not one of a request with no user', async () => {
    const { as, ada } = host()
    const nobody = as(null)
    await nobody.rename('1')
    await ada.rename('2')
    expect(await nobody.history()).toMatchObject({ status: 200, entries: [] })
    expect((await nobody.undo('notes:1/1')).status).toBe(403)
    const stale = await nobody.rename('1', { 'if-match': '1' })
    expect(stale.body.errors).toMatchObject([{ meta: { ...HIDDEN, version: 2 } }])
  })
})

describe('the readsAllHistory hook', () => {
  it('gets the user and the scope, one time for each scope of a request', async () => {
    const calls: [string | undefined, string][] = []
    const { ada, bob } = host({
      readsAllHistory(user, scope) {
        calls.push([user?.id, scope])
        return true
      },
    })
    for (const scope of ['notes:1', 'notes:2'])
      await ada.rename('1', {
        'x-command': `note.rename; scope=${scope}`,
        'x-command-group': GROUP,
      })
    await ada.rename('2')
    calls.length = 0
    expect(actors((await bob.history()).entries)).toEqual(['ada', 'ada'])
    expect(calls).toEqual([
      ['bob', 'notes:1'],
      ['bob', 'notes:2'],
    ])
  })

  it('can give a promise', async () => {
    const { ada, bob } = host({ readsAllHistory: async user => user?.id === 'bob' })
    await ada.rename('1')
    await bob.rename('2')
    expect(actors((await bob.history()).entries)).toEqual(['bob', 'ada'])
    expect(actors((await ada.history()).entries)).toEqual(['ada'])
  })

  it.each([
    ['a text', 'no'],
    ['a number', 1],
    ['an object', {}],
    ['undefined', undefined],
  ])('permits nothing with %s: only true does', async (_name, answer) => {
    const { ada, bob } = host({ readsAllHistory: () => answer as boolean })
    await ada.rename('1')
    expect((await bob.history()).entries).toEqual([])
    expect((await bob.undo('notes:1/1')).status).toBe(403)
  })

  it('gives no entry when it throws', async () => {
    const { ada, bob, rows } = host({
      readsAllHistory() {
        throw new Error('no answer')
      },
    })
    await ada.rename('1')
    const { status, body } = await bob.history()
    expect({ status, data: body.data }).toEqual({ status: 500, data: undefined })
    expect((await bob.undo('notes:1/1')).status).toBe(500)
    expect(rows.get('1')).toMatchObject({ version: 2 })
  })

  it('does not run before the check of filter[scope]', async () => {
    let calls = 0
    const { bob } = host({ readsAllHistory: () => ++calls > 0 })
    expect((await bob.history('')).status).toBe(422)
    expect(calls).toBe(0)
  })
})

describe('a store that a host wrote for 1.x', () => {
  /** `historyPage` with no filter on the user, and `lastWrite` with no scope. */
  function oldStore(): CommandStore {
    const store = memoryStore()
    return {
      ...store,
      historyPage: (scope, offset, size) => store.historyPage(scope, offset, size),
      async lastWrite(model, objectId) {
        const last = await store.lastWrite(model, objectId)
        return last && { actor: last.actor, seq: last.seq }
      },
    }
  }

  it('gives no entry of another user', async () => {
    const { ada, bob } = host({ store: oldStore() })
    await ada.rename('1')
    await bob.rename('2')
    expect(actors((await bob.history()).entries)).toEqual(['bob'])
  })

  it('names the writer of a stale record only to the writer', async () => {
    const { ada, bob } = host({ store: oldStore(), readsAllHistory: () => true })
    await ada.rename('1')
    const meta = async (user: typeof ada) =>
      (await user.rename('1', { 'if-match': '1' })).body.errors?.[0]?.meta
    expect(await meta(bob)).toEqual({ ...HIDDEN, version: 2 })
    expect(await meta(ada)).toEqual({ actor: { id: 'ada' }, seq: 1, version: 2 })
  })
})

describe('the stale error of a host route', () => {
  const stale = async (response: Response) =>
    ((await response.json()) as Body).errors?.[0]?.meta as { actor: Actor | null }
  const patch = (user: string) =>
    new Request('http://test/notes/1', {
      method: 'PATCH',
      headers: { 'x-user': user, 'x-command': 'note.rename; scope=notes:1' },
    })
  const caught = new StaleError('note', '1', 2)
  const refuse = () => {
    throw caught
  }

  it('names the writer only to a user that may read the write', async () => {
    const { server, ada } = host({ readsAllHistory: user => user?.id === 'carol' })
    await ada.rename('1')
    for (const user of ['ada', 'carol'])
      expect(await stale(await server.logged(patch(user), refuse))).toEqual({
        actor: { id: 'ada' },
        seq: 1,
        version: 2,
      })
    expect(await stale(await server.logged(patch('bob'), refuse))).toEqual({
      ...HIDDEN,
      version: 2,
    })
  })

  it('asks for the user one time, because the body of a request is for one reader', async () => {
    const { server, ada } = host({
      user: async request =>
        request.method === 'PATCH' ? ((await request.json()) as Actor) : { id: 'ada' },
    })
    await ada.rename('1')
    const request = new Request('http://test/notes/1', {
      method: 'PATCH',
      headers: { 'x-command': 'note.rename; scope=notes:1' },
      body: JSON.stringify({ id: 'ada' }),
    })
    const response = await server.logged(request, refuse)
    expect(response.status).toBe(409)
    expect(await stale(response)).toEqual({ actor: { id: 'ada' }, seq: 1, version: 2 })
  })

  it('names no writer when the app gives no request', async () => {
    const { server, ada } = host()
    await ada.rename('1')
    expect(await stale(await server.toResponse(caught))).toEqual({ ...HIDDEN, version: 2 })
    expect((await stale(await server.toResponse(caught, patch('ada')))).actor).toEqual({
      id: 'ada',
    })
  })
})
