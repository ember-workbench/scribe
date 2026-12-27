// Empty groups, empty lists and missing values in a filter (`Filter` of @scribe-ts/core). The
// documentation of the engine gives no filter that matches nothing, so the adapter answers itself.
import { describe, expect, it } from 'vitest'
import type { Filter, SearchQuery } from '@scribe-ts/core'
import {
  EVERYTHING,
  INFINITE_BOUND,
  INFINITE_EVERYTHING,
  INFINITE_IN_LIST,
  INFINITE_NOTHING,
  MYSTERY,
  NO_VALUE,
  NOTHING,
  ONLY_MYSTERY,
} from '../../core/tests/empty-filters.ts'
import { pinecone, pineconeFilter } from '../src/index.ts'

/** An adapter on a `fetch` that keeps each body. Each search has no matches. */
function recorded() {
  const bodies: unknown[] = []
  const fetch = ((_url: unknown, init: RequestInit) => {
    const body = JSON.parse(String(init.body))
    bodies.push(body)
    return Promise.resolve(new Response(JSON.stringify({ matches: [] })))
  }) as typeof globalThis.fetch
  return { bodies, provider: pinecone({ baseUrl: 'http://engine', fetch }) }
}

const query = (filter?: Filter): SearchQuery => ({
  q: '',
  page: 2,
  perPage: 5,
  semantic: { vector: [1, 0] },
  ...(filter ? { filter } : {}),
})

describe('pineconeFilter, empty groups', () => {
  it.each(ONLY_MYSTERY)('leaves out the empty part: %s', (_name, filter) => {
    expect([
      { $and: [{ genre: { $eq: 'mystery' } }] },
      { $or: [{ genre: { $eq: 'mystery' } }] },
    ]).toContainEqual(pineconeFilter(filter))
  })

  it.each(EVERYTHING)('gives no condition for %s', (_name, filter) => {
    expect(pineconeFilter(filter)).toEqual({})
  })

  it.each(NOTHING)('refuses %s, because the engine has no such filter', (_name, filter) => {
    expect(() => pineconeFilter(filter)).toThrow(
      expect.objectContaining({ kind: 'bad-query', provider: 'pinecone' }),
    )
  })
})

describe('pinecone(), infinite numbers', () => {
  it.each(INFINITE_NOTHING)('gives no hits and sends no request for %s', async (_name, filter) => {
    const { bodies, provider } = recorded()
    expect((await provider.search('books', query(filter))).hits).toEqual([])
    expect(bodies).toEqual([])
  })

  it.each(INFINITE_EVERYTHING)('gives no condition for %s', (_name, filter) => {
    expect(pineconeFilter(filter)).toEqual({})
  })

  it.each(INFINITE_BOUND)('asks for the field: %s', (_name, filter) => {
    expect(pineconeFilter(filter)).toEqual({ year: { $exists: true } })
  })

  // The adapter moves a `not` down to the fields. The other operator then has no number that matches.
  it.each(INFINITE_BOUND)('refuses a not of %s, because nothing matches', (_name, filter) => {
    expect(() => pineconeFilter({ not: filter })).toThrow('the filter matches nothing')
    expect(pineconeFilter({ or: [MYSTERY, { not: filter }] })).toEqual({
      $or: [{ genre: { $eq: 'mystery' } }],
    })
  })

  it('leaves the infinite numbers out of a list', () => {
    expect(pineconeFilter(INFINITE_IN_LIST.in)).toEqual({ year: { $in: [1965] } })
    expect(pineconeFilter(INFINITE_IN_LIST.nin)).toEqual({ year: { $nin: [1965] } })
  })

  it('refuses a date that is not valid', () => {
    const filter = { field: 'day', op: 'lte', value: new Date('x') } as unknown as Filter
    expect(() => pineconeFilter(filter)).toThrow('pinecone: the filter on day has no value.')
  })
})

describe('pinecone(), empty groups', () => {
  it.each(NOTHING)('gives no hits and sends no request for %s', async (_name, filter) => {
    const { bodies, provider } = recorded()
    expect(await provider.search('books', query(filter))).toEqual({
      hits: [],
      total: 0,
      totalExact: true,
      page: 2,
      perPage: 5,
      facets: {},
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
    expect(bodies).toHaveLength(2)
    expect(await provider.multiSearch([nothing, nothing])).toHaveLength(2)
    expect(bodies).toHaveLength(2)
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
      message: 'pinecone: the filter on genre has no value.',
    })
    expect(bodies).toEqual([])
    expect(() => pineconeFilter(filter)).toThrow('pinecone: the filter on genre has no value.')
  })
})
