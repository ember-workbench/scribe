// A leaf filter whose `op` is not one of the eight valid ones. Before the health refactor (PR 37)
// a `switch` with no default gave no SQL for it, and its value was no parameter. The HTTP server
// refuses such an op before the provider, so this is a direct call of the provider with a
// hand-made query. The texts below are the statements of the old code.
import { describe, expect, it } from 'vitest'
import { BOOKS_SCHEMA } from '../../conformance/src/index.ts'
import { postgresSearch, type Queryable } from '../src/index.ts'

const { vector: _vector, ...schema } = BOOKS_SCHEMA

/** Runs a query on a pool that records each statement and gives no rows. */
async function statements(filter: unknown) {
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
  await provider.search('books', { q: '', perPage: 5, filter: filter as never })
  return calls
}

const leaf = (op: unknown) => ({ field: 'genre', op, value: 'mystery' })
const valid = { field: 'genre', op: 'eq', value: 'x' }

// An op that is not valid. Four of them are names that every object has.
const badOps = ['nope', '__proto__', 'constructor', 'toString', 'hasOwnProperty', '', 42, undefined]

describe('a leaf filter with an op that is not valid', () => {
  it.each(badOps)('gives an empty WHERE and no parameter for the op %j', async op => {
    const [select, count] = await statements(leaf(op))
    expect(select?.text).toContain('FROM "books" t WHERE \n')
    expect(select?.params).toEqual([5, 0])
    expect(count?.text).toBe('SELECT count(*) AS n FROM "books" t WHERE ')
    expect(count?.params).toEqual([])
  })

  it('gives "NOT undefined" for a not of it', async () => {
    const [select, count] = await statements({ not: leaf('constructor') })
    expect(select?.text).toContain('FROM "books" t WHERE (NOT undefined)\n')
    expect(count?.text).toBe('SELECT count(*) AS n FROM "books" t WHERE (NOT undefined)')
    expect(count?.params).toEqual([])
  })

  it('gives an empty condition in an and, and keeps the other conditions', async () => {
    const [select, count] = await statements({ and: [leaf('toString'), valid] })
    expect(select?.text).toContain('WHERE ( AND t."genre" = $1)\n')
    expect(select?.params).toEqual(['x', 5, 0])
    expect(count?.params).toEqual(['x'])
  })

  it('gives true for an and with only that condition', async () => {
    const [, count] = await statements({ and: [leaf('__proto__')] })
    expect(count?.text).toBe('SELECT count(*) AS n FROM "books" t WHERE (true)')
  })

  it('gives false for an or with only that condition', async () => {
    const [, count] = await statements({ or: [leaf('nope')] })
    expect(count?.text).toBe('SELECT count(*) AS n FROM "books" t WHERE (false)')
  })

  it('still writes the SQL of each valid op', async () => {
    const [, count] = await statements({
      and: [
        { ...valid, op: 'neq' },
        { ...valid, op: 'in' },
      ],
    })
    expect(count?.text).toBe(
      'SELECT count(*) AS n FROM "books" t WHERE (t."genre" IS DISTINCT FROM $1 AND t."genre" = ANY($2))',
    )
  })
})
