import { createHmac } from 'node:crypto'
import {
  SearchError,
  type Doc,
  type Feature,
  type SearchQuery,
  type SearchProvider,
  type SearchRequest,
  type SearchResult,
} from '@scribe-ts/core'
import { MEDIA_TYPE } from '@scribe-ts/protocol'
import { ensure, ensureEqual } from './check'
import type { ConformanceClient, ConformanceResponse, Json } from './client'
import { at } from './command-requests'

/**
 * A `SearchProvider` on the search endpoint of a command server (`POST /search-results`). The
 * suite runs `searchCases()` through it, so each server passes the same search cases as each
 * adapter. `features` comes from the server entry of the suite.
 */
export function endpointProvider(
  client: ConformanceClient,
  features: readonly Feature[],
): SearchProvider {
  const provider: SearchProvider = {
    name: 'endpoint',
    supports: features,
    async search<T extends Doc = Doc>(index: string, query: SearchQuery) {
      const [result] = await provider.multiSearch([{ index, query }])
      if (!result) throw new SearchError('engine', 'No result', { provider: 'endpoint' })
      // The endpoint gives the documents of the index, so they have the type of the caller.
      return result as SearchResult<T>
    },
    async multiSearch(requests: SearchRequest[]): Promise<SearchResult[]> {
      const response = await client.request('POST', '/search-results', {
        body: searchBody(requests),
      })
      if (response.status !== 200) {
        const code = at(response.body, 'errors', 0, 'code')
        throw new SearchError(
          code === 'unsupported' ? 'unsupported' : SearchError.kindOf(response.status),
          String(at(response.body, 'errors', 0, 'title') ?? `HTTP ${response.status}`),
          { provider: 'endpoint', status: response.status, raw: response.body },
        )
      }
      return list(at(response.body, 'data')).map(item => {
        const attributes = at(item, 'attributes') as unknown as Omit<SearchResult, 'raw'>
        return {
          ...attributes,
          hits: attributes.hits.map(hit => ({ ...hit, raw: hit })),
          raw: item,
        }
      })
    },
  }
  return provider
}

function searchBody(requests: SearchRequest[]) {
  return {
    data: requests.map(({ index, query }) => {
      // The signal does not go over the wire.
      const { signal: _signal, ...rest } = query
      return { type: 'searches', attributes: { index, query: rest } }
    }),
  }
}

function list(value: Json | undefined): Json[] {
  return Array.isArray(value) ? value : []
}

function expectError(response: ConformanceResponse, status: number, code: string, what: string) {
  ensureEqual(
    response.status,
    status,
    `${what}: HTTP status (body ${JSON.stringify(response.body)})`,
  )
  const errors = list(at(response.body, 'errors'))
  ensure(errors.length > 0, `${what}: the body has an errors list`)
  ensureEqual(at(errors[0], 'code'), code, `${what}: errors[0].code`)
  return errors
}

/** One case of the search endpoint or of the token route, over HTTP. */
export interface EndpointCase {
  name: string
  run(client: ConformanceClient): Promise<void>
}

