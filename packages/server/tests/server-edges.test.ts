// The server at its edges: bodies, pages and filters of a wrong shape, two requests at the same
// time, and answers with no body.
import { describe, expect, it } from 'vitest'
import { type Filter } from '@scribe-ts/core'
import {
  Command,
  CommandRegistry,
  createServer,
  engineFilter,
  memoryStore,
  mintToken,
  record,
  type CommandStore,
  type Row,
  type RunContext,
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
    commands: new CommandRegistry(),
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
    class CountedJob extends Command {
      static id = 'a.job'
      static title = 'Job'
      async *job() {
        started++
        yield 0.5
        return 1
      }
    }
    const { server } = host(store, { commands: new CommandRegistry([CountedJob]) })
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

describe('a job', () => {
  const jobs = (mode: 'background' | 'poll') => {
    const seen: unknown[] = []
    class DoneJob extends Command {
      static id = 'a.done'
      static title = 'Done'
      async *job(context: RunContext) {
        seen.push(this.id, context.client, record('note', null, null))
        yield 0.5
      }
    }
    class FailedJob extends Command {
      static id = 'a.failed'
      static title = 'Failed'
      async *job() {
        yield 0.1
        throw new Error('no disk')
      }
    }
    const commands = new CommandRegistry([DoneJob, FailedJob])
    const { server } = host(memoryStore(), { jobs: mode, commands })
    const call = async (path: string, command?: string) => {
      const init = command
        ? { method: 'POST', body: JSON.stringify({ data: { attributes: { command } } }) }
        : {}
      const response = await server.fetch(new Request(`http://host/scribe${path}`, init))
      const { data } = (await response.json()) as { data: { id: string; attributes: object } }
      return { status: response.status, ...data }
    }
    return { call, seen }
  }

  it('moves on by one step for each poll, and gives null for a job with no result', async () => {
    const { call, seen } = jobs('poll')
    const start = await call('/command-runs', 'a.done')
    expect(start).toMatchObject({ status: 202, attributes: { status: 'queued', progress: null } })
    expect(seen).toEqual([])
    const first = await call(`/command-runs/${start.id}`)
    expect(first.attributes).toMatchObject({ status: 'running', progress: 0.5 })
    expect(seen).toEqual(['a.done', null, undefined])
    for (let i = 0; i < 2; i++) {
      const last = await call(`/command-runs/${start.id}`)
      expect(last.attributes).toMatchObject({ status: 'done', progress: 1, result: null })
    }
  })

  it('keeps the error of a job that fails', async () => {
    const { call } = jobs('poll')
    const { id } = await call('/command-runs', 'a.failed')
    await call(`/command-runs/${id}`)
    const failed = await call(`/command-runs/${id}`)
    expect(failed.attributes).toMatchObject({
      status: 'failed',
      progress: 0.1,
      error: { status: '500', code: 'command-failed', detail: 'no disk' },
    })
    expect((await call(`/command-runs/${id}`)).attributes).toEqual(failed.attributes)
  })

  it('runs to its end with no poll in the background', async () => {
    const { call } = jobs('background')
    for (const [command, status] of [
      ['a.done', 'done'],
      ['a.failed', 'failed'],
    ] as const) {
      const { id, attributes } = await call('/command-runs', command)
      expect(attributes).toMatchObject({ status: 'queued' })
      await new Promise(resolve => setTimeout(resolve, 5))
      expect((await call(`/command-runs/${id}`)).attributes).toMatchObject({ status })
    }
  })
})

describe('undo and redo', () => {
  it('refuses an entry that is not there, and one that is not in the correct state', async () => {
    const { run, send } = app()
    const change = (kind: string, attributes: object) =>
      send('POST', `/${kind}`, { data: { attributes } })
    expect((await change('undos', {})).status).toBe(404)
    await run('note.create', { arguments: { title: 'A' } })
    const redo = await change('redos', { entry: 'notes:1/1' })
    expect([redo.status, redo.body.errors?.[0]?.code]).toEqual([409, 'not-writable'])
    expect((await change('undos', { entry: 'notes:1/1' })).status).toBe(201)
    expect((await change('undos', { entry: 'notes:1/1' })).status).toBe(409)
    expect((await change('redos', { entry: 'notes:1/1' })).status).toBe(201)
  })

  it('checks the versions of the undo at a redo, and keeps them', async () => {
    const store = memoryStore()
    const { run, send } = app({ store })
    await run('note.rename', { arguments: { title: 'A' }, context: { note: '1' } })
    const body = { data: { attributes: { entry: 'notes:1/1' } } }
    expect((await send('POST', '/undos', body)).status).toBe(201)
    expect((await send('POST', '/redos', body)).status).toBe(201)
    expect(await store.groupState('notes:1/1')).toEqual({
      undone: false,
      undoVersions: { 'note:1': 3 },
    })
  })

  it('names the last writer when a record changed', async () => {
    const { run, send } = app()
    const rename = (title: string, user: string) =>
      run('note.rename', { arguments: { title }, context: { note: '1' } }, { 'x-test-user': user })
    await rename('A', 'ada')
    await rename('B', 'bob')
    const undo = await send('POST', '/undos', { data: { attributes: { entry: 'notes:1/1' } } })
    expect(undo).toMatchObject({
      status: 409,
      body: { errors: [{ code: 'stale', meta: { actor: { id: 'bob' }, seq: 2, version: 3 } }] },
    })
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

  it('quotes each value that is not a number or a boolean', () => {
    const policy = (value: unknown) => ({ field: 'team', op: 'eq', value }) as Filter
    expect(engineFilter('typesense', policy(['a', 'b || c']))).toBe('team:=`a,b || c`')
    expect(() => engineFilter('typesense', policy(['a` || team:!=`b']))).toThrow('backtick')
    expect(engineFilter('typesense', policy(5n))).toBe('team:=5')
    expect(engineFilter('typesense', policy(true))).toBe('team:=true')
  })

  it('joins the terms, and signs with an empty key when the host gives none', () => {
    const filter: Filter = {
      and: [
        { field: 'owner', op: 'eq', value: 'ada' },
        { field: 'level', op: 'eq', value: 2 },
      ],
    }
    const config = { keys: {}, indexes: ['b'], filter: () => filter }
    const token = Buffer.from(mintToken(config, 'typesense', 'b', filter, 9), 'base64').toString()
    expect(token.slice(44)).toBe('{"filter_by":"owner:=`ada` && level:=2","expires_at":9}')
    const algolia = Buffer.from(mintToken(config, 'algolia', 'b', null, 9), 'base64').toString()
    expect(algolia.slice(64)).toBe('filters=&validUntil=9&restrictIndices=b')
    const claims = mintToken(config, 'meilisearch', 'b', filter, 9).split('.')[1] as string
    expect(JSON.parse(Buffer.from(claims, 'base64url').toString())).toEqual({
      searchRules: { b: { filter: 'owner = "ada" AND level = 2' } },
      apiKeyUid: '',
      exp: 9,
    })
  })
})
