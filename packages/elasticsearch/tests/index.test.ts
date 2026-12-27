import { describe, expect, it } from 'vitest'
import { SearchError } from '@scribe-ts/core'
import { elasticsearch, filterQuery } from '../src/index.ts'

function canned(status: number, body: unknown) {
  const calls: { url: string; init: RequestInit }[] = []
  const fetch = (url: string | URL | Request, init: RequestInit = {}) => {
    calls.push({ url: String(url), init })
    return Promise.resolve(new Response(JSON.stringify(body), { status }))
  }
  return { calls, fetch: fetch as typeof globalThis.fetch }
}

const EMPTY = { took: 1, hits: { total: { value: 0, relation: 'eq' }, hits: [] } }
const bodyOf = (call: { init: RequestInit } | undefined) => JSON.parse(String(call?.init.body))

describe('filterQuery', () => {
  it('translates each operator to the query DSL, with the keyword fields', () => {
    const keyword = (field: string) => (field === 'author' ? 'author.keyword' : field)
    expect(filterQuery({ field: 'author', op: 'eq', value: 'X' }, keyword)).toEqual({
      term: { 'author.keyword': 'X' },
    })
    expect(filterQuery({ field: 'g', op: 'nin', value: ['a'] }, keyword)).toEqual({
      bool: { must_not: [{ terms: { g: ['a'] } }] },
    })
    expect(filterQuery({ field: 'year', op: 'lt', value: 1900 }, keyword)).toEqual({
      range: { year: { lt: 1900 } },
    })
    expect(
      filterQuery({ or: [{ not: { field: 'g', op: 'neq', value: 'a' } }, { and: [] }] }, keyword),
    ).toEqual({
      bool: {
        should: [
          { bool: { must_not: [{ bool: { must_not: [{ term: { g: 'a' } }] } }] } },
          { match_all: {} },
        ],
        minimum_should_match: 1,
      },
    })
  })
})

describe('elasticsearch()', () => {
  it('sends one search to the proxy, with pages, sort, facets and exact totals', async () => {
    const { calls, fetch } = canned(200, EMPTY)
    const provider = elasticsearch({
      baseUrl: '/es/',
      fetch,
      keywordFields: { author: 'author.keyword' },
    })
    await provider.search('books', {
      q: '',
      page: 3,
      perPage: 5,
      facets: ['author'],
      sort: [{ field: 'author', direction: 'asc' }],
    })
    expect(calls[0]?.url).toBe('/es/books/_search')
    expect(bodyOf(calls[0])).toMatchObject({
      query: { bool: { must: [{ match_all: {} }] } },
      from: 10,
      size: 5,
      track_total_hits: true,
      sort: [{ 'author.keyword': 'asc' }],
      aggs: { author: { terms: { field: 'author.keyword' } } },
    })
  })

  it('adds a fuzzy match only when typos are on', async () => {
    const { calls, fetch } = canned(200, EMPTY)
    const provider = elasticsearch({ baseUrl: '', fetch })
    await provider.search('books', { q: 'dune', typo: false })
    await provider.search('books', { q: 'dune' })
    const should = (n: number) => bodyOf(calls[n]).query.bool.must[0].bool.should
    expect(should(0)).toHaveLength(1)
    expect(should(1)[1]).toMatchObject({ multi_match: { query: 'dune', fuzziness: 'AUTO' } })
  })

  it('sends a top-level knn for Elasticsearch, and a knn query for OpenSearch', async () => {
    const es = canned(200, EMPTY)
    await elasticsearch({ baseUrl: '', fetch: es.fetch }).search('books', {
      q: 'dune',
      semantic: { vector: [1], ratio: 0.25 },
      perPage: 4,
    })
    expect(bodyOf(es.calls[0])).toMatchObject({
      knn: { field: 'embedding', query_vector: [1], k: 4, boost: 0.25 },
      query: { bool: { boost: 0.75 } },
    })
    const os = canned(200, EMPTY)
    await elasticsearch({ baseUrl: '', flavor: 'opensearch', fetch: os.fetch }).search('books', {
      q: '',
      semantic: { vector: [1] },
      filter: { field: 'g', op: 'eq', value: 'a' },
    })
    expect(bodyOf(os.calls[0]).query).toEqual({
      knn: { embedding: { vector: [1], k: 20, filter: { term: { g: 'a' } } } },
    })
    expect(bodyOf(os.calls[0]).knn).toBeUndefined()
  })

  it('sends NDJSON to _msearch, and maps the status of each response', async () => {
    const { calls, fetch } = canned(200, {
      responses: [
        EMPTY,
        { error: { type: 'index_not_found_exception', reason: 'no such index [x]' }, status: 404 },
      ],
    })
    const provider = elasticsearch({ baseUrl: '', fetch })
    const error = await provider
      .multiSearch([
        { index: 'books', query: { q: '' } },
        { index: 'x', query: { q: '' } },
      ])
      .catch((e: unknown) => e)
    expect(calls[0]?.url).toBe('/_msearch')
    expect(new Headers(calls[0]?.init.headers).get('content-type')).toBe('application/x-ndjson')
    expect(String(calls[0]?.init.body).split('\n')[0]).toBe('{"index":"books"}')
    expect(error).toMatchObject({ kind: 'not-found', provider: 'elasticsearch', status: 404 })
  })

  it('names the flavor in errors, and maps a failed request to network', async () => {
    const down = elasticsearch({
      baseUrl: '',
      flavor: 'opensearch',
      fetch: () => Promise.reject(new TypeError('x')),
    })
    const error = await down.search('books', { q: '' }).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(SearchError)
    expect(error).toMatchObject({ kind: 'network', provider: 'opensearch' })
    const auth = elasticsearch({
      baseUrl: '',
      fetch: canned(403, { error: { reason: 'no' }, status: 403 }).fetch,
    })
    await expect(auth.search('books', { q: '' })).rejects.toMatchObject({
      kind: 'auth',
      message: 'elasticsearch: no',
    })
  })
})
