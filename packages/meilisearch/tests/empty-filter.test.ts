// Empty groups, empty lists and missing values in a filter (`Filter` of @scribe-ts/core). The
// documentation of the engine gives no filter that matches nothing, so the adapter answers itself.
import { describe, expect, it } from 'vitest'
import type { Filter, SearchQuery } from '@scribe-ts/core'
import {
  EVERYTHING,
  MYSTERY,
  NO_VALUE,
  NOTHING,
  ONLY_MYSTERY,
} from '../../core/tests/empty-filters.ts'
import { meilisearch, filterExpression } from '../src/index.ts'

/** An adapter on a `fetch` that keeps each body. Each search has no hits. */
function recorded() {
  const bodies: unknown[] = []
  const fetch = ((_url: unknown, init: RequestInit) => {
    const body = JSON.parse(String(init.body))
    bodies.push(body)
    const none = { hits: [], totalHits: 0, page: 2, hitsPerPage: 5 }
    const answer = body.queries ? { results: body.queries.map(() => none) } : none
    return Promise.resolve(new Response(JSON.stringify(answer)))
  }) as typeof globalThis.fetch
  return { bodies, provider: meilisearch({ baseUrl: 'http://engine', fetch }) }
}

const query = (filter?: Filter): SearchQuery => ({
  q: '',
  page: 2,
  perPage: 5,
  facets: ['genre'],
  ...(filter ? { filter } : {}),
})

describe('filterExpression, empty groups', () => {
  it.each(ONLY_MYSTERY)('leaves out the empty part: %s', (_name, filter) => {
    expect(filterExpression(filter)).toBe('(genre = "mystery")')
  })

  it.each(EVERYTHING)('gives no condition for %s', (_name, filter) => {
    expect(filterExpression(filter)).toEqual('')
  })

  it.each(NOTHING)('refuses %s, because the engine has no such filter', (_name, filter) => {
    expect(() => filterExpression(filter)).toThrow(
      expect.objectContaining({ kind: 'bad-query', provider: 'meilisearch' }),
    )
  })
})

describe('meilisearch(), empty groups', () => {
  it.each(NOTHING)('gives no hits and sends no request for %s', async (_name, filter) => {
    const { bodies, provider } = recorded()
    expect(await provider.search('books', query(filter))).toEqual({
      hits: [],
      total: 0,
      totalExact: true,
      page: 2,
      perPage: 5,
      facets: { genre: [] },
      tookMs: null,
      raw: null,
    })
    expect(bodies).toEqual([])
  })

  it.each(EVERYTHING)('sends the query with no filter for %s', async (_name, filter) => {
    const { bodies, provider } = recorded()
    await provider.search('books', query())
    await provider.search('books', query(filter))
    expect(bodies[1]).toEqual(bodies[0])
  })

  it('keeps the order of a multi-search', async () => {
    const { bodies, provider } = recorded()
    const nothing = { index: 'books', query: query({ or: [] }) }
    const mystery = { index: 'books', query: query(MYSTERY) }
    const results = await provider.multiSearch([nothing, mystery, nothing, mystery, nothing])
    expect(results.map(result => result.raw !== null)).toEqual([false, true, false, true, false])
    expect(bodies).toHaveLength(1)
    expect(await provider.multiSearch([nothing, nothing])).toHaveLength(2)
    expect(bodies).toHaveLength(1)
  })

  it('stops when the signal is aborted', async () => {
    const { provider } = recorded()
    const signal = AbortSignal.abort(new Error('typed again'))
    const search = provider.search('books', { ...query({ or: [] }), signal })
    await expect(search).rejects.toThrow('typed again')
  })

  it.each(NO_VALUE)('refuses a filter with no value: %s', async (_name, filter) => {
    const { bodies, provider } = recorded()
    await expect(provider.search('books', query(filter))).rejects.toMatchObject({
      name: 'SearchError',
      kind: 'bad-query',
      message: 'meilisearch: the filter on genre has no value.',
    })
    expect(bodies).toEqual([])
    expect(() => filterExpression(filter)).toThrow('meilisearch: the filter on genre has no value.')
  })
})
