// The Postgres code with a client that records its calls: no database.
import type { ServerResponse } from 'node:http'
import { describe, expect, it } from 'vitest'
import {
  meilisearchEngine,
  postgresSearch,
  postgresStore,
  sendWebResponse,
  type Queryable,
} from '../src/index.ts'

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

  it('writes an SQL null, not the JSON null, for a missing row or user', async () => {
    const { pool, calls } = recorder(() => [{ seq: 1, id: 7 }])
    const tx = await postgresStore(pool).open()
    const change = { model: 'note', objectId: '1', op: 'create' } as const
    await tx.append({
      command: 'note.create',
      scope: 'notes:1',
      group: null,
      actor: null,
      clientId: null,
      changes: [{ ...change, before: null, after: { a: 1 }, versionBefore: null, versionAfter: 1 }],
    })
    expect(calls[2]?.params).toEqual(['notes:1', 1, 'note.create', null, null, null])
    expect(calls[3]?.params).toEqual([7, 'note', '1', 'create', null, '{"a":1}', null, 1])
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

describe('the page of postgresSearch', () => {
  const HIT = { doc: { id: 1, title: 'Dune' }, score: 0.5, total: 9, _h_title: '\u0002Dune\u0003' }
  const search = async (query: object, rows: (sql: string) => Record<string, unknown>[]) => {
    const { pool, calls } = recorder(rows)
    const schema = { searchable: ['title'], vector: 'embedding' }
    const indexes = { books: { table: 'books', strategy: 'hybrid' as const, schema } }
    const result = await postgresSearch({ pool, indexes }).search('books', { q: '', ...query })
    return { result, sql: calls.map(call => call.sql) }
  }
  const semantic = { vector: [1, 0] }

  it('mixes two lists for words and a vector, and takes the total from the rows', async () => {
    const { result, sql } = await search({ q: 'dune', semantic }, () => [HIT])
    expect(sql).toHaveLength(1)
    expect(sql[0]).toMatch(/^WITH kw AS/)
    expect(result.total).toBe(9)
    expect(result.hits[0]?.highlights).toEqual({ title: [{ text: 'Dune', match: true }] })
  })

  it('counts on page 1 for a hybrid page after the last one', async () => {
    let calls = 0
    const { result } = await search({ q: 'dune', semantic, page: 5 }, () =>
      ++calls === 1 ? [] : [HIT],
    )
    expect([result.total, result.hits, result.page]).toEqual([9, [], 5])
  })

  it('counts with a statement of its own, and has no highlights, for a vector only', async () => {
    const { result, sql } = await search({ semantic }, text =>
      text.includes('count(*) AS n') ? [{ n: '4' }] : [HIT],
    )
    expect(sql).toHaveLength(2)
    expect(result.total).toBe(4)
    expect(result.hits[0]?.highlights).toEqual({})
  })
})

describe('the total of postgresSearch', () => {
  it('counts the matched set for words with no vector', async () => {
    const { pool } = recorder(sql =>
      sql.includes('count(*) AS n') ? [{ n: '4' }] : [{ doc: { id: 1 }, score: 1, total: 9 }],
    )
    const schema = { searchable: ['title'] }
    const indexes = { books: { table: 'books', strategy: 'fts' as const, schema } }
    const result = await postgresSearch({ pool, indexes }).search('books', { q: 'dune' })
    expect(result.total).toBe(4)
  })
})

describe('meilisearchEngine', () => {
  const engine = (status: string, wait?: boolean) => {
    const urls: string[] = []
    const meili = meilisearchEngine({
      url: 'http://m/',
      apiKey: 'k',
      index: 'b',
      ...(wait === undefined ? {} : { wait }),
      fetch: async input => {
        urls.push(String(input))
        return Response.json({ taskUid: 3, status })
      },
    })
    return { meili, urls }
  }

  it('throws for a task that was canceled, with no error of the engine', async () => {
    const { meili, urls } = engine('canceled')
    await expect(meili.delete(['1'])).rejects.toThrow('meilisearch: task 3 canceled: ')
    expect(urls).toEqual(['http://m/indexes/b/documents/delete-batch', 'http://m/tasks/3'])
  })

  it('does not read the task with wait: false', async () => {
    const { meili, urls } = engine('failed', false)
    await meili.delete(['1'])
    expect(urls).toHaveLength(1)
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
