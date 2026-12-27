/**
 * The search contract of Scribe (ADR 0001). Each provider package exports a factory whose
 * result implements `SearchProvider`. Each provider passes the search suite of
 * `@scribe-ts/conformance`.
 */

/**
 * A document in an index. The `id` field is required, and it is a string. The other fields
 * come from the document type of the application, which can be a plain interface.
 */
export interface Doc {
  id: string
}

/**
 * The features that a provider can have. A query that needs a missing feature gets an error.
 * `text` is keyword search: typed words, and an empty query that gives all documents. A
 * vector-only provider (Pinecone) does not have it.
 */
export const FEATURES = [
  'text',
  'facets',
  'highlight',
  'typo',
  'sort',
  'filters',
  'vector',
  'hybrid',
  'geo',
] as const
export type Feature = (typeof FEATURES)[number]

/**
 * A filter. One shape for every provider: each adapter translates it to the filter syntax of
 * its engine. Field names are the document field names.
 *
 * An empty group and an empty list have one meaning in every provider:
 *
 * - An empty `or` matches nothing, and an empty `in` too.
 * - An empty `and` matches each document, and an empty `nin` too.
 * - `not` turns the answer round, also for these.
 *
 * `undefined`, `null` and `NaN` are not values. The adapters of the engines refuse a filter with one
 * of them (`bad-query`). In Postgres, a comparison with null matches nothing, but `neq` matches the
 * documents that have a value.
 */
export type Filter =
  | { field: string; op: 'eq' | 'neq'; value: string | number | boolean }
  | { field: string; op: 'in' | 'nin'; value: (string | number | boolean)[] }
  | { field: string; op: 'lt' | 'lte' | 'gt' | 'gte'; value: number | string }
  | { and: Filter[] }
  | { or: Filter[] }
  | { not: Filter }

export interface SortField {
  field: string
  direction: 'asc' | 'desc'
}

export interface SearchQuery {
  /** The text that the user typed. An empty string finds all documents (if the engine can). */
  q: string
  filter?: Filter
  /** The fields to count values of, for the facet lists. */
  facets?: string[]
  /** The fields to search, in order of weight. The default is the index schema. */
  fields?: string[]
  /** The fields to highlight. The default is `fields`. */
  highlight?: string[] | false
  sort?: SortField[]
  /** The page number, from 1. */
  page?: number
  /** Hits on one page. The default is 20. */
  perPage?: number
  /** `true` allows typos (the default of the engine). `false` turns typo tolerance off. */
  typo?: boolean
  /** Vector and hybrid search. The adapter calls `embed` when `vector` is not given. */
  semantic?: { vector?: number[]; ratio?: number }
  /** The request stops when this signal aborts. */
  signal?: AbortSignal
}

/** A part of a highlighted field: the text, and true when it matched the query. */
export interface HighlightPart {
  text: string
  match: boolean
}

export interface Hit<T extends Doc = Doc> {
  id: string
  document: T
  /** The score of the engine. Scores of two engines cannot be compared. Null if not given. */
  score: number | null
  /** For each highlighted field: the parts of its text. */
  highlights: Partial<Record<keyof T & string, HighlightPart[]>>
  /** The hit as the engine sent it. */
  raw: unknown
}

export interface FacetValue {
  value: string
  count: number
}

export interface SearchResult<T extends Doc = Doc> {
  hits: Hit<T>[]
  /** The number of matching documents. Some engines give an estimate. */
  total: number
  /** True when `total` is exact. */
  totalExact: boolean
  page: number
  perPage: number
  facets: Record<string, FacetValue[]>
  /** The time that the engine reports, in milliseconds, or null. */
  tookMs: number | null
  /** The response as the engine sent it. */
  raw: unknown
}

export interface SearchRequest {
  index: string
  query: SearchQuery
}

export interface SearchProvider {
  /** The provider name, for example `typesense`. */
  readonly name: string
  readonly supports: readonly Feature[]
  search<T extends Doc = Doc>(index: string, query: SearchQuery): Promise<SearchResult<T>>
  /** More than one search in one request, where the engine can. The order of the results is the order of the requests. */
  multiSearch(requests: SearchRequest[]): Promise<SearchResult[]>
}

/** A text embedder that the host gives. Scribe ships no model (ADR 0004). */
export type Embed = (text: string) => Promise<number[]>
