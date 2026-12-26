// A highlight that is not a string gives the TypeError of `text.split`, with the same message as
// before the health refactor (PR 35).
import { describe, expect, it } from 'vitest'
import { postgrest } from '../src/index.ts'

const answer = (highlights: unknown) =>
  JSON.stringify({
    hits: [{ id: '1', document: { id: '1' }, score: 1, highlights }],
    total: 1,
    totalExact: true,
    page: 1,
    perPage: 20,
    facets: {},
    tookMs: 1,
  })

const provider = (body: string) =>
  postgrest({
    url: 'https://db.test/rest/v1',
    fetch: () => Promise.resolve(new Response(body, { status: 200 })),
  })

describe('postgrest() with a highlight that is not a string', () => {
  it.each([5, { a: 1 }, true])('rejects with the old message for %j', async value => {
    const error = await provider(answer({ title: value }))
      .search('books', { q: 'a' })
      .catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(TypeError)
    expect((error as TypeError).message).toBe('text.split is not a function')
  })

  it('splits a highlight that is a string', async () => {
    const result = await provider(answer({ title: 'a\u0002b\u0003c' })).search('books', {
      q: 'a',
    })
    const highlights: Record<string, unknown> = result.hits[0]?.highlights ?? {}
    expect(highlights.title).toEqual([
      { text: 'a', match: false },
      { text: 'b', match: true },
      { text: 'c', match: false },
    ])
  })
})
