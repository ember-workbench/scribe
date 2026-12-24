import { describe, expect, it } from 'vitest'
import { SearchError, type Filter } from '@scribe-ts/core'
import { algolia, algoliaFilters } from '../src/index.ts'

function canned(status: number, body: unknown) {
  const calls: { url: string; init: RequestInit }[] = []
  const fetch = (url: string | URL | Request, init: RequestInit = {}) => {
    calls.push({ url: String(url), init })
    return Promise.resolve(new Response(JSON.stringify(body), { status }))
  }
  return { calls, fetch: fetch as typeof globalThis.fetch }
}

const EMPTY = { hits: [], nbHits: 0, page: 0, hitsPerPage: 20, processingTimeMS: 1 }
const bodyOf = (call: { init: RequestInit } | undefined) => JSON.parse(String(call?.init.body))

describe('algoliaFilters', () => {
  it('uses facet filters for strings and numeric filters for numbers', () => {
    expect(algoliaFilters({ field: 'genre', op: 'eq', value: 'sci fi' })).toBe('genre:"sci fi"')
    expect(algoliaFilters({ field: 'genre', op: 'neq', value: 'x' })).toBe('NOT genre:"x"')
    expect(algoliaFilters({ field: 'year', op: 'neq', value: 1 })).toBe('year != 1')
    expect(algoliaFilters({ field: 'year', op: 'gte', value: 1900 })).toBe('year >= 1900')
    expect(algoliaFilters({ field: 'ok', op: 'eq', value: true })).toBe('ok:true')
    expect(algoliaFilters({ field: 'g', op: 'in', value: ['a', 'b'] })).toBe('(g:"a" OR g:"b")')
    expect(algoliaFilters({ field: 'g', op: 'nin', value: ['a', 'b'] })).toBe(
      '(NOT g:"a" AND NOT g:"b")',
    )
  })

  it('pushes not down to the leaves, because Algolia cannot negate a group', () => {
    expect(
      algoliaFilters({
        not: {
          or: [
            { field: 'g', op: 'eq', value: 'a' },
            { field: 'year', op: 'lt', value: 9 },
          ],
        },
      }),
    ).toBe('(NOT g:"a" AND year >= 9)')
  })
})

describe('algoliaFilters, the other branches', () => {
  const a = { field: 'g', op: 'eq', value: 'a' } as const

  it('negates and, a double not and in', () => {
    expect(algoliaFilters({ not: { and: [a, { not: a }] } })).toBe('(NOT g:"a" OR g:"a")')
    expect(algoliaFilters({ not: { field: 'g', op: 'in', value: ['a'] } })).toBe('(NOT g:"a")')
  })

  it('joins or', () => {
    expect(algoliaFilters({ or: [a, a] })).toBe('(g:"a" OR g:"a")')
  })

  it('refuses a range on text, and a list for an operator of one value', () => {
    expect(() => algoliaFilters({ field: 'g', op: 'lt', value: 'a' })).toThrow(
      new SearchError('bad-query', 'algolia: lt needs a number.', { provider: 'algolia' }),
    )
    const list = JSON.parse('{"field":"g","op":"eq","value":["a"]}') as Filter
    expect(() => algoliaFilters(list)).toThrow(new TypeError('eq takes one value.'))
  })
})

