// The Meilisearch adapter (ADR 0001). It calls the REST API with `fetch`.
// Search parameters and response: https://www.meilisearch.com/docs/reference/api/search
// Multi-search: https://www.meilisearch.com/docs/reference/api/multi_search
// Filter syntax: https://www.meilisearch.com/docs/learn/filtering_and_sorting/filter_expression_reference
// Vectors and hybrid search: https://www.meilisearch.com/docs/learn/ai_powered_search/search_with_user_provided_embeddings
import {
  SearchError,
  type Doc,
  type Embed,
  type Feature,
  type Filter,
  type HighlightPart,
  type SearchProvider,
  type SearchQuery,
  type SearchRequest,
  type SearchResult,
} from '@scribe-ts/core'

export interface MeilisearchOptions {
  /** The Meilisearch URL, or the URL of a proxy on the host (ADR 0002). */
  baseUrl: string
  /** A search key or a tenant token, or a function that gives one. A proxy needs no key. */
  apiKey?: string | (() => string | Promise<string>)
  /** The name of the embedder for vector and hybrid search. The default is `default`. */
  embedder?: string
  /** Gives the vector of a semantic query that has no `semantic.vector` (ADR 0004). */
  embed?: Embed
  /** The weight of semantic search in a hybrid search, when the query gives no ratio. Default 0.5. */
  semanticRatio?: number
  fetch?: typeof fetch
}

const NAME = 'meilisearch'
const PRE = ''
const POST = ''
// Typo tolerance is an index setting of Meilisearch. One search cannot turn it off, so no `typo`.
const SUPPORTS: readonly Feature[] = [
  'text',
  'facets',
  'highlight',
  'sort',
  'filters',
  'vector',
  'hybrid',
]

const literal = (value: string | number | boolean) =>
  typeof value === 'string' ? JSON.stringify(value) : String(value)

const OPS = { eq: '=', neq: '!=', lt: '<', lte: '<=', gt: '>', gte: '>=' }

/** `undefined`, `null` and `NaN` are no value of a filter. */
const isMissing = (value: unknown) => value === undefined || value === null || Number.isNaN(value)

/** A filter on one field. An empty `in` matches nothing, and an empty `nin` matches each document. */
function foldField(filter: Extract<Filter, { op: string }>): Filter | boolean {
  const values: unknown[] = Array.isArray(filter.value) ? filter.value : [filter.value]
  if (values.some(isMissing))
    throw new SearchError('bad-query', `${NAME}: the filter on ${filter.field} has no value.`, {
      provider: NAME,
    })
  if (values.length > 0 || (filter.op !== 'in' && filter.op !== 'nin')) return filter
  return filter.op === 'nin'
}

/** `decides` is the part that decides a group alone: `false` for an `and`, `true` for an `or`. */
function foldGroup(
  parts: (Filter | boolean)[],
  decides: boolean,
  group: (parts: Filter[]) => Filter,
): Filter | boolean {
  if (parts.includes(decides)) return decides
  const rest = parts.filter(part => typeof part !== 'boolean')
  return rest.length > 0 ? group(rest) : !decides
}

/**
 * Takes the empty groups and the empty lists out of a filter (see `Filter`). The result is `true`
 * for a filter that matches each document, and `false` for one that matches nothing. The
 * documentation of Meilisearch gives no filter for `false`, so the adapter answers it itself.
 */
function fold(filter: Filter): Filter | boolean {
  if ('and' in filter) return foldGroup(filter.and.map(fold), false, and => ({ and }))
  if ('or' in filter) return foldGroup(filter.or.map(fold), true, or => ({ or }))
  if ('not' in filter) {
    const part = fold(filter.not)
    return typeof part === 'boolean' ? !part : { not: part }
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
    facets: Object.fromEntries((query.facets ?? []).map(field => [field, []])),
    tookMs: null,
    raw: null,
  }
}

/** The text of a filter that has no empty part. */
function filterText(filter: Filter): string {
  if ('and' in filter) return `(${filter.and.map(filterText).join(' AND ')})`
  if ('or' in filter) return `(${filter.or.map(filterText).join(' OR ')})`
  if ('not' in filter) return `NOT (${filterText(filter.not)})`
  if (filter.op === 'in' || filter.op === 'nin')
    return `${filter.field} ${filter.op === 'in' ? 'IN' : 'NOT IN'} [${filter.value.map(literal).join(', ')}]`
  if (Array.isArray(filter.value)) throw new TypeError(`${filter.op} takes one value.`)
  return `${filter.field} ${OPS[filter.op]} ${literal(filter.value)}`
}

