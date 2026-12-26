// The adapter calls `options.fetch` as a plain function, with no receiver (`this` is undefined),
// as before the health refactor (PR 34). The `fetch` of a browser refuses another receiver with
// "Illegal invocation", so `meilisearch({ fetch: window.fetch })` must work.
import { describe, expect, it } from 'vitest'
import { meilisearch } from '../src/index.ts'

const EMPTY = { hits: [], totalHits: 0, page: 1, hitsPerPage: 20, processingTimeMs: 1 }
const MULTI = { results: [{ ...EMPTY, indexUid: 'books' }] }

/** A fetch that checks its receiver, as the native fetch does. */
function strictFetch(body: unknown) {
  const receivers: unknown[] = []
  const fetch = function (this: unknown) {
    receivers.push(this)
    if (this !== undefined) throw new TypeError('Illegal invocation')
    return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }))
  }
  return { receivers, fetch: fetch as unknown as typeof globalThis.fetch }
}

describe('meilisearch() with a fetch that checks its receiver', () => {
  it('searches with no receiver', async () => {
    const { receivers, fetch } = strictFetch(EMPTY)
    const provider = meilisearch({ baseUrl: 'http://m:7700', fetch })
    await expect(provider.search('books', { q: 'dune' })).resolves.toMatchObject({ total: 0 })
    expect(receivers).toEqual([undefined])
  })

  it('searches many indexes with no receiver', async () => {
    const { receivers, fetch } = strictFetch(MULTI)
    const provider = meilisearch({ baseUrl: 'http://m:7700', fetch })
    await provider.multiSearch([{ index: 'books', query: { q: 'dune' } }])
    expect(receivers).toEqual([undefined])
  })
})
