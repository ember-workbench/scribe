// Which error a `multiSearch` with two bad requests rejects with, as before the health refactor
// (PR 33): the parameters of a request are read in the tick of the call, unless the request waits
// for an `embed` call.
import { describe, expect, it } from 'vitest'
import { typesense } from '../src/index.ts'

const fetch = (() =>
  Promise.resolve(new Response('{}', { status: 200 }))) as typeof globalThis.fetch
const provider = typesense({ baseUrl: 'http://t', apiKey: 'k', fetch })
const noQuery = { index: 'b', query: undefined }

describe('typesense() multiSearch with two bad requests', () => {
  it('rejects with the error of the first request, a filter that is not valid', async () => {
    const error = await provider
      .multiSearch([{ index: 'a', query: { q: 'x', filter: 5 } }, noQuery] as never)
      .catch((caught: unknown) => caught)
    expect((error as Error).message).toContain("Cannot use 'in' operator")
  })

  it('rejects with the error of the first request, a vector that the adapter cannot make', async () => {
    const error = await provider
      .multiSearch([{ index: 'a', query: { q: 'x', semantic: { ratio: 1 } } }, noQuery] as never)
      .catch((caught: unknown) => caught)
    expect((error as Error).message).toBe('typesense does not support vector.')
  })

  it('rejects with the error of the first request, with a given vector', async () => {
    const error = await provider
      .multiSearch([
        { index: 'a', query: { q: 'x', filter: 5, semantic: { vector: [1] } } },
        noQuery,
      ] as never)
      .catch((caught: unknown) => caught)
    expect((error as Error).message).toContain("Cannot use 'in' operator")
  })

  it('rejects with the error of the second request when the first waits for embed', async () => {
    const embedded = typesense({
      baseUrl: 'http://t',
      fetch,
      embed: () => Promise.resolve([1]),
    })
    const error = await embedded
      .multiSearch([{ index: 'a', query: { q: 'x', semantic: { ratio: 1 } } }, noQuery] as never)
      .catch((caught: unknown) => caught)
    expect((error as Error).message).toContain("reading 'fields'")
  })
})
