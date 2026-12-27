// The Pinecone adapter (ADR 0001, ADR 0004). It calls the data plane REST API with `fetch`.
// Pinecone has no safe browser key, so the adapter sends no key: use a proxy (ADR 0002).
// Query: https://docs.pinecone.io/reference/api/latest/data-plane/query
// Metadata filters: https://docs.pinecone.io/guides/search/filter-by-metadata
// API versions: https://docs.pinecone.io/reference/api/versioning
import {
  SearchError,
  type Doc,
  type Embed,
  type Feature,
  type Filter,
  type SearchProvider,
  type SearchQuery,
  type SearchRequest,
  type SearchResult,
} from '@scribe-ts/core'

export interface PineconeOptions {
  /**
   * The URL of a proxy on the host. The adapter sends `POST {baseUrl}/{index}/query`. The proxy
   * adds the key, and sends the body to the host of that index.
   */
  baseUrl: string
  /** Gives the vector of the typed words (ADR 0004). Without it, a query needs `semantic.vector`. */
  embed?: Embed
  /** The `X-Pinecone-Api-Version` header. The default is `2026-07`. */
  apiVersion?: string
  fetch?: typeof fetch
}

const NAME = 'pinecone'
// Vector only: no `text` (ADR 0017).
const SUPPORTS: readonly Feature[] = ['vector', 'filters']

const INVERSE = {
  eq: 'neq',
  neq: 'eq',
  in: 'nin',
  nin: 'in',
  lt: 'gte',
  gte: 'lt',
  gt: 'lte',
  lte: 'gt',
} as const

type FieldFilter = Extract<Filter, { op: string }>

/** A filter with no `not` and no empty part. */
type Folded = FieldFilter | { and: Folded[] } | { or: Folded[] }

/** Moves a `not` down to the leaves. Pinecone `$not` wraps one field clause only. */
function negate(filter: Filter): Filter {
  if ('and' in filter) return { or: filter.and.map(negate) }
  if ('or' in filter) return { and: filter.or.map(negate) }
  if ('not' in filter) return filter.not
  return { ...filter, op: INVERSE[filter.op] } as Filter
}

const OPS = {
  eq: '$eq',
  neq: '$ne',
  in: '$in',
  nin: '$nin',
  lt: '$lt',
  lte: '$lte',
  gt: '$gt',
  gte: '$gte',
}

/** `undefined`, `null`, `NaN` and a date that is not valid are no value of a filter. */
const isMissing = (value: unknown) =>
  value === undefined || value === null || Number.isNaN(value.valueOf())

/** JSON has no infinite number, so no document has one. */
const isInfinite = (value: unknown) => value === Infinity || value === -Infinity

/** True for a range past the last number: `lt` and `lte` of `-Infinity`, `gt` and `gte` of `Infinity`. */
const isNoRange = ({ op, value }: FieldFilter) =>
  /^[lg]/.test(op) && value === (op.startsWith('l') ? -Infinity : Infinity)

/** Refuses a filter with no value (see `Filter`). */
function checkValue(filter: FieldFilter): void {
  const values: unknown[] = Array.isArray(filter.value) ? filter.value : [filter.value]
  if (values.some(isMissing))
    throw new SearchError('bad-query', `${NAME}: the filter on ${filter.field} has no value.`, {
      provider: NAME,
    })
}

/** A list with no infinite number. An empty `in` matches nothing, and an empty `nin` each document. */
function foldList(filter: Extract<FieldFilter, { op: 'in' | 'nin' }>): FieldFilter | boolean {
  const value = filter.value.filter(item => !isInfinite(item))
  return value.length === 0 ? filter.op === 'nin' : { ...filter, value }
}

/** A filter on one field, or a boolean when each document or no document matches. */
function foldField(filter: FieldFilter): FieldFilter | boolean {
  checkValue(filter)
  if (filter.op === 'in' || filter.op === 'nin') return foldList(filter)
  if (isNoRange(filter) || (filter.op === 'eq' && isInfinite(filter.value))) return false
  return filter.op === 'neq' && isInfinite(filter.value) ? true : filter
}

/** `decides` is the part that decides a group alone: `false` for an `and`, `true` for an `or`. */
function foldGroup(
  parts: (Folded | boolean)[],
  decides: boolean,
  group: (parts: Folded[]) => Folded,
): Folded | boolean {
  if (parts.includes(decides)) return decides
  const rest = parts.filter(part => typeof part !== 'boolean')
  return rest.length > 0 ? group(rest) : !decides
}

/**
 * Takes each `not` and the empty groups and lists out of a filter (see `Filter`). The result is `true`
 * for a filter that matches each document, and `false` for one that matches nothing. The
 * documentation of Pinecone gives no filter for `false`, so the adapter answers it itself.
 */
function fold(filter: Filter): Folded | boolean {
  if ('and' in filter) return foldGroup(filter.and.map(fold), false, and => ({ and }))
  if ('or' in filter) return foldGroup(filter.or.map(fold), true, or => ({ or }))
  if ('not' in filter) {
    const part = fold(filter.not)
    // The inverse of an operator can match nothing, for example `gt Infinity`. So it folds again.
    return typeof part === 'boolean' ? !part : fold(negate(part))
  }
  return foldField(filter)
}

