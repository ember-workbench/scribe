// What a policy hook says with each kind of answer (ADR 0012): `allowed` of a command, of a search
// index and of the tokens, and the policy filter of the last two.
import { describe, expect, it } from 'vitest'
import {
  Command,
  CommandRegistry,
  createServer,
  memoryStore,
  record,
  type Row,
  type ScribeServerConfig,
} from '../src/index.ts'

type Answer = () => unknown
type Body = { data?: { id: string }[]; errors?: { code: string }[] }

/** A server whose hooks give `answer`. With no answer, it has no hooks. */
function host(answer?: Answer) {
  const rows = new Map<string, Row>([['1', { id: '1', version: 1 }]])
  const queries: unknown[] = []
  class Touch extends Command {
    static id = 'note.touch'
    static title = 'Touch the note'
    options() {
      return [{ label: 'One', value: '1' }]
    }
    run() {
      const before = rows.get('1') as Row
      const after = { ...before, version: before.version + 1 }
      rows.set('1', after)
      record('note', before, after)
    }
  }
  // The type of a hook is a boolean. An app with no type check can give any value.
  const allowed = answer as (() => boolean) | undefined
  const hook = allowed ? { allowed } : {}
  const create = (command: new () => Command) => Object.assign(new command(), hook)
  const config: ScribeServerConfig = {
    commands: new CommandRegistry([Touch], { create }),
    store: memoryStore(),
    user: () => ({ id: 'ada' }),
    scope: () => 'notes:1',
    reverters: {
      note: {
        find: id => rows.get(id) ?? null,
        put: row => void rows.set(row.id, row),
        remove: id => void rows.delete(id),
      },
    },
    search: {
      books: {
        provider: {
          name: 'fake',
          supports: [],
          search: async (_index, query) => {
            queries.push(query.filter)
            return {
              hits: [],
              total: 0,
              totalExact: true,
              page: 1,
              perPage: 20,
              facets: {},
              tookMs: null,
              raw: null,
            }
          },
          multiSearch: async () => [],
        },
        schema: { searchable: ['title'], facets: ['owner'] },
        ...hook,
      },
    },
    tokens: { keys: { typesense: 'key' }, indexes: ['books'], filter: () => null, ...hook },
  }
  const server = createServer(config)
  const send = async (method: string, path: string, body?: unknown) => {
    const init = body === undefined ? {} : { body: JSON.stringify(body) }
    const response = await server.fetch(
      new Request(`http://test/scribe${path}`, { method, ...init }),
    )
    return { status: response.status, body: (await response.json()) as Body }
  }
  const post = async (path: string, attributes: object) =>
    (await send('POST', path, { data: { attributes } })).status
  return {
    config,
    rows,
    queries,
    catalog: async () => (await send('GET', '/commands')).body.data?.map(({ id }) => id),
    options: async () => (await send('GET', '/commands/note.touch/options')).status,
    run: () => post('/command-runs', { command: 'note.touch' }),
    undo: () => post('/undos', { entry: 'notes:1/1' }),
    token: () => post('/search-tokens', { provider: 'typesense', index: 'books' }),
    search: async (filter?: object) =>
      (
        await send('POST', '/search-results', {
          data: [
            { attributes: { index: 'books', query: { q: '', ...(filter ? { filter } : {}) } } },
          ],
        })
      ).status,
  }
}

const later =
  (value: unknown): Answer =>
  async () =>
    value
const NO: [string, unknown][] = [
  ['undefined', undefined],
  ['null', null],
  ['false', false],
  ['0', 0],
  ['an empty text', ''],
  ['NaN', NaN],
]
const YES: [string, unknown][] = [
  ['true', true],
  ['1', 1],
  ['a role', 'admin'],
  ['a record', { id: '1' }],
]
const kinds = (values: [string, unknown][]) =>
  values.flatMap(([name, value]): [string, Answer][] => [
    [name, () => value],
    [`a promise of ${name}`, later(value)],
  ])

describe.each(kinds(NO))('a hook that gives %s', (_name, answer) => {
  it('hides and refuses the command, and changes nothing', async () => {
    const app = host(answer)
    expect(await app.catalog()).toEqual([])
    expect(await app.options()).toBe(403)
    expect(await app.run()).toBe(403)
    expect(app.rows.get('1')?.version).toBe(1)
  })

  it('refuses an undo', async () => {
    let now: Answer = () => true
    const app = host(() => now())
    expect(await app.run()).toBe(201)
    now = answer
    expect(await app.undo()).toBe(403)
    expect(app.rows.get('1')?.version).toBe(2)
  })

  it('refuses a search and a token', async () => {
    const app = host(answer)
    expect(await app.search()).toBe(403)
    expect(app.queries).toEqual([])
    expect(await app.token()).toBe(403)
  })
})

describe.each([...kinds(YES), ['nothing, because there is no hook', undefined] as const])(
  'a hook that gives %s',
  (_name, answer) => {
    it('permits the command, its undo, a search and a token', async () => {
      const app = host(answer)
      expect(await app.catalog()).toEqual(['note.touch'])
      expect(await app.options()).toBe(200)
      expect(await app.run()).toBe(201)
      expect(await app.undo()).toBe(201)
      expect(await app.search()).toBe(200)
      expect(await app.token()).toBe(201)
    })
  },
)

it('calls a hook on its own object', async () => {
  const app = host()
  const index = Object.assign(app.config.search?.['books'] as object, {
    owner: 'bob',
    allowed(this: { owner: string }) {
      return this.owner === 'ada'
    },
  })
  expect(await app.search()).toBe(403)
  index.owner = 'ada'
  expect(await app.search()).toBe(200)
})

describe('a policy filter that is a promise', () => {
  const owner = { field: 'owner', op: 'eq', value: 'ada' } as const

  it('goes into the query of a search', async () => {
    const app = host()
    Object.assign(app.config.search?.['books'] as object, { filter: later(owner) })
    const given = { field: 'owner', op: 'neq', value: 'bob' }
    expect(await app.search()).toBe(200)
    expect(await app.search(given)).toBe(200)
    expect(app.queries).toEqual([owner, { and: [owner, given] }])
  })

  it('goes into a token', async () => {
    const app = host()
    Object.assign(app.config.tokens as object, { filter: later(owner) })
    expect(await app.token()).toBe(201)
  })
})