describe('algolia()', () => {
  it('sends the filter, the facets and the highlight fields only when the query has them', async () => {
    const { calls, fetch } = canned(200, EMPTY)
    const provider = algolia({ baseUrl: '/p/', fetch })
    await provider.search('b', {
      q: '',
      fields: ['title'],
      highlight: false,
      facets: ['g'],
      filter: { field: 'g', op: 'eq', value: 'a' },
    })
    await provider.search('b', { q: '', facets: [] })
    expect(calls[0]?.url).toBe('/p/1/indexes/b/query')
    expect(bodyOf(calls[0])).toMatchObject({
      attributesToHighlight: [],
      facets: ['g'],
      filters: 'g:"a"',
    })
    expect(bodyOf(calls[1])).toEqual({
      query: '',
      highlightPreTag: '\uE000',
      highlightPostTag: '\uE001',
      page: 0,
      hitsPerPage: 20,
    })
  })

  it('takes the key from a function, and sends an empty application id when there is none', async () => {
    const { calls, fetch } = canned(200, EMPTY)
    await algolia({ baseUrl: '', apiKey: () => Promise.resolve('k2'), fetch }).search('b', {
      q: '',
    })
    const headers = new Headers(calls[0]?.init.headers)
    expect(headers.get('x-algolia-api-key')).toBe('k2')
    expect(headers.get('x-algolia-application-id')).toBe('')
  })

  it('passes the signal, and gives the reason of an abort of the request', async () => {
    const stop = new AbortController()
    const reason = new Error('stopped')
    const signals: unknown[] = []
    const fetch = (_url: string | URL | Request, init?: RequestInit) => {
      signals.push(init?.signal)
      stop.abort(reason)
      return Promise.reject(reason)
    }
    const search = algolia({ baseUrl: '', fetch }).search('b', { q: '', signal: stop.signal })
    await expect(search).rejects.toBe(reason)
    expect(signals).toEqual([stop.signal])
  })

  it('gives the HTTP status when the error answer has no message', async () => {
    const { fetch } = canned(500, {})
    await expect(algolia({ baseUrl: '', fetch }).search('b', { q: '' })).rejects.toMatchObject({
      kind: 'engine',
      message: 'algolia: HTTP 500',
    })
  })

  it('sends the application id and key, and a 0-based page', async () => {
    const { calls, fetch } = canned(200, EMPTY)
    const provider = algolia({ appId: 'APP', apiKey: 'k', fetch })
    await provider.search('books', {
      q: 'dune',
      page: 2,
      perPage: 5,
      typo: false,
      fields: ['title'],
    })
    expect(calls[0]?.url).toBe('https://APP-dsn.algolia.net/1/indexes/books/query')
    const headers = new Headers(calls[0]?.init.headers)
    expect([headers.get('x-algolia-application-id'), headers.get('x-algolia-api-key')]).toEqual([
      'APP',
      'k',
    ])
    expect(bodyOf(calls[0])).toMatchObject({
      query: 'dune',
      page: 1,
      hitsPerPage: 5,
      typoTolerance: false,
      restrictSearchableAttributes: ['title'],
      attributesToHighlight: ['title'],
    })
  })

  it('sorts through a replica index, and declares sort only with replicas', async () => {
    expect(algolia({ baseUrl: '' }).supports).not.toContain('sort')
    const { calls, fetch } = canned(200, EMPTY)
    const provider = algolia({
      baseUrl: '/proxy',
      fetch,
      replicas: { books: { 'year:asc': 'books_year_asc' } },
    })
    expect(provider.supports).toContain('sort')
    await provider.search('books', { q: '', sort: [{ field: 'year', direction: 'asc' }] })
    expect(calls[0]?.url).toBe('/proxy/1/indexes/books_year_asc/query')
    expect(new Headers(calls[0]?.init.headers).has('x-algolia-api-key')).toBe(false)
    await expect(
      provider.search('books', { q: '', sort: [{ field: 'pages', direction: 'asc' }] }),
    ).rejects.toMatchObject({ kind: 'unsupported' })
  })

  it('sends a multi-search to /1/indexes/*/queries', async () => {
    const { calls, fetch } = canned(200, { results: [EMPTY, EMPTY] })
    const results = await algolia({ baseUrl: '', fetch }).multiSearch([
      { index: 'a', query: { q: 'x' } },
      { index: 'b', query: { q: 'y' } },
    ])
    expect(results).toHaveLength(2)
    expect(calls[0]?.url).toBe('/1/indexes/*/queries')
    expect(bodyOf(calls[0]).requests.map((r: { indexName: string }) => r.indexName)).toEqual([
      'a',
      'b',
    ])
  })

  it('gives the facet counts, the 1-based page and the hits', async () => {
    const { fetch } = canned(200, {
      ...EMPTY,
      hits: [
        { objectID: '7', title: 'X', _highlightResult: { title: { value: '\uE000X\uE001' } } },
      ],
      nbHits: 1,
      page: 1,
      facets: { genre: { mystery: 3, classic: 1 } },
    })
    const result = await algolia({ baseUrl: '', fetch }).search('books', {
      q: 'x',
      facets: ['genre'],
    })
    expect(result.facets).toEqual({
      genre: [
        { value: 'mystery', count: 3 },
        { value: 'classic', count: 1 },
      ],
    })
    expect(result.page).toBe(2)
    expect(result.hits[0]).toMatchObject({
      id: '7',
      document: { id: '7', title: 'X' },
      highlights: { title: [{ text: 'X', match: true }] },
    })
  })

  it('throws unsupported for a vector query', async () => {
    await expect(
      algolia({ baseUrl: '', fetch: canned(200, EMPTY).fetch }).search('books', {
        q: '',
        semantic: { vector: [1] },
      }),
    ).rejects.toMatchObject({ kind: 'unsupported' })
  })

  it('maps the status to a SearchError kind', async () => {
    const missing = algolia({
      baseUrl: '',
      fetch: canned(404, { message: 'Index does not exist', status: 404 }).fetch,
    })
    await expect(missing.search('nope', { q: '' })).rejects.toMatchObject({
      kind: 'not-found',
      message: 'algolia: Index does not exist',
    })
    const down = algolia({ baseUrl: '', fetch: () => Promise.reject(new TypeError('x')) })
    const error = await down.search('books', { q: '' }).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(SearchError)
    expect((error as SearchError).kind).toBe('network')
  })

  it('throws an engine SearchError for an answer with no JSON', async () => {
    const fetch = () => Promise.resolve(new Response('<html>', { status: 200 }))
    await expect(algolia({ baseUrl: '', fetch }).search('books', { q: '' })).rejects.toMatchObject({
      name: 'SearchError',
      kind: 'engine',
      status: 200,
    })
  })

  it('gives the reason of the abort when the signal stops the read of the answer', async () => {
    const stop = new AbortController()
    const reason = new Error('stopped')
    const response = new Response('{}')
    response.json = () => {
      stop.abort(reason)
      return Promise.reject(reason)
    }
    const provider = algolia({ baseUrl: '', fetch: () => Promise.resolve(response) })
    await expect(provider.search('books', { q: '', signal: stop.signal })).rejects.toBe(reason)
  })
})
