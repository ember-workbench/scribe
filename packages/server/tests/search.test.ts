// The search suite of `@scribe-ts/conformance` on the `fts` strategy, in PGlite (pg_trgm, no
// pgvector): on the provider, and on `POST /search-results` of the conformance app. The vector
// and hybrid cases run on real Postgres in `pnpm conformance` (servers.d/node-postgres.json).
import { PGlite } from '@electric-sql/pglite'
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm'
import { beforeAll, describe, expect, it } from 'vitest'
import {
  BOOKS_SCHEMA,
  endpointProvider,
  httpClient,
  searchCases,
  searchEndpointCases,
} from '../../conformance/src/index.ts'
import { postgresSearch, type Queryable } from '../src/index.ts'
import { conformanceServer, maySearch } from './conformance/app.ts'
import { loadBooks } from './conformance/books.ts'

const db = new PGlite({ extensions: { pg_trgm } })
const pool: Queryable = { query: (text, params) => db.query(text, params as unknown[]) }
const { vector: _vector, ...schema } = BOOKS_SCHEMA
const provider = postgresSearch({
  pool,
  indexes: { books: { table: 'books', strategy: 'fts', schema } },
})

beforeAll(() => loadBooks(pool), 60_000)

describe('postgresSearch (fts)', () => {
  for (const testCase of searchCases())
    if (testCase.requires.every(feature => provider.supports.includes(feature)))
      it(testCase.name, () => testCase.run(provider))

  it('has the features of the fts strategy', () => {
    expect([...provider.supports].sort()).toEqual(
      ['facets', 'filters', 'highlight', 'sort', 'text', 'typo'].sort(),
    )
  })

  it('refuses a vector query with an unsupported SearchError', async () => {
    await expect(
      provider.search('books', { q: '', semantic: { vector: [1, 0] } }),
    ).rejects.toMatchObject({ kind: 'unsupported' })
  })
})

describe('POST /search-results on postgresSearch', () => {
  const app = conformanceServer({ search: { books: { provider, schema, allowed: maySearch } } })
  const client = httpClient('http://test/scribe', request => app.fetch(request))
  for (const testCase of searchEndpointCases()) it(testCase.name, () => testCase.run(client))
  const endpoint = endpointProvider(client, provider.supports)
  for (const testCase of searchCases())
    if (testCase.requires.every(feature => provider.supports.includes(feature)))
      it(testCase.name, () => testCase.run(endpoint))
})

describe('a policy filter on a column that the client cannot use', () => {
  // `genre` is not a facet here, so the client cannot filter on it. The policy hook can.
  const clientSchema = { ...schema, facets: ['author'] as const }
  const policed = postgresSearch({
    pool,
    indexes: {
      books: {
        table: 'books',
        strategy: 'fts',
        schema: { ...clientSchema, filterable: ['genre'] },
      },
    },
  })
  const app = conformanceServer({
    search: {
      books: {
        provider: policed,
        schema: clientSchema,
        filter: () => ({ field: 'genre', op: 'eq', value: 'mystery' }),
      },
    },
  })
  const client = httpClient('http://test/scribe', request => app.fetch(request))
  const search = (query: Record<string, unknown>) =>
    client.request('POST', '/search-results', {
      body: { data: [{ type: 'searches', attributes: { index: 'books', query } }] },
    })

  it('joins the policy filter, so only the allowed rows come back', async () => {
    const response = await search({ q: '', perPage: 100 })
    expect(response.status).toBe(200)
    const body = response.body as { data: { attributes: { hits: { id: string }[] } }[] }
    expect(body.data[0]?.attributes.hits.map(hit => hit.id).sort()).toEqual(
      ['13', '14', '15', '16', '17'].sort(),
    )
  })

  it('still refuses that column in the filter of the client', async () => {
    const response = await search({ q: '', filter: { field: 'genre', op: 'eq', value: 'x' } })
    expect(response.status).toBe(422)
  })
})
