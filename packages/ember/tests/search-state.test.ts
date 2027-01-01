import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  SearchError,
  defineIndex,
  type Doc,
  type SearchProvider,
  type SearchQuery,
  type SearchResult,
} from '@scribe-ts/core'
import { Machine } from '@switchyard-ts/core'
import { searchQueryParams } from '../src/query-params.ts'
import { SearchPhase, SearchState, type SearchOptions } from '../src/search-state.ts'

interface Book extends Doc {
  title: string
  genre: string
}
const books = defineIndex<Book>()({ name: 'books', searchable: ['title'], facets: ['genre'] })

/** A provider that answers each query when the test resolves it. */
class Manual implements SearchProvider {
  readonly name = 'manual'
  readonly supports = ['text', 'facets', 'filters'] as const
  calls: { query: SearchQuery; resolve(result: SearchResult): void; reject(e: unknown): void }[] =
    []
  search<T extends Doc>(_index: string, query: SearchQuery): Promise<SearchResult<T>> {
    return new Promise((resolve, reject) => {
      this.calls.push({ query, resolve: resolve as (r: SearchResult) => void, reject })
      query.signal?.addEventListener('abort', () => reject(query.signal?.reason))
    })
  }
  multiSearch(): Promise<SearchResult[]> {
    throw new Error('not used')
  }
  last() {
    const call = this.calls[this.calls.length - 1]
    if (!call) throw new Error('no call')
    return call
  }
}

const result = (titles: string[], total = titles.length): SearchResult => ({
  hits: titles.map((title, i) => ({
    id: String(i),
    document: { id: String(i), title, genre: 'g' },
    score: 1,
    highlights: {},
    raw: null,
  })),
  total,
  totalExact: true,
  page: 1,
  perPage: 2,
  facets: { genre: [{ value: 'g', count: total }] },
  tookMs: 0,
  raw: null,
})

const settle = () => vi.advanceTimersByTimeAsync(0)

