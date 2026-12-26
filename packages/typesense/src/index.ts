// The Typesense adapter (ADR 0001). It calls the REST API with `fetch`.
// Search parameters and response: https://typesense.org/docs/30.0/api/search.html
// Multi-search (each search goes through it): https://typesense.org/docs/30.0/api/federated-multi-search.html
// Vector and hybrid search: https://typesense.org/docs/30.0/api/vector-search.html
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

export interface TypesenseOptions {
  /** The Typesense URL, or the URL of a proxy on the host (ADR 0002). */
  baseUrl: string
  /** A search key, or a function that gives a scoped key. A proxy needs no key. */
  apiKey?: string | (() => string | Promise<string>)
  /** The fields to search for each collection (`query_by`). `query.fields` replaces them. */
  queryBy?: Record<string, string[]>
  /** The `float[]` field with the vectors. The default is `embedding`. */
  vectorField?: string
  /** Gives the vector of a semantic query that has no `semantic.vector` (ADR 0004). */
  embed?: Embed
  /** The weight of the vector rank in a hybrid search, when the query gives no ratio. Default 0.3. */
  alpha?: number
  fetch?: typeof fetch
}

const NAME = 'typesense'
const PRE = ''
const POST = ''
const SUPPORTS: readonly Feature[] = [
  'text',
  'facets',
  'highlight',
  'typo',
  'sort',
  'filters',
  'vector',
  'hybrid',
]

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

/** Moves a `not` down to the leaves, because `filter_by` cannot negate a group. */
function negate(filter: Filter): Filter {
  if ('and' in filter) return { or: filter.and.map(negate) }
  if ('or' in filter) return { and: filter.or.map(negate) }
  if ('not' in filter) return filter.not
  return { ...filter, op: INVERSE[filter.op] } as Filter
}

/**
 * Backticks keep commas, spaces and brackets in a text value. A backtick in the text ends the
 * quoted part, and the rest is filter syntax. So a text with a backtick is refused.
 */
function literal(value: string | number | boolean): string {
  if (typeof value !== 'string') return String(value)
  if (value.includes('`'))
    throw new SearchError('bad-query', 'typesense: a text in a filter cannot have a backtick.', {
      provider: NAME,
    })
  return `\`${value}\``
}

const OPS = {
  eq: ':=',
  neq: ':!=',
  in: ':=',
  nin: ':!=',
  lt: ':<',
  lte: ':<=',
  gt: ':>',
  gte: ':>=',
}