/**
 * Translates a `Filter` to the filter expression of Meilisearch.
 *
 * An empty `and` gives an empty text. An empty `or` is an error here, because the engine has no such filter.
 * A search answers it with no hits.
 */
export function filterExpression(filter: Filter): string {
  const folded = fold(filter)
  if (folded === false)
    throw new SearchError('bad-query', `${NAME}: the filter matches nothing.`, { provider: NAME })
  return folded === true ? '' : filterText(folded)
}

/** Splits a value with highlight tags into parts. */
export function highlightParts(marked: string): HighlightPart[] {
  const parts: HighlightPart[] = []
  for (const [i, chunk] of marked.split(PRE).entries()) {
    const [inside, after] = i === 0 ? [undefined, chunk] : chunk.split(POST, 2)
    if (inside) parts.push({ text: inside, match: true })
    if (after) parts.push({ text: after, match: false })
  }
  return parts
}

interface MeiliHit extends Doc {
  _formatted?: Record<string, unknown>
  _rankingScore?: number
}

interface MeiliResult {
  hits: MeiliHit[]
  totalHits: number
  page: number
  hitsPerPage: number
  facetDistribution?: Record<string, Record<string, number>>
  processingTimeMs?: number
}

type Sender = typeof fetch

interface Settings {
  send: Sender
  base: string
  embedder: string
  options: MeilisearchOptions
}

async function resolveVector(query: SearchQuery, options: MeilisearchOptions) {
  if (query.typo === false) throw SearchError.unsupported(NAME, 'typo')
  const vector = query.semantic?.vector
  if (!query.semantic || vector) return vector
  if (!options.embed) throw SearchError.unsupported(NAME, 'vector')
  return options.embed(query.q)
}

function highlightAttributes(query: SearchQuery): string[] {
  return query.highlight === false ? [] : (query.highlight ?? query.fields ?? ['*'])
}

function semanticRatio(query: SearchQuery, options: MeilisearchOptions): number {
  return query.q === '' ? 1 : (query.semantic?.ratio ?? options.semanticRatio ?? 0.5)
}

function queryParts(query: SearchQuery, filter: Filter | true) {
  return {
    ...(query.fields ? { attributesToSearchOn: query.fields } : {}),
    ...(filter === true ? {} : { filter: filterText(filter) }),
    ...(query.facets?.length ? { facets: query.facets } : {}),
    ...(query.sort?.length ? { sort: query.sort.map(s => `${s.field}:${s.direction}`) } : {}),
  }
}

function highlightParams(highlight: string[]) {
  return highlight.length
    ? { attributesToHighlight: highlight, highlightPreTag: PRE, highlightPostTag: POST }
    : {}
}

/** The body of a search, or null when its filter matches nothing. */
async function searchBody(query: SearchQuery, settings: Settings) {
  const { options, embedder } = settings
  const vector = await resolveVector(query, options)
  const ratio = semanticRatio(query, options)
  const filter = query.filter ? fold(query.filter) : true
  if (filter === false) return null
  return {
    q: query.q,
    ...queryParts(query, filter),
    ...(vector ? { vector, hybrid: { embedder, semanticRatio: ratio } } : {}),
    ...highlightParams(highlightAttributes(query)),
    showRankingScore: true,
    page: query.page ?? 1,
    hitsPerPage: query.perPage ?? 20,
  }
}

async function authHeaders(options: MeilisearchOptions): Promise<Record<string, string>> {
  const key = typeof options.apiKey === 'function' ? await options.apiKey() : options.apiKey
  return {
    'Content-Type': 'application/json',
    ...(key ? { Authorization: `Bearer ${key}` } : {}),
  }
}

