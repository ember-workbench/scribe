// Empty groups, empty lists and missing values in a filter (`Filter` of @scribe-ts/core).
import { describe, expect, it } from 'vitest'
import type { Filter } from '@scribe-ts/core'
import { EVERYTHING, NO_VALUE, NOTHING, ONLY_MYSTERY } from '../../core/tests/empty-filters.ts'
import { local, matches } from '../src/index.ts'

const docs = [
  { id: '1', title: 'One', genre: 'mystery' },
  { id: '2', title: 'Two', genre: 'fantasy' },
  { id: '3', title: 'Three' },
]
const indexes = { books: { schema: { searchable: ['title'], facets: ['genre'] }, docs } }

describe.each(['orama', 'minisearch'] as const)('local (%s), empty groups', engine => {
  const search = (filter: Filter) => local({ engine, indexes }).search('books', { q: '', filter })
  const ids = async (filter: Filter) => (await search(filter)).hits.map(hit => hit.id)

  it.each(NOTHING)('matches nothing: %s', async (_name, filter) => {
    expect(await ids(filter)).toEqual([])
  })

  it.each(EVERYTHING)('matches each document: %s', async (_name, filter) => {
    expect(await ids(filter)).toEqual(['1', '2', '3'])
  })

  it.each(ONLY_MYSTERY)('keeps the other part: %s', async (_name, filter) => {
    expect(await ids(filter)).toEqual(['1'])
  })

  it.each(NO_VALUE)('refuses a filter with no value: %s', async (_name, filter) => {
    await expect(search(filter)).rejects.toMatchObject({
      kind: 'bad-query',
      message: 'local: the filter on genre has no value.',
    })
  })
})

it('matches() refuses a filter with no value', () => {
  const filter = { field: 'owner', op: 'eq', value: undefined } as unknown as Filter
  expect(() => matches({ id: '1' }, filter)).toThrow('local: the filter on owner has no value.')
})
