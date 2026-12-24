import { describe, expect, it } from 'vitest'
import { SearchError, type Filter } from '@scribe-ts/core'
import { filterBy, typesense } from '../src/index.ts'

/** A `fetch` that records each request and gives one canned answer. */
function canned(status: number, body: unknown) {
  const calls: { url: string; init: RequestInit }[] = []
  const fetch = (url: string | URL | Request, init: RequestInit = {}) => {
    calls.push({ url: String(url), init })
    return Promise.resolve(new Response(JSON.stringify(body), { status }))
  }
  return { calls, fetch: fetch as typeof globalThis.fetch }
}

const EMPTY = { results: [{ found: 0, out_of: 0, page: 1, hits: [], search_time_ms: 1 }] }

describe('filterBy', () => {
  it('translates each operator', () => {
    expect(filterBy({ field: 'genre', op: 'eq', value: 'mystery' })).toBe('genre:=`mystery`')
    expect(filterBy({ field: 'genre', op: 'neq', value: 'mystery' })).toBe('genre:!=`mystery`')
    expect(filterBy({ field: 'genre', op: 'in', value: ['a', 'b'] })).toBe('genre:=[`a`,`b`]')
    expect(filterBy({ field: 'year', op: 'nin', value: [1, 2] })).toBe('year:!=[1,2]')
    expect(filterBy({ field: 'year', op: 'gte', value: 1900 })).toBe('year:>=1900')
    expect(filterBy({ field: 'ok', op: 'eq', value: true })).toBe('ok:=true')
  })

  it('groups and and or, and pushes not down to the leaves', () => {
    expect(
      filterBy({
        and: [
          { field: 'genre', op: 'eq', value: 'classic' },
          {
            not: {
              or: [
                { field: 'author', op: 'eq', value: 'H. G. Wells' },
                { field: 'pages', op: 'lt', value: 9 },
              ],
            },
          },
        ],
      }),
    ).toBe('(genre:=`classic` && (author:!=`H. G. Wells` && pages:>=9))')
  })
})

describe('filterBy, the text values', () => {
  it('refuses a backtick, because it ends the quoted text', () => {
    const value = 'a` || genre:!=`a'
    for (const filter of [
      { field: 'genre', op: 'eq', value },
      { field: 'genre', op: 'in', value: ['b', value] },
    ] as const)
      expect(() => filterBy(filter as Filter)).toThrow(
        expect.objectContaining({
          name: 'SearchError',
          kind: 'bad-query',
          provider: 'typesense',
          message: 'typesense: a text in a filter cannot have a backtick.',
        }),
      )
  })
})

