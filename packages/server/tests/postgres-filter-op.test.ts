// A leaf filter whose `op` is not one of the eight valid ones is a `bad-query`, as in the other
// servers. The HTTP server refuses such an op in the query of a client, so this is a direct call of
// the provider with a hand-made query.
import { describe, expect, it } from 'vitest'
import { BOOKS_SCHEMA } from '../../conformance/src/index.ts'
import { postgresSearch, type Queryable } from '../src/index.ts'

const { vector: _vector, ...schema } = BOOKS_SCHEMA

/** Runs a query on a pool that records each statement and gives no rows. */
function statements(filter: unknown) {
  const calls: { text: string; params: unknown[] | undefined }[] = []
  const pool: Queryable = {
    query: (text, params) => {
      calls.push({ text, params })
      return Promise.resolve({ rows: [] })
    },
  }
  const provider = postgresSearch({
    pool,
    indexes: { books: { table: 'books', strategy: 'fts', schema } },
  })
  return { calls, search: provider.search('books', { q: '', perPage: 5, filter: filter as never }) }
}

const leaf = (op: unknown) => ({ field: 'genre', op, value: 'mystery' })
const valid = { field: 'genre', op: 'eq', value: 'x' }

// An op that is not valid. Four of them are names that every object has.
const badOps = ['nope', '__proto__', 'constructor', 'toString', 'hasOwnProperty', '', 42, undefined]

describe('a leaf filter with an op that is not valid', () => {
  it.each(badOps)('is an error, also in a group, for the op %j', async op => {
    for (const filter of [
      leaf(op),
      { not: leaf(op) },
      { and: [leaf(op)] },
      { and: [leaf(op), valid] },
      { or: [leaf(op)] },
    ]) {
      const { calls, search } = statements(filter)
      await expect(search).rejects.toMatchObject({
        kind: 'bad-query',
        message: `No operator ${String(op)}`,
        provider: 'postgres',
      })
      expect(calls).toEqual([])
    }
  })

  it('still writes the SQL of each valid op', async () => {
    const { calls, search } = statements({
      and: [
        { ...valid, op: 'neq' },
        { ...valid, op: 'in' },
      ],
    })
    await search
    expect(calls[1]?.text).toBe(
      'SELECT count(*) AS n FROM "books" t WHERE (t."genre" IS DISTINCT FROM $1 AND t."genre" = ANY($2))',
    )
  })
})
