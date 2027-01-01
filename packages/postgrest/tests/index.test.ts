import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm'
import { beforeAll, describe, expect, it } from 'vitest'
import { SearchError, type Filter } from '@scribe-ts/core'
import { BOOKS, searchCases, type Book } from '../../conformance/src/index.ts'
import { EVERYTHING, NOTHING, NULL_IN_SQL, ONLY_MYSTERY } from '../../core/tests/empty-filters.ts'
import { loadBooks } from '../../server/tests/conformance/books.ts'
import { postgresSearch, type Queryable } from '../../server/src/index.ts'
import { SEARCH_MIGRATION, postgrest } from '../src/index.ts'
import { postgrestStandIn } from './postgrest-stand-in.ts'

const fixture = (name: string) => readFileSync(join(import.meta.dirname, 'fixtures', name), 'utf8')

function recorded(status: number, body: string) {
  const requests: Request[] = []
  const fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push(new Request(input, init))
    return new Response(body, { status, headers: { 'content-type': 'application/json' } })
  }
  return { fetch, requests }
}

describe('postgrest (recorded answers)', () => {
  it('calls POST /rpc/scribe_search with the index and the query', async () => {
    const { fetch, requests } = recorded(200, fixture('dune.json'))
    const provider = postgrest({
      url: 'https://db.test/rest/v1/',
      fetch,
      headers: { apikey: 'anon-key' },
      schema: 'api',
    })
    const result = await provider.search('books', { q: 'dune', facets: ['genre'] })
    const request = requests[0] as Request
    expect(request.method).toBe('POST')
    expect(request.url).toBe('https://db.test/rest/v1/rpc/scribe_search')
    expect(request.headers.get('content-type')).toBe('application/json')
    expect(request.headers.get('apikey')).toBe('anon-key')
    expect(request.headers.get('content-profile')).toBe('api')
    expect(await request.json()).toEqual({
      request: { index: 'books', query: { q: 'dune', facets: ['genre'] } },
    })
    expect(result.hits[0]?.highlights).toEqual({ title: [{ text: 'Dune', match: true }] })
    expect(result.hits[0]?.raw).toEqual(JSON.parse(fixture('dune.json')).hits[0])
    expect(result.raw).toEqual(JSON.parse(fixture('dune.json')))
    expect(result.total).toBe(1)
  })

  it('maps PT404 to a not-found SearchError', async () => {
    const { fetch } = recorded(404, fixture('no-index.json'))
    await expect(
      postgrest({ url: 'https://db.test', fetch }).search('nope', { q: '' }),
    ).rejects.toMatchObject({ kind: 'not-found', provider: 'postgrest', status: 404 })
  })

  it('maps the hint unsupported to an unsupported SearchError', async () => {
    const { fetch } = recorded(422, fixture('unsupported.json'))
    const caught = await postgrest({ url: 'https://db.test', fetch })
      .search('books', { q: '', semantic: { vector: [1] } })
      .catch((error: unknown) => error)
    expect(caught).toBeInstanceOf(SearchError)
    expect(caught).toMatchObject({ kind: 'unsupported' })
  })
})

