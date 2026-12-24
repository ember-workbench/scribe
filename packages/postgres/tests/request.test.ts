// What the adapter reads, and when. Before the health refactor (PR 41) `options.headers` was read
// at each request, and the body was built before the `try` of the fetch.
import { describe, expect, it } from 'vitest'
import { SearchError } from '@scribe-ts/core'
import { postgres, type PostgresOptions } from '../src/index.ts'

const ANSWER = JSON.stringify({
  data: [{ type: 'search-results', id: '1', attributes: { hits: [], total: 0 } }],
})

/** A fetch that keeps the headers of each request. */
function recorder() {
  const sent: Headers[] = []
  const fetch = (_input: RequestInfo | URL, init?: RequestInit) => {
    sent.push(new Headers(init?.headers))
    return Promise.resolve(new Response(ANSWER, { status: 200 }))
  }
  return { sent, fetch }
}

describe('postgres() reads options.headers at each request', () => {
  it('sees a headers object that the caller replaced', async () => {
    const { sent, fetch } = recorder()
    const options: PostgresOptions = { url: 'http://app.test', fetch, headers: { x: '1' } }
    const provider = postgres(options)
    await provider.search('books', { q: 'a' })
    options.headers = { x: '2' }
    await provider.search('books', { q: 'a' })
    expect(sent.map(headers => headers.get('x'))).toEqual(['1', '2'])
  })

  it('sees a headers getter that changes', async () => {
    const { sent, fetch } = recorder()
    let token = 1
    const options: PostgresOptions = {
      url: 'http://app.test',
      fetch,
      get headers() {
        return { tok: String(token++) }
      },
    }
    const provider = postgres(options)
    await provider.search('books', { q: 'a' })
    await provider.search('books', { q: 'a' })
    expect(sent.map(headers => headers.get('tok'))).toEqual(['1', '2'])
  })

  it('keeps a change in place of the same headers object', async () => {
    const { sent, fetch } = recorder()
    const headers: Record<string, string> = { x: '1' }
    const provider = postgres({ url: 'http://app.test', fetch, headers })
    await provider.search('books', { q: 'a' })
    headers.x = '2'
    await provider.search('books', { q: 'a' })
    expect(sent.map(h => h.get('x'))).toEqual(['1', '2'])
  })

  it('turns an error of the headers getter into a network error', async () => {
    const { fetch } = recorder()
    const provider = postgres({
      url: 'http://app.test',
      fetch,
      get headers(): Record<string, string> {
        throw new Error('no token')
      },
    })
    await expect(provider.search('books', { q: 'a' })).rejects.toMatchObject({ kind: 'network' })
  })
})

describe('postgres() builds the body before the try of the fetch', () => {
  it('rejects with the TypeError for a later request with no query', async () => {
    const { sent, fetch } = recorder()
    const provider = postgres({ url: 'http://app.test', fetch })
    const requests = [
      { index: 'a', query: { q: 'x', signal: new AbortController().signal } },
      { index: 'b', query: undefined },
    ] as never
    const error = await provider.multiSearch(requests).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(TypeError)
    expect(error).not.toBeInstanceOf(SearchError)
    expect(sent).toEqual([])
  })

  it('still gives a network error for a query that JSON cannot write', async () => {
    const { fetch } = recorder()
    const provider = postgres({ url: 'http://app.test', fetch })
    await expect(
      provider.search('books', { q: 'a', filter: { field: 'n', op: 'eq', value: 1n } } as never),
    ).rejects.toMatchObject({ kind: 'network' })
  })
})
