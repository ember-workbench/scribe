// Results that the adapter had before the health refactor (PR 30): the error type of a body or an
// index name that cannot be written, which error of a `multiSearch` rejects, and the order of the
// calls of `fetch` and `embed`.
import { describe, expect, it } from 'vitest'
import { SearchError } from '@scribe-ts/core'
import { pinecone } from '../src/index.ts'

const OK = JSON.stringify({ matches: [] })

function recorder() {
  const log: string[] = []
  const fetch = (url: string | URL | Request) => {
    log.push(`fetch ${String(url)}`)
    return Promise.resolve(new Response(OK, { status: 200 }))
  }
  return { log, fetch: fetch as typeof globalThis.fetch }
}

const vector = [1, 0]

describe('pinecone() errors of the request body', () => {
  it.each([
    ['a BigInt in the filter', 'books', { field: 'n', op: 'eq', value: 1n }],
    ['an index name with a lone surrogate', 'a\ud800', { field: 'n', op: 'eq', value: 1 }],
  ])('gives a network SearchError for %s', async (_name, index, filter) => {
    const { log, fetch } = recorder()
    const provider = pinecone({ baseUrl: 'http://p', fetch })
    const error = await provider
      .search(index, { q: '', semantic: { vector }, filter } as never)
      .catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(SearchError)
    expect((error as SearchError).kind).toBe('network')
    expect(log).toEqual([])
  })

  it('gives a network SearchError for a filter with a circular reference', async () => {
    const { fetch } = recorder()
    const value: Record<string, unknown> = {}
    value.self = value
    const provider = pinecone({ baseUrl: 'http://p', fetch })
    await expect(
      provider.search('books', {
        q: '',
        semantic: { vector },
        filter: { field: 'n', op: 'eq', value },
      } as never),
    ).rejects.toMatchObject({ kind: 'network' })
  })
})

describe('pinecone() multiSearch with two bad requests', () => {
  const text = { index: 'a', query: { q: '' } }
  const sort = { index: 'b', query: { q: 'x', sort: [{ field: 'y', direction: 'asc' }] } }
  const facets = { index: 'b', query: { q: 'x', facets: ['y'] } }
  const noQuery = { index: 'b', query: undefined }

  it.each([
    ['sort', sort],
    ['facets', facets],
    ['no query', noQuery],
  ])(
    'rejects with the text error of the first request, and a later request with %s',
    async (_n, later) => {
      const { fetch } = recorder()
      const provider = pinecone({ baseUrl: 'http://p', fetch })
      const error = await provider.multiSearch([text, later] as never).catch((c: unknown) => c)
      expect((error as Error).message).toContain('does not support text')
    },
  )

  it('rejects with the sort error of the first request, and a later request with no query', async () => {
    const { fetch } = recorder()
    const provider = pinecone({ baseUrl: 'http://p', fetch })
    const error = await provider.multiSearch([sort, noQuery] as never).catch((c: unknown) => c)
    expect((error as Error).message).toContain('does not support sort')
  })
})

describe('pinecone() order of the calls of a multiSearch', () => {
  it('sends the request of a query with a vector before the embed call of a later query', async () => {
    const { log, fetch } = recorder()
    const embed = (text: string) => {
      log.push(`embed ${text}`)
      return Promise.resolve(vector)
    }
    const provider = pinecone({ baseUrl: 'http://p', fetch, embed })
    await provider.multiSearch([
      { index: 'a', query: { q: '', semantic: { vector } } },
      { index: 'b', query: { q: 'words' } },
    ])
    expect(log).toEqual(['fetch http://p/a/query', 'embed words', 'fetch http://p/b/query'])
  })
})
