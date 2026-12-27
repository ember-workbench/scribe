// The Algolia adapter (ADR 0001). It calls the Search REST API with `fetch`.
// Search one index: https://www.algolia.com/doc/rest-api/search/search-single-index
// Search more than one index: https://www.algolia.com/doc/rest-api/search/search
// Filter syntax: https://www.algolia.com/doc/api-reference/api-parameters/filters/
// Typo tolerance: https://www.algolia.com/doc/api-reference/api-parameters/typoTolerance/
// Highlight tags: https://www.algolia.com/doc/api-reference/api-parameters/highlightPreTag/
import {
  SearchError,
  type Doc,
  type Feature,
  type Filter,
  type HighlightPart,
  type SearchProvider,
  type SearchQuery,
  type SearchRequest,
  type SearchResult,
} from '@scribe-ts/core'

export interface AlgoliaOptions {
  /** The application ID. The default `baseUrl` is `https://{appId}-dsn.algolia.net`. */
  appId?: string
  /** A search key or a secured key, or a function that gives one. A proxy needs no key. */
  apiKey?: string | (() => string | Promise<string>)
  /** The Algolia host, or the URL of a proxy on the host (ADR 0002). */
  baseUrl?: string
  /**
   * Algolia sorts with replica indexes. For each index: the replica of each sort, as
   * `'<field>:<asc|desc>'`. The provider supports `sort` only with replicas.
   */
  replicas?: Record<string, Record<string, string>>
  fetch?: typeof fetch
}

const NAME = 'algolia'
const PRE = ''
const POST = ''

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

/** Moves a `not` down to the leaves, because Algolia can negate one facet filter only. */
function negate(filter: Filter): Filter {
  if ('and' in filter) return { or: filter.and.map(negate) }
  if ('or' in filter) return { and: filter.or.map(negate) }
  if ('not' in filter) return filter.not
  return { ...filter, op: INVERSE[filter.op] } as Filter
}

const OPS = { eq: '=', neq: '!=', lt: '<', lte: '<=', gt: '>', gte: '>=' }

function leaf(field: string, op: keyof typeof OPS, value: string | number | boolean): string {
  if (typeof value === 'number') return `${field} ${OPS[op]} ${value}`
  const facet = `${field}:${typeof value === 'string' ? JSON.stringify(value) : value}`
  if (op === 'eq') return facet
  if (op === 'neq') return `NOT ${facet}`
  throw new SearchError('bad-query', `algolia: ${op} needs a number.`, { provider: NAME })
}

/** Translates a filter on one field. */
function fieldFilter(filter: Extract<Filter, { op: string }>): string {
  if (filter.op === 'in' || filter.op === 'nin') {
    const op = filter.op === 'in' ? 'eq' : 'neq'
    const join = filter.op === 'in' ? ' OR ' : ' AND '
    return `(${filter.value.map(v => leaf(filter.field, op, v)).join(join)})`
  }
  if (Array.isArray(filter.value)) throw new TypeError(`${filter.op} takes one value.`)
  return leaf(filter.field, filter.op, filter.value)
}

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
 * documentation of Algolia gives no filter for `false`, so the adapter answers it itself.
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
  if ('not' in filter) return filterText(negate(filter.not))
  return fieldFilter(filter)
}

/**
 * Translates a `Filter` to the `filters` syntax of Algolia. Algolia refuses some trees, for
 * example an OR of a facet filter and a numeric filter. Then the engine gives a `bad-query`.
 *
 * An empty `and` gives an empty text. An empty `or` is an error here, because the engine has no such filter.
 * A search answers it with no hits.
 */
