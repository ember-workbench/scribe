// The Postgres code with a client that records its calls: no database.
import type { ServerResponse } from 'node:http'
import { describe, expect, it } from 'vitest'
import { postgresSearch, postgresStore, sendWebResponse, type Queryable } from '../src/index.ts'

/** A pool with one client. `answer` gives the rows of a statement, or throws. */
function recorder(answer: (sql: string) => Record<string, unknown>[] = () => []) {
  const calls: { sql: string; params: unknown[] }[] = []
  let released = 0
  const query: Queryable['query'] = async (sql, params = []) => {
    calls.push({ sql, params })
    return { rows: answer(sql) }
  }
  const pool = {
    query,
    connect: async () => ({
      query,
      release() {
        if (++released > 1) throw new Error('released two times')
      },
    }),
  }
  return { pool, calls, released: () => released }
}

describe('a transaction of postgresStore', () => {
  it('gives the client back when BEGIN fails', async () => {
    const { pool, released } = recorder(() => {
      throw new Error('no connection')
    })
    await expect(postgresStore(pool).open()).rejects.toThrow('no connection')
    expect(released()).toBe(1)
  })

  it('does nothing in a rollback after a commit that failed', async () => {
    const { pool, calls, released } = recorder(sql => {
      if (sql === 'COMMIT') throw new Error('no commit')
      return []
    })
    const tx = await postgresStore(pool).open()
    await expect(tx.commit()).rejects.toThrow('no commit')
    await tx.rollback()
    expect(calls.map(call => call.sql)).toEqual(['BEGIN', 'COMMIT'])
    expect(released()).toBe(1)
  })

  it('fails for a reply that an other request with the client id already wrote', async () => {
    const replay = { status: 201, body: '{}', contentType: null, seq: null }
    const first = await postgresStore(recorder(() => [{ client_id: 'c' }]).pool).open()
    await first.saveReplay('ada', 'c', replay)
    const second = await postgresStore(recorder().pool).open()
    await expect(second.saveReplay('ada', 'c', replay)).rejects.toThrow('client id')
  })

  it('finds no entry for a sequence number that is too large', async () => {
    const { pool, calls } = recorder()
    expect(await postgresStore(pool).members('notes:1/99999999999999999999')).toEqual([])
    expect(calls[0]?.params).toEqual([])
  })
})

describe('the statements of postgresSearch', () => {
  it('has a place for each parameter, also in the facets of a hybrid query', async () => {
    const { pool, calls } = recorder(sql =>
      sql.startsWith('WITH') ? [{ doc: { id: 1 }, total: 1 }] : [],
    )
    const provider = postgresSearch({
      pool,
      indexes: {
        books: {
          table: 'books',
          strategy: 'hybrid',
          schema: { searchable: ['title'], facets: ['genre'], vector: 'embedding' },
        },
      },
    })
    await provider.search('books', {
      q: 'the dune',
      facets: ['genre'],
      filter: { field: 'genre', op: 'eq', value: 'sf' },
      semantic: { vector: [1, 0] },
    })
    expect(calls).toHaveLength(2)
    for (const { sql, params } of calls) {
      const used = new Set([...sql.matchAll(/\$(\d+)/g)].map(match => Number(match[1])))
      expect(used).toEqual(new Set(params.map((_, i) => i + 1)))
    }
    expect(calls[1]?.params).toEqual(['sf'])
  })
})

describe('sendWebResponse', () => {
  it('sends each cookie of the answer', async () => {
    const sent: Record<string, unknown> = {}
    const res = { setHeader: (name: string, value: unknown) => void (sent[name] = value), end() {} }
    const headers = new Headers({ 'x-a': '1' })
    headers.append('set-cookie', 'a=1')
    headers.append('set-cookie', 'b=2')
    await sendWebResponse(res as unknown as ServerResponse, new Response('x', { headers }))
    expect(sent['set-cookie']).toEqual(['a=1', 'b=2'])
    expect(sent['x-a']).toBe('1')
  })
})