/** The answer to a filter that matches nothing. The adapter sends no request for it. */
function nothing<T extends Doc>(query: SearchQuery): SearchResult<T> {
  query.signal?.throwIfAborted()
  return {
    hits: [],
    total: 0,
    totalExact: true,
    page: query.page ?? 1,
    perPage: query.perPage ?? 20,
    facets: {},
    tookMs: null,
    raw: null,
  }
}

/** The metadata filter of a folded filter. A range up to infinity matches each document with the field. */
function metadataFilter(filter: Folded): Record<string, unknown> {
  if ('and' in filter) return { $and: filter.and.map(metadataFilter) }
  if ('or' in filter) return { $or: filter.or.map(metadataFilter) }
  if (isInfinite(filter.value)) return { [filter.field]: { $exists: true } }
  return { [filter.field]: { [OPS[filter.op]]: filter.value } }
}

/**
 * Translates a `Filter` to the metadata filter of Pinecone.
 *
 * An empty `and` gives an empty object. An empty `or` is an error here, because the engine has no such filter.
 * A search answers it with no hits.
 */
export function pineconeFilter(filter: Filter): Record<string, unknown> {
  const folded = fold(filter)
  if (folded === false)
    throw new SearchError('bad-query', `${NAME}: the filter matches nothing.`, { provider: NAME })
  return folded === true ? {} : metadataFilter(folded)
}

interface Match {
  id: string
  score?: number
  metadata?: Record<string, unknown>
}

type Send = typeof fetch

interface Raw {
  matches?: Match[]
  message?: string
}

function assertSupported(query: SearchQuery): void {
  if (query.facets?.length) throw SearchError.unsupported(NAME, 'facets')
  if (query.sort?.length) throw SearchError.unsupported(NAME, 'sort')
}

/**
 * The vector of the typed words. It is not an `async` function: the refusal is thrown in the
 * tick of the call, and `embed` is called in that tick, as before the health refactor.
 */
function embedded(query: SearchQuery, embed: Embed | undefined): Promise<number[]> {
  if (!embed || query.q === '') throw SearchError.unsupported(NAME, 'text')
  return embed(query.q)
}

/**
 * Sends a request. `build` makes the URL and the body: it runs in the `try`, so a body or an
 * index name that cannot be written gives a `network` error, as before the health refactor.
 */
async function post(
  send: Send,
  build: () => { url: string; init: RequestInit },
  signal: AbortSignal | undefined,
): Promise<Response> {
  try {
    const { url, init } = build()
    return await send(url, { ...init, ...(signal ? { signal } : {}) })
  } catch (cause) {
    if (signal?.aborted) throw cause
    throw new SearchError('network', 'pinecone: the request failed.', { provider: NAME, cause })
  }
}

function parseRaw(text: string): Raw | undefined {
  try {
    return JSON.parse(text) as Raw | undefined
  } catch {
    return undefined
  }
}

async function readBody(response: Response): Promise<Raw | undefined> {
  const text = await response.text()
  const raw = parseRaw(text)
  if (response.ok) return raw
  throw new SearchError(
    SearchError.kindOf(response.status),
    `pinecone: ${raw?.message ?? (text || `HTTP ${response.status}`)}`,
    { provider: NAME, status: response.status, raw: raw ?? text },
  )
}

function toResult<T extends Doc>(
  raw: Raw | undefined,
  page: number,
  perPage: number,
): SearchResult<T> {
  const matches = raw?.matches ?? []
  return {
    hits: matches.slice((page - 1) * perPage, page * perPage).map(match => ({
      id: match.id,
      document: { ...match.metadata, id: match.id } as unknown as T,
      score: match.score ?? null,
      highlights: {},
      raw: match,
    })),
    // Pinecone gives the nearest matches, not a count.
    total: matches.length,
    totalExact: false,
    page,
    perPage,
    facets: {},
    tookMs: null,
    raw,
  }
}

export function pinecone(options: PineconeOptions): SearchProvider {
  const send = options.fetch ?? ((...args: Parameters<typeof fetch>) => fetch(...args))
  const base = options.baseUrl.replace(/\/$/, '')

  async function search<T extends Doc = Doc>(
    index: string,
    query: SearchQuery,
  ): Promise<SearchResult<T>> {
    assertSupported(query)
    // With a given vector there is no `await`: the request goes out in this tick.
    const vector = query.semantic?.vector || (await embedded(query, options.embed))
    const page = query.page ?? 1
    const perPage = query.perPage ?? 20
    const filter = query.filter ? fold(query.filter) : true
    if (filter === false) return nothing<T>(query)
    // shortcut: Pinecone has no offset, so page n asks for n pages of matches. topK is at most 10000.
    const payload = {
      vector,
      topK: page * perPage,
      includeMetadata: true,
      ...(filter === true ? {} : { filter: metadataFilter(filter) }),
    }
    const build = () => ({
      url: `${base}/${encodeURIComponent(index)}/query`,
      init: {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Pinecone-Api-Version': options.apiVersion ?? '2026-07',
        },
        body: JSON.stringify(payload),
      },
    })
    const response = await post(send, build, query.signal ?? undefined)
    return toResult<T>(await readBody(response), page, perPage)
  }

  return {
    name: NAME,
    supports: SUPPORTS,
    search,
    // Pinecone has no multi-search. The searches run at the same time.
    multiSearch: (requests: SearchRequest[]) =>
      Promise.all(requests.map(r => search(r.index, r.query))),
  }
}
