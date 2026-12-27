// Empty groups, empty lists and missing values in a filter (`Filter` of @scribe-ts/core), on the
// `fts` strategy in PGlite.
import { PGlite } from '@electric-sql/pglite'
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm'
import { beforeAll, describe, expect, it } from 'vitest'
import type { Filter } from '@scribe-ts/core'
import { BOOKS, BOOKS_SCHEMA, type Book } from '../../conformance/src/index.ts'
import { EVERYTHING, NOTHING, NULL_IN_SQL, ONLY_MYSTERY } from '../../core/tests/empty-filters.ts'
import { postgresSearch, type Queryable } from '../src/index.ts'
import { loadBooks } from './conformance/books.ts'

const db = new PGlite({ extensions: { pg_trgm } })
const pool: Queryable = { query: (text, params) => db.query(text, params as unknown[]) }
const { vector: _vector, ...schema } = BOOKS_SCHEMA
const provider = postgresSearch({
  pool,
  indexes: { books: { table: 'books', strategy: 'fts', schema } },
})

beforeAll(() => loadBooks(pool), 60_000)

const ids = async (filter: Filter) => {
  const result = await provider.search('books', { q: '', filter, perPage: 100 })
  expect(result.total).toBe(result.hits.length)
  return result.hits.map(hit => hit.id).sort()
}
const books = (test: (book: Book) => boolean) =>
  BOOKS.filter(test)
    .map(book => book.id)
    .sort()

describe('postgresSearch, empty groups', () => {
  it.each(NOTHING)('matches nothing: %s', async (_name, filter) => {
    expect(await ids(filter)).toEqual([])
  })

  it.each(EVERYTHING)('matches each document: %s', async (_name, filter) => {
    expect(await ids(filter)).toEqual(books(() => true))
  })

  it.each(ONLY_MYSTERY)('keeps the other part: %s', async (_name, filter) => {
    expect(await ids(filter)).toEqual(books(book => book.genre === 'mystery'))
  })

  // A comparison with null matches nothing. Only `neq null` finds the documents with a value.
  it.each(NULL_IN_SQL)('matches nothing when the value is missing: %s', async (_name, filter) => {
    expect(await ids(filter)).toEqual([])
  })
})