describe('SearchState', () => {
  let provider: Manual
  let states: SearchState<Book, 'genre'>[]
  beforeEach(() => {
    vi.useFakeTimers()
    provider = new Manual()
    states = []
  })
  afterEach(() => {
    for (const state of states) state.cancel()
    vi.useRealTimers()
  })

  // A plain object is the parent. The render tests destroy a real component.
  const make = (options: Partial<SearchOptions<Book, 'genre'>> = {}) => {
    const state = new SearchState(
      {},
      { provider, index: books, debounce: 100, perPage: 2, ...options },
    )
    states.push(state)
    return state
  }

  it('browses at once, with the facets of the schema', async () => {
    const state = make()
    expect(state.status).toBe('loading')
    expect(provider.last().query).toMatchObject({ q: '', page: 1, perPage: 2, facets: ['genre'] })
    provider.last().resolve(result(['Dune', 'Emma'], 5))
    await settle()
    expect(state.status).toBe('ready')
    expect(state.hits.map(h => h.document.title)).toEqual(['Dune', 'Emma'])
    expect(state.total).toBe(5)
    expect(state.pageCount).toBe(3)
    expect(state.facets['genre']).toEqual([{ value: 'g', count: 5 }])
  })

  it('debounces the typed text, and starts again from page 1', async () => {
    const state = make()
    provider.last().resolve(result(['Dune']))
    await settle()
    state.setPage(2)
    provider.last().resolve(result(['Emma']))
    await settle()
    state.setQuery('du')
    state.setQuery('dun')
    expect(state.q).toBe('dun')
    await vi.advanceTimersByTimeAsync(99)
    expect(provider.calls).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(provider.calls).toHaveLength(3)
    expect(provider.last().query).toMatchObject({ q: 'dun', page: 1 })
  })

  it('keeps the last results while a new request runs, and aborts the old request', async () => {
    const state = make()
    provider.last().resolve(result(['Dune']))
    await settle()
    state.setPage(2)
    const old = provider.last()
    expect(state.isLoading).toBe(true)
    expect(state.status).toBe('loading')
    expect(state.hits.map(h => h.document.title)).toEqual(['Dune'])
    state.setPage(3)
    expect(old.query.signal?.aborted).toBe(true)
    await settle()
    expect(state.error).toBeNull()
    provider.last().resolve(result(['Emma']))
    await settle()
    expect(state.hits.map(h => h.document.title)).toEqual(['Emma'])
    expect(state.page).toBe(3)
  })

  it('shows the error of a failed search, and clears it on the next success', async () => {
    const state = make()
    provider.last().reject(new SearchError('auth', 'Bad key', { provider: 'manual', status: 401 }))
    await settle()
    expect(state.status).toBe('error')
    expect(state.error?.kind).toBe('auth')
    state.retry()
    provider.last().resolve(result([]))
    await settle()
    expect(state.status).toBe('ready')
    expect(state.error).toBeNull()
  })

  it('is empty only when the last search is done and found nothing', async () => {
    const state = make()
    expect(state.isEmpty).toBe(false)
    provider.last().resolve(result([]))
    await settle()
    expect(state.isEmpty).toBe(true)
    state.setPage(2)
    expect(state.isEmpty).toBe(false)
    provider.last().resolve(result(['Dune']))
    await settle()
    expect(state.isEmpty).toBe(false)
  })

  it('keeps its status in a Switchyard machine', async () => {
    const state = make()
    expect(state.machine).toBeInstanceOf(Machine)
    expect(state.machine.state).toBe(SearchPhase.Loading)
    provider.last().reject(new SearchError('auth', 'Bad key', { provider: 'manual' }))
    await settle()
    expect(state.machine.state).toBe(SearchPhase.Error)
    state.retry()
    expect(state.machine.state).toBe(SearchPhase.Loading)
    expect(state.isLoading).toBe(true)
    provider.last().resolve(result(['Emma']))
    await settle()
    expect(state.machine.state).toBe(SearchPhase.Ready)
    expect(state.isLoading).toBe(false)
  })

  it('gives a network SearchError for an error that is not a SearchError', async () => {
    const state = make()
    provider.last().reject(new TypeError('Failed to fetch'))
    await settle()
    expect(state.error?.kind).toBe('network')
    expect(state.error?.message).toBe('Failed to fetch')
  })

  it('gives the error of a search that throws before it gives a promise', async () => {
    const hooks = { begin: vi.fn(() => 'token'), end: vi.fn() }
    provider.search = () => {
      throw new TypeError('Not ready')
    }
    const state = make({ hooks })
    await settle()
    expect(state.status).toBe('error')
    expect(state.error?.kind).toBe('network')
    expect(state.error?.message).toBe('Not ready')
    expect(hooks.end).toHaveBeenCalledWith('token')
  })

  it('refines by facet values, with the filter of the host', async () => {
    const state = make({ filter: { field: 'year', op: 'gt', value: 1900 } })
    state.toggle('genre', 'fantasy')
    state.toggle('genre', 'mystery')
    expect(state.isRefined('genre', 'fantasy')).toBe(true)
    expect(provider.last().query.filter).toEqual({
      and: [
        { field: 'year', op: 'gt', value: 1900 },
        { field: 'genre', op: 'in', value: ['fantasy', 'mystery'] },
      ],
    })
    state.toggle('genre', 'fantasy')
    state.toggle('genre', 'mystery')
    expect(provider.last().query.filter).toEqual({ field: 'year', op: 'gt', value: 1900 })
  })

  it('sends no filter for a facet that has no list of values', () => {
    make({ refinements: { genre: undefined } })
    expect(provider.last().query.filter).toBeUndefined()
  })

  it('ignores a first refinement of a field that is not a facet', () => {
    // The keys of the `refine` query param are text of the user.
    const { refinements } = searchQueryParams<'genre'>().parse({
      refine: '{"genre":["g"],"title:=`x` || genre":["y"]}',
    })
    const state = make({ refinements })
    expect(state.refinements).toEqual({ genre: ['g'] })
    expect(provider.last().query.filter).toEqual({ field: 'genre', op: 'in', value: ['g'] })
  })

  it('keeps a first refinement of a facet of the `facets` option', () => {
    const plain = defineIndex<Book>()({ name: 'books', searchable: ['title'] })
    const state = new SearchState<Book, 'genre'>(
      {},
      { provider, index: plain, facets: ['genre'], refinements: { genre: ['g'] } },
    )
    states.push(state)
    expect(provider.last().query.filter).toEqual({ field: 'genre', op: 'in', value: ['g'] })
  })

  it('starts from the given query, page and refinements, and tells each change', async () => {
    const onChange = vi.fn()
    const state = make({ q: 'dune', page: 2, refinements: { genre: ['g'] }, onChange })
    // The first search comes from the arguments, so it changes nothing. A call here would
    // write to the URL while the component renders.
    expect(onChange).not.toHaveBeenCalled()
    expect(provider.last().query).toMatchObject({
      q: 'dune',
      page: 2,
      filter: { field: 'genre', op: 'in', value: ['g'] },
    })
    state.setPage(3)
    expect(onChange).toHaveBeenLastCalledWith({ q: 'dune', page: 3, refinements: { genre: ['g'] } })
  })

  it('calls the hooks around each request, and aborts on cancel', async () => {
    const hooks = { begin: vi.fn(() => 'token'), end: vi.fn() }
    const state = make({ hooks })
    const call = provider.last()
    expect(hooks.begin).toHaveBeenCalledTimes(1)
    state.cancel()
    await settle()
    expect(call.query.signal?.aborted).toBe(true)
    expect(hooks.end).toHaveBeenCalledWith('token')
  })

  it('ends the hook of a debounce that a new query replaces', async () => {
    const hooks = { begin: vi.fn(() => Symbol()), end: vi.fn() }
    const state = make({ hooks })
    state.setQuery('a')
    state.setQuery('ab')
    state.cancel()
    await settle()
    expect(hooks.end).toHaveBeenCalledTimes(hooks.begin.mock.calls.length)
  })
})