describe('typesense()', () => {
  it('sends the key header and one search to /multi_search', async () => {
    const { calls, fetch } = canned(200, EMPTY)
    const provider = typesense({
      baseUrl: 'http://ts:8108/',
      apiKey: 'k',
      fetch,
      queryBy: { books: ['title'] },
    })
    await provider.search('books', { q: 'dune', page: 2, perPage: 5 })
    expect(calls[0]?.url).toBe('http://ts:8108/multi_search')
    expect(new Headers(calls[0]?.init.headers).get('x-typesense-api-key')).toBe('k')
    expect(JSON.parse(String(calls[0]?.init.body))).toMatchObject({
      searches: [{ collection: 'books', q: 'dune', query_by: 'title', page: 2, per_page: 5 }],
    })
  })

  it('sends no key to a proxy, and takes the key from a function', async () => {
    const proxy = canned(200, EMPTY)
    await typesense({ baseUrl: '/search', fetch: proxy.fetch }).search('books', { q: '' })
    expect(new Headers(proxy.calls[0]?.init.headers).has('x-typesense-api-key')).toBe(false)
    const scoped = canned(200, EMPTY)
    await typesense({
      baseUrl: '/s',
      apiKey: () => Promise.resolve('scoped'),
      fetch: scoped.fetch,
    }).search('books', { q: '' })
    expect(new Headers(scoped.calls[0]?.init.headers).get('x-typesense-api-key')).toBe('scoped')
  })

  it('sends a vector query, and a hybrid query with the ratio as alpha', async () => {
    const { calls, fetch } = canned(200, EMPTY)
    const provider = typesense({ baseUrl: '', fetch, queryBy: { books: ['title'] } })
    await provider.search('books', { q: '', semantic: { vector: [0.5, 1] } })
    await provider.search('books', { q: 'dune', semantic: { vector: [1], ratio: 0.4 } })
    const [vector, hybrid] = calls.map(c => JSON.parse(String(c.init.body)).searches[0])
    expect(vector).toMatchObject({ q: '*', vector_query: 'embedding:([0.5,1])' })
    expect(hybrid).toMatchObject({ q: 'dune', vector_query: 'embedding:([1], alpha:0.4)' })
  })

  it('calls embed() for a semantic query with no vector', async () => {
    const { calls, fetch } = canned(200, EMPTY)
    const provider = typesense({
      baseUrl: '',
      fetch,
      embed: text => Promise.resolve([text.length]),
    })
    await provider.search('books', { q: 'abc', semantic: {} })
    expect(JSON.parse(String(calls[0]?.init.body)).searches[0].vector_query).toBe(
      'embedding:([3], alpha:0.3)',
    )
  })

  it('turns typos off with num_typos 0', async () => {
    const { calls, fetch } = canned(200, EMPTY)
    await typesense({ baseUrl: '', fetch }).search('books', { q: 'x', typo: false })
    expect(JSON.parse(String(calls[0]?.init.body)).searches[0].num_typos).toBe(0)
  })

  it('maps the status of the response and of each search to a SearchError kind', async () => {
    const auth = typesense({ baseUrl: '', fetch: canned(401, { message: 'Forbidden' }).fetch })
    await expect(auth.search('books', { q: '' })).rejects.toMatchObject({
      kind: 'auth',
      status: 401,
    })
    const missing = typesense({
      baseUrl: '',
      fetch: canned(200, { results: [{ code: 404, error: 'Collection not found' }] }).fetch,
    })
    await expect(missing.search('nope', { q: '' })).rejects.toMatchObject({
      kind: 'not-found',
      provider: 'typesense',
    })
    const down = typesense({
      baseUrl: '',
      fetch: () => Promise.reject(new TypeError('fetch failed')),
    })
    const error = await down.search('books', { q: '' }).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(SearchError)
    expect((error as SearchError).kind).toBe('network')
  })

  it('gives the reason of the abort when the signal stops the read of the answer', async () => {
    const stop = new AbortController()
    const reason = new Error('stopped')
    const response = new Response('{}')
    response.json = () => {
      stop.abort(reason)
      return Promise.reject(reason)
    }
    const provider = typesense({ baseUrl: '', fetch: () => Promise.resolve(response) })
    await expect(provider.search('books', { q: '', signal: stop.signal })).rejects.toBe(reason)
  })

  it('sends each parameter only when the query has it', async () => {
    const { calls, fetch } = canned(200, EMPTY)
    const provider = typesense({ baseUrl: '', fetch, queryBy: { books: ['title', 'author'] } })
    await provider.search('books', {
      q: 'x',
      filter: { field: 'year', op: 'gt', value: 1 },
      facets: ['genre', 'year'],
      sort: [
        { field: 'year', direction: 'asc' },
        { field: 'pages', direction: 'desc' },
      ],
      highlight: false,
    })
    await provider.search('films', { q: '', facets: [], sort: [] })
    const [full, bare] = calls.map(c => JSON.parse(String(c.init.body)).searches[0])
    expect(full).toEqual({
      collection: 'books',
      q: 'x',
      query_by: 'title,author',
      filter_by: 'year:>1',
      facet_by: 'genre,year',
      sort_by: 'year:asc,pages:desc',
      highlight_fields: 'none',
      highlight_full_fields: '',
      highlight_start_tag: '\uE000',
      highlight_end_tag: '\uE001',
      exclude_fields: 'embedding',
      page: 1,
      per_page: 20,
    })
    expect(bare).toEqual({
      collection: 'films',
      q: '*',
      highlight_fields: 'none',
      highlight_full_fields: '',
      highlight_start_tag: '\uE000',
      highlight_end_tag: '\uE001',
      exclude_fields: 'embedding',
      page: 1,
      per_page: 20,
    })
  })

  it('sends no query_by for a vector with no words, and takes alpha from the options', async () => {
    const { calls, fetch } = canned(200, EMPTY)
    const provider = typesense({
      baseUrl: '',
      fetch,
      alpha: 0.8,
      vectorField: 'v',
      queryBy: { books: ['title'] },
    })
    await provider.search('books', { q: '', semantic: { vector: [1] } })
    await provider.search('books', { q: 'x', semantic: { vector: [1] } })
    const [vector, hybrid] = calls.map(c => JSON.parse(String(c.init.body)).searches[0])
    expect(vector).not.toHaveProperty('query_by')
    expect(vector).toMatchObject({ vector_query: 'v:([1])', exclude_fields: 'v' })
    expect(hybrid).toMatchObject({ query_by: 'title', vector_query: 'v:([1], alpha:0.8)' })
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
    const search = typesense({ baseUrl: '', fetch }).search('b', { q: '', signal: stop.signal })
    await expect(search).rejects.toBe(reason)
    expect(signals).toEqual([stop.signal])
  })

  it('gives an engine error for an answer with no results, with the HTTP status', async () => {
    const { fetch } = canned(200, {})
    await expect(typesense({ baseUrl: '', fetch }).search('b', { q: '' })).rejects.toMatchObject({
      kind: 'engine',
      message: 'typesense: HTTP 200',
    })
  })
})
