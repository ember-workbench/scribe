import { describe, expect, it } from 'vitest'
import type { SearchResult } from '@scribe-ts/core'
import { pushHits } from '../src/push-hits.ts'
import { searchQueryParams } from '../src/query-params.ts'

describe('searchQueryParams', () => {
  const params = searchQueryParams<'genre' | 'author'>()

  it('names the query params of a controller', () => {
    expect(params.keys).toEqual(['q', 'page', 'refine'])
  })

  it('leaves the default values out of the URL', () => {
    expect(params.serialize({ q: '', page: 1, refinements: { genre: [] } })).toEqual({
      q: null,
      page: null,
      refine: null,
    })
  })

  it('leaves out a facet that has no list of values', () => {
    expect(params.serialize({ q: 'dune', page: 1, refinements: { genre: undefined } })).toEqual({
      q: 'dune',
      page: null,
      refine: null,
    })
  })

  it('reads back what it writes', () => {
    const state = { q: 'dune', page: 3, refinements: { genre: ['a,b', 'c:d'], author: ['X'] } }
    const url = params.serialize(state)
    expect(url).toEqual({ q: 'dune', page: 3, refine: JSON.stringify(state.refinements) })
    expect(params.parse(url)).toEqual(state)
  })

  it('reads a page as a string, and ignores values that are not valid', () => {
    expect(params.parse({ q: null, page: '2', refine: '{not json' })).toEqual({
      q: '',
      page: 2,
      refinements: {},
    })
    expect(params.parse({ page: 'x', refine: '{"genre":"fantasy","author":[1,"Y"]}' })).toEqual({
      q: '',
      page: 1,
      refinements: { author: ['Y'] },
    })
  })
})

describe('pushHits', () => {
  it('pushes the hits into the store as JSON:API resources, and gives the records', () => {
    const pushed: unknown[] = []
    const store = {
      push(document: unknown) {
        pushed.push(document)
        return ['record']
      },
    }
    const result = {
      hits: [
        { id: '1', document: { id: '1', title: 'Dune' }, score: 1, highlights: {}, raw: null },
      ],
    } as unknown as SearchResult<{ id: string; title: string }>
    expect(pushHits(store, 'book')(result)).toEqual(['record'])
    expect(pushed).toEqual([{ data: [{ type: 'book', id: '1', attributes: { title: 'Dune' } }] }])
  })
})
