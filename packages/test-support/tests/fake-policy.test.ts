// The answers of the policy hooks of the fake command server (docs/protocol.md, "The policy hooks").
import { describe, expect, it } from 'vitest'
import { FakeCommandServer, FakeSearchProvider } from '../src/index.ts'

const schema = { searchable: ['title'] }

/** A fake server whose hooks give `answer` to Bob and `true` to Ada. `undefined`: no hooks. */
function host(answer?: () => unknown) {
  // The type of a hook is a boolean. An app with no type check can give any value.
  const hook = answer
    ? { allowed: (user: string) => (user === 'ada' ? true : answer()) as boolean }
    : {}
  const fake = new FakeCommandServer({
    testRoutes: true,
    readsAllHistory: () => true,
    scopeOf: () => 'notes:1',
    commands: [
      {
        id: 'note.create',
        title: 'Create a note',
        run: ({ store }) => void store.create('note', { id: store.nextId('note') }),
        ...hook,
      },
    ],
    search: {
      notes: {
        provider: new FakeSearchProvider({ notes: { schema, docs: [] } }),
        schema,
        ...hook,
      },
    },
    tokens: {
      keys: { typesense: 'key' },
      indexes: ['notes'],
      filter: user => ({ field: 'owner', op: 'eq', value: user }),
      ...hook,
    },
  })
  const send = async (user: string, method: string, path: string, data?: unknown) => {
    const response = await fake.fetch(
      new Request(`http://x/scribe${path}`, {
        method,
        headers: { 'x-test-user': user },
        ...(data === undefined ? {} : { body: JSON.stringify({ data }) }),
      }),
    )
    return { status: response.status, body: (await response.json()) as { data?: unknown[] } }
  }
  const run = (user: string) =>
    send(user, 'POST', '/command-runs', { attributes: { command: 'note.create' } })
  /** The statuses of each route with a hook, and the length of the catalog, for Bob. */
  const bob = async () => {
    await run('ada')
    const entry = { attributes: { entry: 'seq-1' } }
    const undo = await send('bob', 'POST', '/undos', entry)
    if (undo.status !== 201) await send('ada', 'POST', '/undos', entry)
    const redo = await send('bob', 'POST', '/redos', entry)
    return {
      catalog: (await send('bob', 'GET', '/commands')).body.data?.length,
      options: (await send('bob', 'GET', '/commands/note.create/options')).status,
      run: (await run('bob')).status,
      undo: undo.status,
      redo: redo.status,
      search: (
        await send('bob', 'POST', '/search-results', [
          { attributes: { index: 'notes', query: { q: '' } } },
        ])
      ).status,
      token: (
        await send('bob', 'POST', '/search-tokens', {
          attributes: { provider: 'typesense', index: 'notes' },
        })
      ).status,
    }
  }
  return { fake, bob }
}

const PERMITTED = {
  catalog: 1,
  options: 200,
  run: 201,
  undo: 201,
  redo: 201,
  search: 200,
  token: 201,
}
const REFUSED = {
  catalog: 0,
  options: 403,
  run: 403,
  undo: 403,
  redo: 403,
  search: 403,
  token: 403,
}

describe('the policy hooks of FakeCommandServer', () => {
  it.each([
    ['there is no hook', undefined],
    ['the hook gives true', () => true],
  ])('permits when %s', async (_name, answer) => {
    expect(await host(answer).bob()).toEqual(PERMITTED)
  })

  it.each([
    ['false', () => false],
    ['undefined', () => undefined],
    ['null', () => null],
    ['a text', () => 'yes'],
    ['a promise', async () => true],
  ])('refuses when the hook gives %s', async (_name, answer) => {
    expect(await host(answer).bob()).toEqual(REFUSED)
  })

  it('gives an error when the hook gives an error, and changes nothing', async () => {
    const app = host(() => {
      throw new Error('no answer')
    })
    expect(await app.bob()).toEqual({
      catalog: undefined,
      options: 500,
      run: 500,
      undo: 500,
      redo: 500,
      search: 500,
      token: 500,
    })
    expect(app.fake.store.all('note')).toEqual([])
  })
})