export function algoliaFilters(filter: Filter): string {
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

interface AlgoliaHit {
  objectID: string
  _highlightResult?: Record<string, { value?: unknown }>
  _rankingInfo?: unknown
  _snippetResult?: unknown
  [field: string]: unknown
}

interface AlgoliaResult {
  hits: AlgoliaHit[]
  nbHits: number
  page: number
  hitsPerPage: number
  facets?: Record<string, Record<string, number>>
  exhaustive?: { nbHits?: boolean }
  exhaustiveNbHits?: boolean
  processingTimeMS?: number
}

/** The fields to highlight. Undefined leaves the default of the index. */
const highlightFields = (query: SearchQuery) =>
  query.highlight === false ? [] : (query.highlight ?? query.fields)

/** The request parameters that a query sets only when it has them. */
function optionalParams(query: SearchQuery, filter: Filter | true) {
  const highlight = highlightFields(query)
  return {
    ...(query.fields ? { restrictSearchableAttributes: query.fields } : {}),
    ...(filter === true ? {} : { filters: filterText(filter) }),
    ...(query.facets?.length ? { facets: query.facets } : {}),
    ...(query.typo === undefined ? {} : { typoTolerance: query.typo }),
    ...(highlight ? { attributesToHighlight: highlight } : {}),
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

export function algolia(options: AlgoliaOptions): SearchProvider {
  const send = options.fetch ?? ((...args: Parameters<typeof fetch>) => fetch(...args))
  const base = (options.baseUrl ?? `https://${options.appId}-dsn.algolia.net`).replace(/\/$/, '')
  const supports: Feature[] = ['text', 'facets', 'highlight', 'typo']
  if (options.replicas) supports.push('sort')

  function indexName(index: string, query: SearchQuery): string {
    if (!query.sort?.length) return index
    const key = query.sort.map(s => `${s.field}:${s.direction}`).join(',')
    const replica = options.replicas?.[index]?.[key]
    if (!replica) throw SearchError.unsupported(NAME, 'sort')
    return replica
  }

  /** The parameters of a search, or null when its filter matches nothing. */
  function params(query: SearchQuery) {
    if (query.semantic) throw SearchError.unsupported(NAME, 'vector')
    const filter = query.filter ? fold(query.filter) : true
    if (filter === false) return null
    return {
      query: query.q,
      ...optionalParams(query, filter),
      highlightPreTag: PRE,
      highlightPostTag: POST,
      page: (query.page ?? 1) - 1,
      hitsPerPage: query.perPage ?? 20,
    }
  }

  const keyHeaders = (key: string | undefined): Record<string, string> =>
    key ? { 'x-algolia-application-id': options.appId ?? '', 'x-algolia-api-key': key } : {}

  async function request(path: string, payload: unknown, signal?: AbortSignal): Promise<Response> {
    const key = typeof options.apiKey === 'function' ? await options.apiKey() : options.apiKey
    try {
      return await send(`${base}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...keyHeaders(key) },
        body: JSON.stringify(payload),
        ...(signal ? { signal } : {}),
      })
    } catch (cause) {
      if (signal?.aborted) throw cause
      throw new SearchError('network', 'algolia: the request failed.', { provider: NAME, cause })
    }
  }

  async function post(path: string, payload: unknown, signal?: AbortSignal): Promise<unknown> {
    const response = await request(path, payload, signal)
    const json = (await response.json().catch((cause: unknown) => {
      if (signal?.aborted) throw cause
    })) as { message?: string } | undefined
    if (!response.ok)
      throw new SearchError(
        SearchError.kindOf(response.status),
        `algolia: ${json?.message ?? `HTTP ${response.status}`}`,
        { provider: NAME, status: response.status, raw: json },
      )
    if (!json)
      throw new SearchError('engine', 'algolia: the answer has no result.', {
        provider: NAME,
        status: response.status,
      })
    return json
  }

  function result<T extends Doc>(raw: AlgoliaResult): SearchResult<T> {
    return {
      hits: raw.hits.map(hit => {
        const { _highlightResult, _rankingInfo, _snippetResult, objectID, ...fields } = hit
        return {
          id: objectID,
          document: { ...fields, id: objectID } as unknown as T,
          score: null,
          highlights: Object.fromEntries(
            Object.entries(_highlightResult ?? {}).flatMap(([field, h]) =>
              typeof h.value === 'string' ? [[field, highlightParts(h.value)]] : [],
            ),
          ) as SearchResult<T>['hits'][number]['highlights'],
          raw: hit,
        }
      }),
      total: raw.nbHits,
      totalExact: raw.exhaustive?.nbHits ?? raw.exhaustiveNbHits ?? true,
      page: raw.page + 1,
      perPage: raw.hitsPerPage,
      facets: Object.fromEntries(
        Object.entries(raw.facets ?? {}).map(([field, counts]) => [
          field,
          Object.entries(counts).map(([value, count]) => ({ value, count })),
        ]),
      ),
      tookMs: raw.processingTimeMS ?? null,
      raw,
    }
  }

  return {
    name: NAME,
    supports,
    async search<T extends Doc = Doc>(index: string, query: SearchQuery) {
      const path = `/1/indexes/${encodeURIComponent(indexName(index, query))}/query`
      const payload = params(query)
      if (!payload) return nothing<T>(query)
      return result<T>((await post(path, payload, query.signal)) as AlgoliaResult)
    },
    async multiSearch(requests: SearchRequest[]) {
      const searches = requests.map(r => {
        const name = indexName(r.index, r.query)
        const payload = params(r.query)
        return payload && { indexName: name, ...payload }
      })
      const sent = searches.filter(search => search !== null)
      const results: SearchResult[] = []
      if (sent.length > 0 || requests.length === 0) {
        const signal = requests.find(r => r.query.signal)?.query.signal
        const raw = (await post('/1/indexes/*/queries', { requests: sent }, signal)) as {
          results: AlgoliaResult[]
        }
        results.push(...raw.results.map(r => result(r)))
      }
      return withNothing(results, requests, searches)
    },
  }
}