async function sendRequest(
  settings: Settings,
  path: string,
  payload: unknown,
  signal?: AbortSignal,
): Promise<Response> {
  const headers = await authHeaders(settings.options)
  // A plain call, with no receiver: the `fetch` of a browser refuses another `this`.
  const { send } = settings
  try {
    return await send(`${settings.base}${path}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      ...(signal ? { signal } : {}),
    })
  } catch (cause) {
    if (signal?.aborted) throw cause
    throw new SearchError('network', 'meilisearch: the request failed.', {
      provider: NAME,
      cause,
    })
  }
}

async function post(
  settings: Settings,
  path: string,
  payload: unknown,
  signal?: AbortSignal,
): Promise<unknown> {
  const response = await sendRequest(settings, path, payload, signal)
  const json = (await response.json().catch(() => undefined)) as { message?: string } | undefined
  if (!response.ok)
    throw new SearchError(
      SearchError.kindOf(response.status),
      `meilisearch: ${json?.message ?? `HTTP ${response.status}`}`,
      { provider: NAME, status: response.status, raw: json },
    )
  return json
}

function highlightsOf(hit: MeiliHit, document: Doc, highlight: string[]) {
  const fields = highlight.includes('*') ? Object.keys(document) : highlight
  return Object.fromEntries(
    fields.flatMap(field => {
      const value = hit._formatted?.[field]
      // A `*` highlight also formats the numbers. Only text fields have highlights.
      return typeof value === 'string' && typeof hit[field as keyof MeiliHit] === 'string'
        ? [[field, highlightParts(value)]]
        : []
    }),
  )
}

function toHit<T extends Doc>(hit: MeiliHit, highlight: string[]) {
  const { _formatted, _rankingScore, ...document } = hit
  return {
    id: String(hit.id),
    document: document as unknown as T,
    score: _rankingScore ?? null,
    highlights: highlightsOf(
      hit,
      document,
      highlight,
    ) as SearchResult<T>['hits'][number]['highlights'],
    raw: hit,
  }
}

function facetsOf(distribution: Record<string, Record<string, number>>) {
  return Object.fromEntries(
    Object.entries(distribution).map(([field, counts]) => [
      field,
      Object.entries(counts).map(([value, count]) => ({ value, count })),
    ]),
  )
}

function toResult<T extends Doc>(raw: MeiliResult, highlight: string[]): SearchResult<T> {
  return {
    hits: raw.hits.map(hit => toHit<T>(hit, highlight)),
    total: raw.totalHits,
    totalExact: true,
    page: raw.page,
    perPage: raw.hitsPerPage,
    facets: facetsOf(raw.facetDistribution ?? {}),
    tookMs: raw.processingTimeMs ?? null,
    raw,
  }
}

/** Puts the answer of each search that was not sent (null) at the place of its request. */
function withNothing(
  results: SearchResult[],
  requests: SearchRequest[],
  searches: (object | null)[],
): SearchResult[] {
  const all = [...results]
  for (const [i, request] of requests.entries())
    if (searches[i] === null) all.splice(i, 0, nothing(request.query))
  return all
}

export function meilisearch(options: MeilisearchOptions): SearchProvider {
  const settings: Settings = {
    send: options.fetch ?? ((...args: Parameters<typeof fetch>) => fetch(...args)),
    base: options.baseUrl.replace(/\/$/, ''),
    embedder: options.embedder ?? 'default',
    options,
  }

  return {
    name: NAME,
    supports: SUPPORTS,
    async search<T extends Doc = Doc>(index: string, query: SearchQuery) {
      const payload = await searchBody(query, settings)
      if (!payload) return nothing<T>(query)
      const raw = await post(
        settings,
        `/indexes/${encodeURIComponent(index)}/search`,
        payload,
        query.signal,
      )
      return toResult<T>(raw as MeiliResult, payload.attributesToHighlight ?? [])
    },
    async multiSearch(requests: SearchRequest[]) {
      const searches = await Promise.all(
        requests.map(async r => {
          const payload = await searchBody(r.query, settings)
          return payload && { indexUid: r.index, ...payload }
        }),
      )
      const queries = searches.filter(search => search !== null)
      const results: SearchResult[] = []
      if (queries.length > 0 || requests.length === 0) {
        const signal = requests.find(r => r.query.signal)?.query.signal
        const raw = (await post(settings, '/multi-search', { queries }, signal)) as {
          results: MeiliResult[]
        }
        results.push(
          ...raw.results.map((r, k) => toResult(r, queries[k]?.attributesToHighlight ?? [])),
        )
      }
      return withNothing(results, requests, searches)
    },
  }
}
