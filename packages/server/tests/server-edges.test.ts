// The server at its edges: bodies, pages and filters of a wrong shape, two requests at the same
// time, and answers with no body.
import { describe, expect, it } from 'vitest'
import { type Filter } from '@scribe-ts/core'
import {
  createServer,
  engineFilter,
  memoryStore,
  mintToken,
  record,
  type CommandStore,
  type Row,
  type ScribeServerConfig,
} from '../src/index.ts'
import { conformanceServer } from './conformance/app.ts'

const CLIENT = '00000000-0000-4000-8000-000000000010'
const SEARCH = {
  provider: {
    name: 'fake',
    supports: [],
    search: async () => ({
      hits: [],
      total: 0,
      totalExact: true,
      page: 1,
      perPage: 20,
      facets: {},
      tookMs: null,
      raw: null,
    }),
    multiSearch: async () => [],
  },
  schema: { searchable: ['title'], facets: ['genre'], sortable: ['year'] },
}

type Body = {
  errors?: { code: string; detail?: string; source?: { pointer: string } }[]
  data?: unknown
}

const app = (options: Parameters<typeof conformanceServer>[0] = {}) => {
  const server = conformanceServer(options)
  const send = async (method: string, path: string, body?: unknown, headers = {}) => {
    const init = body === undefined ? {} : { body: JSON.stringify(body) }
    const url = `http://test/scribe${path}`
    const response = await server.fetch(new Request(url, { method, headers, ...init }))
    return { status: response.status, body: (await response.json()) as Body }
  }
  const run = (command: string, more: object = {}, headers = {}) =>
    send('POST', '/command-runs', { data: { attributes: { command, ...more } } }, headers)
  return { send, run }
}

/** A server with one note, for the write wrapper. */
function host(store: CommandStore = memoryStore(), more: Partial<ScribeServerConfig> = {}) {
  const rows = new Map<string, Row>([['1', { id: '1', title: 'Alpha', version: 1 }]])
  const server = createServer({
    commands: [],
    store,
    user: () => null,
    reverters: {
      note: {
        find: id => rows.get(id) ?? null,
        put: row => void rows.set(row.id, row),
        remove: id => void rows.delete(id),
      },
    },
    ...more,
  })
  const remove = () => {
    const before = rows.get('1') as Row
    rows.delete('1')
    record('note', before, null)
  }
  return { server, rows, remove }
}

const write = (headers: Record<string, string>) =>
  new Request('http://host/notes/1', {
    method: 'DELETE',
    headers: { 'x-command': 'note.delete; scope=notes:1', ...headers },
  })

describe('the write wrapper', () => {
  it('passes an answer with no body, and keeps the write', async () => {
    const { server, rows, remove } = host()
    const response = await server.logged(write({}), () => {
      remove()
      return new Response(null, { status: 204 })
    })
    expect(response.status).toBe(204)
    expect(response.headers.get('x-command-seq')).toBe('1')
    expect(rows.size).toBe(0)
  })

  it('rolls back the second of two writes with one client id at the same time', async () => {
    const { server, rows } = host()
    const rename = (title: string) => () => {
      const before = rows.get('1') as Row
      const after = { ...before, title, version: before.version + 1 }
      rows.set('1', after)
      record('note', before, after)
      return Response.json(after)
    }
    const headers = { 'x-command-client-id': CLIENT }
    const answers = await Promise.all([
      server.logged(write(headers), rename('A')),
      server.logged(write(headers), rename('B')),
    ])
    expect(answers.map(answer => answer.status)).toEqual([200, 500])
    expect(rows.get('1')).toEqual({ id: '1', title: 'A', version: 2 })
  })
})