/** The cases of `POST /search-results` that the shared search cases do not cover. */
export function searchEndpointCases(): EndpointCase[] {
  const search = (client: ConformanceClient, requests: SearchRequest[], user?: 'bob') =>
    client.request('POST', '/search-results', {
      body: searchBody(requests),
      ...(user ? { user } : {}),
    })
  return [
    {
      name: 'answers one search-results resource for each search, in order',
      async run(client) {
        const response = await search(client, [
          { index: 'books', query: { q: 'Dracula' } },
          { index: 'books', query: { q: 'Hobbit' } },
        ])
        ensureEqual(response.status, 200, 'HTTP status')
        ensure(
          (response.headers.get('content-type') ?? '').startsWith(MEDIA_TYPE),
          `content type is ${MEDIA_TYPE}`,
        )
        const data = list(at(response.body, 'data'))
        ensureEqual(
          data.map(item => [at(item, 'type'), at(item, 'id')]),
          [
            ['search-results', '0'],
            ['search-results', '1'],
          ],
          'the type and id of each result',
        )
        ensureEqual(
          data.map(item => at(item, 'attributes', 'hits', 0, 'id')),
          ['24', '18'],
          'the first hit of each result',
        )
      },
    },
    {
      name: 'refuses an index that does not exist, and points at it',
      async run(client) {
        const errors = expectError(
          await search(client, [
            { index: 'books', query: { q: 'Dune' } },
            { index: 'no-such-index', query: { q: 'Dune' } },
          ]),
          404,
          'not-found',
          'a search of no-such-index',
        )
        ensureEqual(at(errors[0], 'source', 'pointer'), '/data/1/attributes/index', 'the pointer')
      },
    },
    {
      name: 'refuses a filter or a sort on a field that the index does not have',
      async run(client) {
        expectError(
          await search(client, [
            {
              index: 'books',
              query: { q: '', filter: { field: 'colour', op: 'eq', value: 'red' } },
            },
          ]),
          422,
          'invalid-arguments',
          'a filter on colour',
        )
        expectError(
          await search(client, [
            { index: 'books', query: { q: '', sort: [{ field: 'colour', direction: 'asc' }] } },
          ]),
          422,
          'invalid-arguments',
          'a sort on colour',
        )
      },
    },
    {
      name: 'refuses a search when the policy hook of the index gives nothing',
      async run(client) {
        expectError(
          await search(client, [{ index: 'books', query: { q: 'Dune' } }], 'bob'),
          403,
          'forbidden',
          'a search of Bob',
        )
      },
    },
  ]
}

/** The keys of the token minting of the conformance app (docs/protocol.md). */
export const TOKEN_KEYS = {
  typesense: 'conformance-typesense-key',
  meilisearch: 'conformance-meili-key',
  meilisearchUid: '00000000-0000-4000-8000-000000000001',
  algolia: 'conformance-algolia-key',
} as const

const now = () => Math.floor(Date.now() / 1000)

function mint(client: ConformanceClient, provider: string, index: string, user?: 'ada' | 'bob') {
  return client.request('POST', '/search-tokens', {
    body: { data: { type: 'search-tokens', attributes: { provider, index } } },
    ...(user ? { user } : {}),
  })
}

async function minted(
  client: ConformanceClient,
  provider: string,
  user: 'ada' | 'bob' = 'ada',
): Promise<string> {
  const response = await mint(client, provider, 'books', user)
  ensureEqual(
    response.status,
    201,
    `a ${provider} token: HTTP status (body ${JSON.stringify(response.body)})`,
  )
  ensureEqual(at(response.body, 'data', 'type'), 'search-tokens', 'the type')
  ensureEqual(at(response.body, 'data', 'id'), `${provider}:books:${user}`, 'the id')
  ensureEqual(at(response.body, 'data', 'attributes', 'provider'), provider, 'the provider')
  ensureEqual(at(response.body, 'data', 'attributes', 'index'), 'books', 'the index')
  const expiresAt = Date.parse(String(at(response.body, 'data', 'attributes', 'expiresAt')))
  ensure(expiresAt > Date.now(), 'expiresAt is in the future')
  const token = at(response.body, 'data', 'attributes', 'token')
  ensure(typeof token === 'string' && token.length > 0, 'the token is a string')
  return token
}

/** True when a filter string of an engine names the field `owner` and the user, and no other user. */
function ownerFilter(filter: unknown, user: string): boolean {
  const other = user === 'ada' ? 'bob' : 'ada'
  return (
    typeof filter === 'string' &&
    /owner/.test(filter) &&
    new RegExp(`\\b${user}\\b`).test(filter) &&
    !new RegExp(`\\b${other}\\b`).test(filter)
  )
}

/**
 * The cases of `POST /search-tokens`. Each case decodes the token and checks its signature with
 * the key of the conformance app, because a token with a bad signature fails only at the engine.
 *
 * - Typesense: https://typesense.org/docs/latest/api/api-keys.html#generate-scoped-search-key
 * - Meilisearch: https://www.meilisearch.com/docs/learn/security/generate_tenant_token_scratch
 * - Algolia: https://www.algolia.com/doc/libraries/sdk/methods/search/generate-secured-api-key
 */
