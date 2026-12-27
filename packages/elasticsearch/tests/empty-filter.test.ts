// Empty groups, empty lists and missing values in a filter (`Filter` of @scribe-ts/core).
import { describe, expect, it } from 'vitest'
import type { Filter } from '@scribe-ts/core'
import {
  EVERYTHING,
  MYSTERY,
  NO_VALUE,
  NOTHING,
  ONLY_MYSTERY,
} from '../../core/tests/empty-filters.ts'
import { elasticsearch, filterQuery } from '../src/index.ts'

type Query = Record<string, unknown>
type Bool = Partial<Record<'filter' | 'should' | 'must_not', Query[]>>

const keyword = (field: string) => field
const translate = (filter: Filter) => filterQuery(filter, keyword)

/**
 * True when a document of the genre `genre` matches. It takes only the queries whose meaning the
 * documentation gives, so a `bool` with an empty list is an error.
 */
function test(query: Query, genre: string): boolean {
  const [[kind, body]] = Object.entries(query) as [[string, unknown]]
  if (kind === 'match_all') return true
  if (kind === 'match_none') return false
  if (kind === 'term') return (body as { genre: string }).genre === genre
  if (kind !== 'bool') throw new Error(`No query ${kind}`)
  const { filter, should, must_not } = body as Bool
  for (const list of [filter, should, must_not])
    if (list?.length === 0) throw new Error('A bool has an empty list')
  return (
    (filter ?? []).every(part => test(part, genre)) &&
    (!should || should.some(part => test(part, genre))) &&
    !(must_not ?? []).some(part => test(part, genre))
  )
}

const genres = (filter: Filter) => ['mystery', 'fantasy'].filter(g => test(translate(filter), g))

describe('filterQuery, empty groups', () => {
  it('uses match_none and match_all', () => {
    expect(translate({ or: [] })).toEqual({ match_none: {} })
    expect(translate({ field: 'genre', op: 'in', value: [] })).toEqual({ match_none: {} })
    expect(translate({ and: [] })).toEqual({ match_all: {} })
    const everything = { bool: { must_not: [{ match_none: {} }] } }
    expect(translate({ not: { or: [] } })).toEqual(everything)
    expect(translate({ field: 'genre', op: 'nin', value: [] })).toEqual(everything)
  })

  it.each(NOTHING)('matches nothing: %s', (_name, filter) => {
    expect(genres(filter)).toEqual([])
  })

  it.each(EVERYTHING)('matches each document: %s', (_name, filter) => {
    expect(genres(filter)).toEqual(['mystery', 'fantasy'])
  })

  it.each(ONLY_MYSTERY)('keeps the other part: %s', (_name, filter) => {
    expect(genres(filter)).toEqual(genres(MYSTERY))
  })
})

describe('elasticsearch(), empty groups', () => {
  const none = { match_none: {} }
  const vector = [1, 0]

  it.each(['elasticsearch', 'opensearch'] as const)(
    'puts match_none in each part of a search (%s)',
    async flavor => {
      const bodies: string[] = []
      const fetch = ((_url: unknown, init: RequestInit) => {
        bodies.push(String(init.body))
        return Promise.resolve(new Response('{}'))
      }) as typeof globalThis.fetch
      const provider = elasticsearch({ baseUrl: '', flavor, fetch })
      const filter: Filter = { or: [] }
      await provider.search('books', { q: 'dune', filter })
      await provider.search('books', { q: '', semantic: { vector }, filter })
      await provider.search('books', { q: 'dune', semantic: { vector }, filter })
      const [text = '', near = '', hybrid = ''] = bodies
      expect(JSON.parse(text).query.bool.filter).toEqual([none])
      const count = (body: string) => body.split(JSON.stringify(none)).length - 1
      expect([text, near, hybrid].map(count)).toEqual([1, 1, 2])
    },
  )

  it.each(NO_VALUE)('refuses a filter with no value: %s', async (_name, filter) => {
    for (const flavor of ['elasticsearch', 'opensearch'] as const) {
      const fetch = () => Promise.reject(new Error('sent'))
      const search = elasticsearch({ baseUrl: '', flavor, fetch }).search('b', { q: '', filter })
      await expect(search).rejects.toMatchObject({
        kind: 'bad-query',
        message: `${flavor}: the filter on genre has no value.`,
        provider: flavor,
      })
    }
  })
})