describe('a run', () => {
  it('applies two runs with one client id at the same time only once', async () => {
    const { run, send } = app()
    const create = () =>
      run('note.create', { arguments: { title: 'Once' } }, { 'x-command-client-id': CLIENT })
    const answers = await Promise.all([create(), create()])
    expect(answers.map(answer => answer.status)).toEqual([201, 200])
    expect(answers[1]?.body).toEqual(answers[0]?.body)
    const history = await send('GET', '/history-entries?filter[scope]=notes:1')
    expect(history.body.data).toHaveLength(1)
  })

  it('starts a job only after the commit', async () => {
    let started = 0
    const memory = memoryStore()
    const store: CommandStore = {
      ...memory,
      async open() {
        const tx = await memory.open()
        return { ...tx, commit: () => Promise.reject(new Error('no commit')) }
      },
    }
    const { server } = host(store, {
      commands: [
        {
          id: 'a.job',
          title: 'Job',
          async *job() {
            started++
            yield 0.5
            return 1
          },
        },
      ],
    })
    const request = () =>
      new Request('http://host/scribe/command-runs', {
        method: 'POST',
        body: JSON.stringify({ data: { attributes: { command: 'a.job' } } }),
      })
    expect((await server.fetch(request())).status).toBe(500)
    expect(started).toBe(0)
  })

  it('reads a context that is no object as an empty one', async () => {
    const { run } = app()
    for (const context of ['note', ['note'], 5]) {
      const { status, body } = await run('nav.home', { context })
      expect(status).toBe(201)
      expect(body.data).toMatchObject({ attributes: { context: {} } })
      expect(JSON.stringify(body.data)).toContain('"context":{}')
    }
  })
})

describe('the routes', () => {
  it('answers 404 for a path with a wrong escape', async () => {
    const { send } = app()
    expect((await send('GET', '/commands/%E0%A4%A/options')).status).toBe(404)
    expect((await send('GET', '/command-runs/%')).status).toBe(404)
  })

  it.each(['-1', '1.5', '1e30', 'Infinity', 'x', ''])('starts at 0 for the cursor %j', async at => {
    const { send } = app()
    const path = `/commands/note.open/options?filter[step]=note&page[size]=2&page[cursor]=${at}`
    const { body } = await send('GET', path)
    expect(body.data).toMatchObject([
      { attributes: { label: 'Alpha' } },
      { attributes: { label: 'Beta' } },
    ])
  })
})

describe('POST /search-results', () => {
  const search = async (query: unknown, index = 'books') => {
    const { send } = app({ search: { books: SEARCH } })
    const { status, body } = await send('POST', '/search-results', {
      data: [{ attributes: { index, query } }],
    })
    return [status, body.errors?.[0]?.source?.pointer]
  }
  const leaf = { field: 'genre', op: 'eq', value: 'a' }

  it.each([
    ['an and that is no list', { filter: { ...leaf, and: 'x' } }, 'filter/and'],
    ['an or that is no list', { filter: { or: leaf } }, 'filter/or'],
    ['an object as a value', { filter: { ...leaf, value: { a: 1 } } }, 'filter/value'],
    ['a list in a list', { filter: { ...leaf, op: 'in', value: [['a']] } }, 'filter/value'],
    ['a null character', { filter: { ...leaf, value: 'a\0' } }, 'filter/value'],
    ['a semantic part that is no object', { semantic: 'x' }, 'semantic'],
    ['a vector that is no list', { semantic: { vector: 'abc' } }, 'semantic/vector'],
    ['a vector of text', { semantic: { vector: ['a'] } }, 'semantic/vector'],
    ['a ratio above 1', { semantic: { vector: [1], ratio: 2 } }, 'semantic/ratio'],
  ])('refuses %s, and points at it', async (_name, part, pointer) => {
    expect(await search({ q: '', ...part })).toEqual([422, `/data/0/attributes/query/${pointer}`])
  })

  it('takes a correct filter and a correct semantic part', async () => {
    const filter = {
      and: [leaf, { or: [] }, { not: { ...leaf, op: 'in', value: ['a', 1, true] } }],
    }
    expect(await search({ q: '', filter })).toEqual([200, undefined])
    for (const semantic of [{}, { vector: [1, 0.5], ratio: 0 }, null])
      expect(await search({ q: '', semantic })).toEqual([200, undefined])
  })

  it('answers 404 for the name of a property of each object', async () => {
    expect(await search({ q: '' }, 'constructor')).toEqual([404, '/data/0/attributes/index'])
  })
})

describe('a policy filter for Typesense', () => {
  it('refuses a backtick, because it ends the quoted text', () => {
    const filter: Filter = { field: 'owner', op: 'eq', value: 'ada` || owner:!=`x' }
    expect(() => engineFilter('typesense', filter)).toThrow('backtick')
    const config = { keys: { typesense: 'k' }, indexes: ['b'], filter: () => filter }
    expect(() => mintToken(config, 'typesense', 'b', filter, 1)).toThrow('backtick')
    expect(engineFilter('algolia', filter)).toBe('owner:"ada` || owner:!=`x"')
  })
})