export function tokenCases(): EndpointCase[] {
  return [
    {
      name: 'mints a Typesense scoped key with the policy filter',
      async run(client) {
        const decoded = Buffer.from(await minted(client, 'typesense'), 'base64').toString('utf8')
        const digest = decoded.slice(0, 44)
        const prefix = decoded.slice(44, 48)
        const json = decoded.slice(48)
        ensureEqual(prefix, TOKEN_KEYS.typesense.slice(0, 4), 'the key prefix')
        ensureEqual(
          digest,
          createHmac('sha256', TOKEN_KEYS.typesense).update(json).digest('base64'),
          'the HMAC digest',
        )
        const params = JSON.parse(json) as { filter_by?: unknown; expires_at?: unknown }
        ensure(ownerFilter(params.filter_by, 'ada'), `filter_by names Ada: ${json}`)
        ensure(Number(params.expires_at) > now(), 'expires_at is in the future')
      },
    },
    {
      name: 'mints a Meilisearch tenant token with the policy filter',
      async run(client) {
        const [header = '', payload = '', signature = ''] = (
          await minted(client, 'meilisearch')
        ).split('.')
        const decode = (part: string) =>
          JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as Record<string, unknown>
        ensureEqual(decode(header)['alg'], 'HS256', 'the JWT alg')
        ensureEqual(
          signature,
          createHmac('sha256', TOKEN_KEYS.meilisearch)
            .update(`${header}.${payload}`)
            .digest('base64url'),
          'the JWT signature',
        )
        const claims = decode(payload) as {
          apiKeyUid?: unknown
          exp?: unknown
          searchRules?: { books?: { filter?: unknown } }
        }
        ensureEqual(claims.apiKeyUid, TOKEN_KEYS.meilisearchUid, 'apiKeyUid')
        ensure(Number(claims.exp) > now(), 'exp is in the future')
        ensure(
          ownerFilter(claims.searchRules?.books?.filter, 'ada'),
          `searchRules.books.filter names Ada: ${JSON.stringify(claims.searchRules)}`,
        )
      },
    },
    {
      name: 'mints an Algolia secured key with the policy filter',
      async run(client) {
        const decoded = Buffer.from(await minted(client, 'algolia'), 'base64').toString('utf8')
        const digest = decoded.slice(0, 64)
        const query = decoded.slice(64)
        ensureEqual(
          digest,
          createHmac('sha256', TOKEN_KEYS.algolia).update(query).digest('hex'),
          'the HMAC digest',
        )
        const params = new URLSearchParams(query)
        ensure(ownerFilter(params.get('filters'), 'ada'), `filters names Ada: ${query}`)
        ensure(Number(params.get('validUntil')) > now(), 'validUntil is in the future')
      },
    },
    {
      name: 'puts the filter of each user in the token of that user',
      async run(client) {
        const decoded = Buffer.from(await minted(client, 'typesense', 'bob'), 'base64').toString(
          'utf8',
        )
        const params = JSON.parse(decoded.slice(48)) as { filter_by?: unknown }
        ensure(ownerFilter(params.filter_by, 'bob'), `filter_by names Bob only: ${decoded}`)
      },
    },
    {
      name: 'refuses a token that the policy refuses',
      async run(client) {
        expectError(
          await mint(client, 'algolia', 'books', 'bob'),
          403,
          'forbidden',
          'an Algolia token for Bob',
        )
      },
    },
    {
      name: 'refuses a token when the policy hook gives nothing',
      async run(client) {
        expectError(
          await mint(client, 'meilisearch', 'books', 'bob'),
          403,
          'forbidden',
          'a Meilisearch token for Bob',
        )
      },
    },
    {
      name: 'refuses a provider or an index that the host did not configure',
      async run(client) {
        expectError(
          await mint(client, 'pinecone', 'books'),
          404,
          'not-found',
          'a token for pinecone',
        )
        expectError(
          await mint(client, 'typesense', 'no-such-index'),
          404,
          'not-found',
          'a token for no-such-index',
        )
      },
    },
  ]
}