describe('postgrest (edge cases)', () => {
  const answer = (highlights: unknown) =>
    JSON.stringify({
      hits: [{ id: '1', score: null, document: {}, highlights }],
      total: 1,
      page: 1,
      perPage: 20,
    })

  it('splits a highlight into text before, matches and text after', async () => {
    const text = 'a\u0002b\u0003c\u0002d\u0003'
    const { fetch } = recorded(200, answer({ title: text, empty: '', plain: 'x' }))
    const result = await postgrest({ url: 'https://db.test', fetch }).search('books', { q: 'b' })
    expect(result.hits[0]?.highlights).toEqual({
      title: [
        { text: 'a', match: false },
        { text: 'b', match: true },
        { text: 'c', match: false },
        { text: 'd', match: true },
      ],
      empty: [],
      plain: [{ text: 'x', match: false }],
    })
  })

  it('reads a hit with no highlights as empty', async () => {
    const { fetch } = recorded(200, answer(undefined))
    const result = await postgrest({ url: 'https://db.test', fetch }).search('books', { q: 'b' })
    expect(result.hits[0]?.highlights).toEqual({})
  })

  it('maps an error page that is not JSON to the status', async () => {
    const { fetch } = recorded(502, '<html>bad gateway</html>')
    const caught = await postgrest({ url: 'https://db.test', fetch })
      .search('books', { q: '' })
      .catch((error: unknown) => error)
    expect(caught).toBeInstanceOf(SearchError)
    expect(caught).toMatchObject({
      kind: 'engine',
      message: 'HTTP 502',
      options: { provider: 'postgrest', status: 502, raw: null },
    })
  })

  it('maps a failed fetch to a network SearchError', async () => {
    const cause = new Error('down')
    const fetch = async () => {
      throw cause
    }
    const caught = await postgrest({ url: 'https://db.test', fetch })
      .search('books', { q: '' })
      .catch((error: unknown) => error)
    expect(caught).toMatchObject({
      kind: 'network',
      message: 'PostgREST did not answer',
      options: { provider: 'postgrest', cause },
    })
  })

  it('throws the original error when the signal is aborted', async () => {
    const controller = new AbortController()
    controller.abort()
    const reason = new Error('stopped')
    const fetch = async () => {
      throw reason
    }
    const caught = await postgrest({ url: 'https://db.test', fetch })
      .search('books', { q: '', signal: controller.signal })
      .catch((error: unknown) => error)
    expect(caught).toBe(reason)
  })

  it('sends the signal and the default function name, and runs a multi search', async () => {
    const { fetch, requests } = recorded(200, answer({}))
    const provider = postgrest({ url: 'https://db.test', fetch, function: 'find' })
    const controller = new AbortController()
    const results = await provider.multiSearch?.([
      { index: 'a', query: { q: 'x', signal: controller.signal } },
      { index: 'b', query: { q: 'y' } },
    ])
    expect(results).toHaveLength(2)
    expect(requests.map(r => r.url)).toEqual([
      'https://db.test/rpc/find',
      'https://db.test/rpc/find',
    ])
    expect(requests[0]?.signal.aborted).toBe(false)
  })
})

describe('postgrest on the shipped SQL function (PGlite)', () => {
  const db = new PGlite({ extensions: { pg_trgm } })
  const provider = postgrest({ url: 'http://postgrest.test', fetch: postgrestStandIn(db) })
  beforeAll(async () => {
    await loadBooks({ query: (text, params) => db.query(text, params as unknown[]) })
    await db.exec(SEARCH_MIGRATION)
    await db.query(
      `INSERT INTO scribe_search_indexes (name, table_name, searchable, facets, sortable)
       VALUES ('books', 'books', '{title,author}', '{genre,author}', '{year,pages}')`,
    )
  }, 60_000)

  it('ships the migration as a SQL file', () => {
    const file = readFileSync(
      join(import.meta.dirname, '../migrations/0001_scribe_search.sql'),
      'utf8',
    )
    expect(file).toBe(SEARCH_MIGRATION)
  })

  // The loop below leaves out a case when `supports` has no feature for it.
  it('has the features of the search function', () => {
    expect([...provider.supports].sort()).toEqual(
      ['text', 'facets', 'highlight', 'typo', 'sort', 'filters'].sort(),
    )
  })

  for (const testCase of searchCases())
    if (testCase.requires.every(feature => provider.supports.includes(feature)))
      it(testCase.name, () => testCase.run(provider))

  it('refuses a filter on a field that the index does not have', async () => {
    await expect(
      provider.search('books', { q: '', filter: { field: 'colour', op: 'eq', value: 'red' } }),
    ).rejects.toMatchObject({ kind: 'bad-query' })
  })

  describe('empty groups', () => {
    const ids = async (filter: Filter) => {
      const result = await provider.search('books', { q: '', filter, perPage: 100 })
      expect(result.total).toBe(result.hits.length)
      return result.hits.map(hit => hit.id).sort()
    }
    const books = (test: (book: Book) => boolean) =>
      BOOKS.filter(test)
        .map(book => book.id)
        .sort()

    it.each(NOTHING)('matches nothing: %s', async (_name, filter) => {
      expect(await ids(filter)).toEqual([])
    })

    it.each(EVERYTHING)('matches each document: %s', async (_name, filter) => {
      expect(await ids(filter)).toEqual(books(() => true))
    })

    it.each(ONLY_MYSTERY)('keeps the other part: %s', async (_name, filter) => {
      expect(await ids(filter)).toEqual(books(book => book.genre === 'mystery'))
    })

    // JSON has no `undefined`: the value is not there. A comparison with null matches nothing.
    it.each(NULL_IN_SQL)('matches nothing when the value is missing: %s', async (_name, filter) => {
      expect(await ids(filter)).toEqual([])
    })
  })
})

