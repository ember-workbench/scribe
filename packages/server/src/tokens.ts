// Scoped search keys (ADR 0002). docs/protocol.md gives the token formats.
//
// - Typesense: https://typesense.org/docs/latest/api/api-keys.html#generate-scoped-search-key
// - Meilisearch: https://www.meilisearch.com/docs/learn/security/generate_tenant_token_scratch
// - Algolia: https://www.algolia.com/doc/libraries/sdk/methods/search/generate-secured-api-key
import { createHmac } from 'node:crypto'
import type { Filter } from '@scribe-ts/core'
import type { Actor } from './types'

export type TokenProvider = 'typesense' | 'meilisearch' | 'algolia'
export const TOKEN_PROVIDERS: readonly TokenProvider[] = ['typesense', 'meilisearch', 'algolia']

export interface TokenConfig {
  /** The search key of each provider. Meilisearch also needs the uid of the key. */
  keys: Partial<{
    typesense: string
    meilisearch: { key: string; uid: string }
    algolia: string
  }>
  /** The indexes that a token can be for. */
  indexes: string[]
  /**
   * The policy filter of the user. Only `eq` terms, joined with `and`. `null` is no filter, so the
   * token reads all documents. `undefined` is an error.
   */
  filter(
    user: Actor | null,
    provider: TokenProvider,
    index: string,
  ): Filter | null | Promise<Filter | null>
  /** The policy hook: false gives 403. The default allows every user. */
  allowed?(user: Actor | null, provider: TokenProvider, index: string): boolean | Promise<boolean>
  /** The life of a token, in seconds. The default is 3600. */
  ttl?: number
}

type Term = { field: string; value: string | number | boolean }

function terms(filter: Filter): Term[] {
  if ('and' in filter) return filter.and.flatMap(terms)
  if ('field' in filter && filter.op === 'eq') return [{ field: filter.field, value: filter.value }]
  throw new TypeError('A policy filter has only eq terms, joined with and.')
}

/** Typesense quotes a text with backticks. Each value but a number and a boolean is a text. */
function typesenseValue(value: unknown): string {
  const text = String(value)
  if (['number', 'boolean', 'bigint'].includes(typeof value)) return text
  if (text.includes('`'))
    throw new TypeError('A policy filter for Typesense cannot have a backtick.')
  return `\`${text}\``
}

/** The policy filter in the filter syntax of each engine. */
export function engineFilter(provider: TokenProvider, filter: Filter | null): string {
  const list = filter ? terms(filter) : []
  if (provider === 'typesense')
    return list.map(t => `${t.field}:=${typesenseValue(t.value)}`).join(' && ')
  if (provider === 'meilisearch')
    return list.map(t => `${t.field} = ${JSON.stringify(t.value)}`).join(' AND ')
  return list.map(t => `${t.field}:${JSON.stringify(t.value)}`).join(' AND ')
}

const hmac = (key: string, message: string) => createHmac('sha256', key).update(message)
const base64Url = (text: string) => Buffer.from(text).toString('base64url')

type Keys = TokenConfig['keys']

/** What a token gives access to. */
interface Grant {
  index: string
  /** The policy filter, in the syntax of the engine. */
  text: string
  expiresAt: number
}

function typesenseToken(keys: Keys, { text, expiresAt }: Grant): string {
  const key = keys.typesense ?? ''
  const json = JSON.stringify({ filter_by: text, expires_at: expiresAt })
  const digest = hmac(key, json).digest('base64')
  return Buffer.from(`${digest}${key.slice(0, 4)}${json}`).toString('base64')
}

function meilisearchToken(keys: Keys, { index, text, expiresAt }: Grant): string {
  const { key = '', uid = '' } = keys.meilisearch ?? {}
  const header = base64Url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
  const payload = base64Url(
    JSON.stringify({
      searchRules: { [index]: { filter: text } },
      apiKeyUid: uid,
      exp: expiresAt,
    }),
  )
  return `${header}.${payload}.${hmac(key, `${header}.${payload}`).digest('base64url')}`
}

function algoliaToken(keys: Keys, { index, text, expiresAt }: Grant): string {
  const query = new URLSearchParams({
    filters: text,
    validUntil: String(expiresAt),
    restrictIndices: index,
  }).toString()
  const digest = hmac(keys.algolia ?? '', query).digest('hex')
  return Buffer.from(`${digest}${query}`).toString('base64')
}

/** Mints a scoped key for one filter and one index. `expiresAt` is in seconds since the epoch. */
// skillsaw-exempt CQ-PARAM: Public API. A change of the parameters breaks the callers.
export function mintToken(
  config: TokenConfig,
  provider: TokenProvider,
  index: string,
  filter: Filter | null,
  expiresAt: number,
): string {
  const grant = { index, text: engineFilter(provider, filter), expiresAt }
  if (provider === 'typesense') return typesenseToken(config.keys, grant)
  if (provider === 'meilisearch') return meilisearchToken(config.keys, grant)
  return algoliaToken(config.keys, grant)
}
