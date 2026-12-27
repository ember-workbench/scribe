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
type TokenBody = { data: { attributes: { token: string } } }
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
  let instance: object = hook
  const create = (command: new () => Command) => Object.assign(new command(), instance)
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
  let token = ''
  const send = async (method: string, path: string, body?: unknown) => {
    const init = body === undefined ? {} : { body: JSON.stringify(body) }
    const response = await server.fetch(
      new Request(`http://test/scribe${path}`, { method, ...init }),
    )
    const text = await response.text()
    if (path === '/search-tokens') token = text
    return { status: response.status, body: JSON.parse(text) as Body }
  }
  const post = async (path: string, attributes: object) =>
    (await send('POST', path, { data: { attributes } })).status
  return {
    config,
    /** Gives these fields to each instance of the command from now. */
    commandHook: (fields: object) => (instance = fields),
    /** The text of the last search token. */
    tokenText: () => atob((JSON.parse(token) as TokenBody).data.attributes.token),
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

/** Each value that is not a function, `null` or `undefined`. */
const NO_FUNCTION: [string, unknown][] = [
  ['false', false],
  ['0', 0],
  ['an empty text', ''],
  ['NaN', NaN],
  ['true', true],
  ['an object', {}],
]

describe.each(NO_FUNCTION)('a hook that is %s', (_name, value) => {
  const text = (owner: string, name: string) => `${owner}: \`${name}\` is not a function.`

  it('stops the start of the server, for each hook of its configuration', () => {
    const { config } = host()
    const books = config.search?.['books'] as object
    for (const name of ['allowed', 'filter']) {
      const search = { ...config, search: { books: { ...books, [name]: value } } }
      expect(() => createServer(search as never)).toThrow(text('The search index "books"', name))
      const tokens = { ...config, tokens: { ...config.tokens, [name]: value } }
      expect(() => createServer(tokens as never)).toThrow(text('The search tokens', name))
    }
    const history = { ...config, readsAllHistory: value }
    expect(() => createServer(history as never)).toThrow(text('The server', 'readsAllHistory'))
  })

  it('stops the registration of a command', () => {
    class Purge extends Command {
      static id = 'admin.purge'
      static title = 'Purge'
      run() {}
    }
    Object.assign(Purge.prototype, { allowed: value })
    expect(() => new CommandRegistry([Purge])).toThrow(
      'CommandRegistry: "admin.purge" has an `allowed` that is not a function.',
    )
  })

  it('permits nothing when the server sees it only at the call', async () => {
    const app = host()
    const hook = { allowed: value }
    Object.assign(app.config.search?.['books'] as object, hook)
    Object.assign(app.config.tokens as object, hook)
    expect(await app.search()).toBe(500)
    expect(app.queries).toEqual([])
    expect(await app.token()).toBe(500)
    // A field of the instance, as `allowed = false` in the class.
    app.commandHook(hook)
    expect(await app.catalog()).toBeUndefined()
    expect([await app.options(), await app.run()]).toEqual([500, 500])
    expect(app.rows.get('1')?.version).toBe(1)
  })
})

describe.each([
  ['null', null],
  ['undefined', undefined],
])('a hook that is %s', (_name, value) => {
  it('is no hook, so every user may', async () => {
    const app = host()
    const { config } = app
    const search = { books: { ...config.search?.['books'], allowed: value, filter: value } }
    const more = { search, tokens: { ...config.tokens, allowed: value }, readsAllHistory: value }
    expect(() => createServer({ ...config, ...more } as never)).not.toThrow()
    Object.assign(config, more)
    app.commandHook({ allowed: value })
    expect([await app.run(), await app.search(), await app.token()]).toEqual([201, 200, 201])
  })
})

describe('a hook that is a generator', () => {
  it.each<[string, Answer]>([
    [
      'a sync one',
      function* () {
        yield true
      },
    ],
    [
      'an async one',
      async function* () {
        yield true
      },
    ],
  ])('permits nothing: %s', async (_name, answer) => {
    const app = host(answer)
    expect(await app.catalog()).toEqual([])
    expect([await app.run(), await app.search(), await app.token()]).toEqual([403, 403, 403])
  })
})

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

describe('the policy filter', () => {
  const owner = { field: 'owner', op: 'eq', value: 'ada' } as const
  const given = { field: 'owner', op: 'neq', value: 'bob' }
  /** A server whose two policy filters give `answer`. */
  const filtered = (answer: Answer) => {
    const app = host()
    Object.assign(app.config.search?.['books'] as object, { filter: answer })
    Object.assign(app.config.tokens as object, { filter: answer })
    return app
  }

  it.each([
    ['a filter', () => owner],
    ['a promise of a filter', later(owner)],
  ])('goes into the query of a search and into a token: %s', async (_name, answer) => {
    const app = filtered(answer)
    expect([await app.search(), await app.search(given)]).toEqual([200, 200])
    expect(app.queries).toEqual([owner, { and: [owner, given] }])
    expect(await app.token()).toBe(201)
    expect(app.tokenText()).toContain('owner:=`ada`')
  })

  it.each([
    ['null', () => null],
    ['a promise of null', later(null)],
  ])('is not there with %s', async (_name, answer) => {
    const app = filtered(answer)
    expect([await app.search(), await app.search(given)]).toEqual([200, 200])
    expect(app.queries).toEqual([undefined, given])
    expect(await app.token()).toBe(201)
  })

  it.each(kinds(NO.filter(([name]) => name !== 'null')))(
    'is an error with %s, and gives no rows and no token',
    async (_name, answer) => {
      const app = filtered(answer)
      expect([await app.search(), await app.search(given), await app.token()]).toEqual([
        500, 500, 500,
      ])
      expect(app.queries).toEqual([])
    },
  )
})