describe('a missing value on rows with and without a value (PGlite)', () => {
  const db = new PGlite({ extensions: { pg_trgm } })
  const schema = { searchable: ['id'], facets: ['team'], sortable: ['level'] }
  const pool = { query: (text: string, params?: unknown[]) => db.query(text, params) }
  const providers = {
    postgrest: postgrest({ url: 'http://postgrest.test', fetch: postgrestStandIn(db) }),
    postgresSearch: postgresSearch({
      pool: pool as Queryable,
      indexes: { rows: { table: 'rows', strategy: 'fts', schema } },
    }),
  }
  beforeAll(async () => {
    await db.exec(`CREATE EXTENSION IF NOT EXISTS pg_trgm;
      CREATE TABLE rows (id text PRIMARY KEY, team text, level double precision);
      INSERT INTO rows VALUES ('1', 'a', 1), ('2', 'b', 2), ('3', NULL, NULL);`)
    await db.exec(SEARCH_MIGRATION)
    await db.exec(`INSERT INTO scribe_search_indexes (name, table_name, searchable, facets, sortable)
      VALUES ('rows', 'rows', '{id}', '{team}', '{level}')`)
  }, 60_000)

  describe.each(['postgrest', 'postgresSearch'] as const)('%s', name => {
    const ids = async (filter: unknown) => {
      const result = await providers[name].search('rows', { q: '', filter: filter as Filter })
      return result.hits.map(hit => hit.id)
    }
    const team = (op: string, value?: unknown) => ({ field: 'team', op, value })

    it.each([
      ['in [undefined]', team('in', [undefined])],
      ['in [null]', team('in', [null])],
      ['nin [undefined]', team('nin', [undefined])],
      ['nin [null]', team('nin', [null])],
      ['nin a list with null', team('nin', ['a', null])],
      ['a not of in [null]', { not: team('in', [null]) }],
      ['a not of in a list with null', { not: team('in', ['a', null]) }],
      ['a not of nin [null]', { not: team('nin', [null]) }],
      ...['eq', 'in', 'nin', 'lt', 'lte', 'gt', 'gte'].flatMap((op): [string, unknown][] => [
        [op, team(op, null)],
        [`a not of ${op}`, { not: team(op, null) }],
      ]),
    ])('matches nothing: %s', async (_name, filter) => {
      expect(await ids(filter)).toEqual([])
    })

    it('finds the other values of a list with null', async () => {
      expect(await ids(team('in', ['a', null]))).toEqual(['1'])
      expect(await ids({ not: team('nin', ['a', null]) })).toEqual(['1'])
    })

    it('finds the rows that have a value with neq null', async () => {
      expect(await ids(team('neq', null))).toEqual(['1', '2'])
    })

    it.each(['lt', 'lte', 'gt', 'gte'])('finds no row past an infinite bound: %s', async op => {
      const value = op.startsWith('l') ? -Infinity : Infinity
      expect(await ids({ field: 'level', op, value })).toEqual([])
    })
  })

  it('keeps the rows with no value out of in, and in nin, as before', async () => {
    const ids = async (filter: Filter) =>
      (await providers.postgrest.search('rows', { q: '', filter })).hits.map(hit => hit.id)
    expect(await ids({ field: 'team', op: 'in', value: ['a'] })).toEqual(['1'])
    expect(await ids({ field: 'team', op: 'nin', value: ['a'] })).toEqual(['2', '3'])
    expect(await ids({ field: 'team', op: 'nin', value: [] })).toEqual(['1', '2', '3'])
  })
})