/** Translates a `Filter` to the `filter_by` syntax of Typesense. */
export function filterBy(filter: Filter): string {
  if ('and' in filter) return `(${filter.and.map(filterBy).join(' && ')})`
  if ('or' in filter) return `(${filter.or.map(filterBy).join(' || ')})`
  if ('not' in filter) return filterBy(negate(filter.not))
  const value = Array.isArray(filter.value)
    ? `[${filter.value.map(literal).join(',')}]`
    : literal(filter.value)
  return `${filter.field}${OPS[filter.op]}${value}`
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

interface TypesenseHit {
  document: Doc
  highlight?: Record<string, { value?: string; snippet?: string }>
  text_match?: number
  vector_distance?: number
}

interface TypesenseResult {
  code?: number
  error?: string
  found: number
  page: number
  hits: TypesenseHit[]
  facet_counts?: { field_name: string; counts: { value: string; count: number }[] }[]
  search_time_ms?: number
}

/** The filter, facet, sort and typo parameters of a query. */
function filterParams(query: SearchQuery) {
  return {
    ...(query.filter ? { filter_by: filterBy(query.filter) } : {}),
    ...(query.facets?.length ? { facet_by: query.facets.join(',') } : {}),
    ...(query.sort?.length
      ? { sort_by: query.sort.map(s => `${s.field}:${s.direction}`).join(',') }
      : {}),
    ...(query.typo === false ? { num_typos: 0 } : {}),
  }
}

/** `query_by` is not sent for a pure vector search. */
function queryByParam(fields: string[] | undefined, vectorOnly: boolean) {
  return fields && !vectorOnly ? { query_by: fields.join(',') } : {}
}

function highlightParams(query: SearchQuery, fields: string[] | undefined) {
  const highlight = query.highlight === false ? [] : (query.highlight ?? fields ?? [])
  return {
    highlight_fields: highlight.length ? highlight.join(',') : 'none',
    highlight_full_fields: highlight.join(','),
    highlight_start_tag: PRE,
    highlight_end_tag: POST,
  }
}

function pageParams(query: SearchQuery) {
  return { page: query.page ?? 1, per_page: query.perPage ?? 20 }
}

function toHighlights(hit: TypesenseHit): Record<string, HighlightPart[]> {
  return Object.fromEntries(
    Object.entries(hit.highlight ?? {}).flatMap(([field, h]) => {
      const value = h.value ?? h.snippet
      return typeof value === 'string' ? [[field, highlightParts(value)]] : []
    }),
  )
}

function toFacets(raw: TypesenseResult) {
  return Object.fromEntries(
    (raw.facet_counts ?? []).map(f => [
      f.field_name,
      f.counts.map(c => ({ value: c.value, count: c.count })),
    ]),
  )
}

function toResult(raw: TypesenseResult, perPage: number): SearchResult {
  if (raw.code && raw.code >= 300)
    throw new SearchError(SearchError.kindOf(raw.code), `typesense: ${raw.error}`, {
      provider: NAME,
      status: raw.code,
      raw,
    })
  return {
    hits: raw.hits.map(hit => ({
      id: hit.document.id,
      document: hit.document,
      score: hit.vector_distance ?? hit.text_match ?? null,
      highlights: toHighlights(hit),
      raw: hit,
    })),
    total: raw.found,
    totalExact: true,
    page: raw.page,
    perPage,
    facets: toFacets(raw),
    tookMs: raw.search_time_ms ?? null,
    raw,
  }
}

export function typesense(options: TypesenseOptions): SearchProvider {
  const send = options.fetch ?? ((...args: Parameters<typeof fetch>) => fetch(...args))
  const vectorField = options.vectorField ?? 'embedding'
  const base = options.baseUrl.replace(/\/$/, '')

  /**
   * The embed call for a query with `semantic` and no vector. It is not an `async` function, so
   * the refusal is thrown in the tick of the call.
   */
  function embedded(query: SearchQuery): Promise<number[]> {
    if (!options.embed) throw SearchError.unsupported(NAME, 'vector')
    return options.embed(query.q)
  }

  async function params(index: string, query: SearchQuery) {
    const fields = query.fields ?? options.queryBy?.[index]
    // Wait only for the embed call: the other parameters are read in this tick, as before.
    const vector = query.semantic?.vector || (query.semantic ? await embedded(query) : undefined)
    return {
      collection: index,
      q: query.q === '' ? '*' : query.q,
      ...queryByParam(fields, Boolean(vector) && query.q === ''),
      ...filterParams(query),
      ...vectorParam(vector, query),
      ...highlightParams(query, fields),
      exclude_fields: vectorField,
      ...pageParams(query),
    }
  }

  /** Typed words and a vector are a hybrid search, and only that search has an `alpha`. */
  function vectorParam(vector: number[] | undefined, query: SearchQuery) {
    if (!vector) return {}
    const alpha = query.semantic?.ratio ?? options.alpha ?? 0.3
    const weight = query.q === '' ? '' : `, alpha:${alpha}`
    return { vector_query: `${vectorField}:(${JSON.stringify(vector)}${weight})` }
  }

  async function request(searches: unknown[], signal: AbortSignal | undefined): Promise<Response> {
    const key = typeof options.apiKey === 'function' ? await options.apiKey() : options.apiKey
    try {
      return await send(`${base}/multi_search`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(key ? { 'X-TYPESENSE-API-KEY': key } : {}),
        },
        body: JSON.stringify({ searches }),
        ...(signal ? { signal } : {}),
      })
    } catch (cause) {
      if (signal?.aborted) throw cause
      throw new SearchError('network', 'typesense: the request failed.', { provider: NAME, cause })
    }
  }

  async function post(searches: unknown[], signal: AbortSignal | undefined) {
    const response = await request(searches, signal)
    const body = (await response.json().catch((cause: unknown) => {
      if (signal?.aborted) throw cause
    })) as { message?: string; results?: TypesenseResult[] } | undefined
    if (!response.ok || !body?.results)
      throw new SearchError(
        SearchError.kindOf(response.status),
        `typesense: ${body?.message ?? `HTTP ${response.status}`}`,
        { provider: NAME, status: response.status, raw: body },
      )
    return body.results
  }

  async function multi(requests: SearchRequest[]): Promise<SearchResult[]> {
    const searches = await Promise.all(requests.map(r => params(r.index, r.query)))
    const signal = requests.find(r => r.query.signal)?.query.signal
    const results = await post(searches, signal)
    return results.map((raw, i) => toResult(raw, searches[i]?.per_page ?? 20))
  }

  return {
    name: NAME,
    supports: SUPPORTS,
    async search<T extends Doc = Doc>(index: string, query: SearchQuery) {
      const [result] = await multi([{ index, query }])
      return result as SearchResult<T>
    },
    multiSearch: multi,
  }
}
