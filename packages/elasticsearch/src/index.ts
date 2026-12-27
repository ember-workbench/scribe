// The Elasticsearch and OpenSearch adapter (ADR 0001). It calls the REST API with `fetch`.
// Elasticsearch has no safe browser key, so the adapter sends no key: use a proxy (ADR 0002).
// Search API: https://www.elastic.co/docs/api/doc/elasticsearch/operation/operation-search
// Multi-search: https://www.elastic.co/docs/api/doc/elasticsearch/operation/operation-msearch
// match_all and match_none: https://www.elastic.co/guide/en/elasticsearch/reference/8.17/query-dsl-match-all-query.html
// OpenSearch match_all and match_none: https://docs.opensearch.org/latest/query-dsl/match-all/
// kNN and hybrid: https://www.elastic.co/docs/solutions/search/vector/knn
// multi_match: https://www.elastic.co/docs/reference/query-languages/query-dsl/query-dsl-multi-match-query
// Highlights: https://www.elastic.co/docs/reference/elasticsearch/rest-apis/highlighting
// OpenSearch k-NN query: https://docs.opensearch.org/latest/query-dsl/specialized/k-nn/index/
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

export type Flavor = 'elasticsearch' | 'opensearch'

export interface ElasticsearchOptions {
  /** The URL of a proxy on the host. Do not give the browser a URL of the engine itself. */
  baseUrl: string
  /** `opensearch` sends the k-NN query of OpenSearch. The default is `elasticsearch`. */
  flavor?: Flavor
  /** The fields to search for each index. `query.fields` replaces them. The default is all. */
  fields?: Record<string, string[]>
  /** The keyword field to filter, count and sort a text field, e.g. `{ author: 'author.keyword' }`. */
  keywordFields?: Record<string, string>
  /** The vector field (`dense_vector` or `knn_vector`). The default is `embedding`. */
  vectorField?: string
  /** Gives the vector of a semantic query that has no `semantic.vector` (ADR 0004). */
  embed?: Embed
  /** The weight of the vector score in a hybrid search, when the query gives no ratio. Default 0.5. */
  semanticRatio?: number
  fetch?: typeof fetch
}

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

type Query = Record<string, unknown>

const EVERYTHING: Query = { match_all: {} }
const NOTHING: Query = { match_none: {} }

type FieldFilter = Extract<Filter, { op: string }>

/** `undefined`, `null`, `NaN` and a date that is not valid are no value of a filter. */
const isMissing = (value: unknown) =>
  value === undefined || value === null || Number.isNaN(value.valueOf())

/** JSON has no infinite number, so no document has one. */
const isInfinite = (value: unknown) => value === Infinity || value === -Infinity

/** True for a range past the last number: `lt` and `lte` of `-Infinity`, `gt` and `gte` of `Infinity`. */
const isNoRange = ({ op, value }: FieldFilter) =>
  /^[lg]/.test(op) && value === (op.startsWith('l') ? -Infinity : Infinity)

/** Refuses a filter with no value (see `Filter`). */
function checkValue(filter: FieldFilter, provider: Flavor): void {
  const values: unknown[] = Array.isArray(filter.value) ? filter.value : [filter.value]
  if (values.some(isMissing))
    throw new SearchError('bad-query', `${provider}: the filter on ${filter.field} has no value.`, {
      provider,
    })
}

const not = (query: Query): Query => ({ bool: { must_not: [query] } })

const termQuery = (field: string, value: unknown): Query =>
  isInfinite(value) ? NOTHING : { term: { [field]: value } }

function termsQuery(field: string, values: unknown[]): Query {
  const finite = values.filter(value => !isInfinite(value))
  return finite.length === 0 ? NOTHING : { terms: { [field]: finite } }
}

/**
 * Translates a filter on one field. `field` is the field of the engine. An infinite bound that is left
 * is `null` in the JSON, and a range has no bound there.
 */
function fieldQuery(filter: FieldFilter, field: string): Query {
  switch (filter.op) {
    case 'eq':
      return termQuery(field, filter.value)
    case 'neq':
      return not(termQuery(field, filter.value))
    case 'in':
      return termsQuery(field, filter.value)
    case 'nin':
      return not(termsQuery(field, filter.value))
    default:
      return isNoRange(filter) ? NOTHING : { range: { [field]: { [filter.op]: filter.value } } }
  }
}

/**
 * Translates a `Filter` to the query DSL. `keyword` gives the field to use for a value. An empty
 * group and an empty list have a query of their own (see `Filter`).
 */
export function filterQuery(
  filter: Filter,
  keyword: (field: string) => string,
  provider: Flavor = 'elasticsearch',
): Query {
  if ('and' in filter)
    return filter.and.length === 0
      ? EVERYTHING
      : { bool: { filter: filter.and.map(f => filterQuery(f, keyword, provider)) } }
  if ('or' in filter)
    return filter.or.length === 0
      ? NOTHING
      : {
          bool: {
            should: filter.or.map(f => filterQuery(f, keyword, provider)),
            minimum_should_match: 1,
          },
        }
  if ('not' in filter) return not(filterQuery(filter.not, keyword, provider))
  checkValue(filter, provider)
  return fieldQuery(filter, keyword(filter.field))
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

interface EsHit {
  _id: string
  _score: number | null
  _source: Doc
  highlight?: Record<string, string[]>
}

interface EsResponse {
  took?: number
  status?: number
  error?: { reason?: string; type?: string } | string
  hits?: { total?: { value: number; relation: string }; hits: EsHit[] }
  aggregations?: Record<string, { buckets: { key: string | number; doc_count: number }[] }>
}

type Vector = NonNullable<NonNullable<SearchQuery['semantic']>['vector']>

interface VectorPlan {
  vectorField: string
  vector: Vector
  k: number
  ratio: number
  text: Query
  filter: Query[]
  q: string
}

// `bool_prefix` matches the prefix of the last word. Its fuzziness has no effect on that
// word, so a second `multi_match` allows the typos.
function textQuery(query: SearchQuery, fields: string[]): Query {
  if (query.q === '') return { match_all: {} }
  const typos =
    query.typo === false
      ? []
      : [{ multi_match: { query: query.q, fields, fuzziness: 'AUTO', lenient: true } }]
  return {
    bool: {
      should: [
        { multi_match: { query: query.q, type: 'bool_prefix', fields, lenient: true } },
        ...typos,
      ],
      minimum_should_match: 1,
    },
  }
}

function openSearchKnn(plan: VectorPlan, boost?: number): Query {
  const { vectorField, vector, k, filter } = plan
  return {
    knn: {
      [vectorField]: {
        vector,
        k,
        ...(filter[0] ? { filter: filter[0] } : {}),
        ...(boost === undefined ? {} : { boost }),
      },
    },
  }
}

function openSearchVector(plan: VectorPlan): Query {
  const { q, text, filter, ratio } = plan
  // A `bool` adds the score of the text query and of the k-NN query, each times its boost.
  return {
    query:
      q === ''
        ? openSearchKnn(plan)
        : {
            bool: {
              should: [
                { bool: { must: [text], filter, boost: 1 - ratio } },
                openSearchKnn(plan, ratio),
              ],
            },
          },
  }
}

function elasticVector(plan: VectorPlan): Query {
  const { vectorField, vector, k, q, text, filter, ratio } = plan
  const knn = {
    field: vectorField,
    query_vector: vector,
    k,
    num_candidates: Math.max(100, k),
    ...(filter[0] ? { filter: filter[0] } : {}),
  }
  // Elasticsearch adds the score of the query and of the knn, each times its boost.
  if (q === '') return { knn }
  return {
    query: { bool: { must: [text], filter, boost: 1 - ratio } },
    knn: { ...knn, boost: ratio },
  }
}

function sortPart(query: SearchQuery, keyword: (field: string) => string): Query {
  if (!query.sort?.length) return {}
  return { sort: query.sort.map(s => ({ [keyword(s.field)]: s.direction })) }
}

function facetPart(query: SearchQuery, keyword: (field: string) => string): Query {
  if (!query.facets?.length) return {}
  return {
    aggs: Object.fromEntries(query.facets.map(f => [f, { terms: { field: keyword(f) } }])),
  }
}

function highlightPart(query: SearchQuery, highlight: string[]): Query {
  if (!highlight.length || query.q === '') return {}
  return {
    highlight: {
      pre_tags: [PRE],
      post_tags: [POST],
      fields: Object.fromEntries(highlight.map(f => [f, { number_of_fragments: 0 }])),
    },
  }
}

export function elasticsearch(options: ElasticsearchOptions): SearchProvider {
  const name = options.flavor ?? 'elasticsearch'
  const send = options.fetch ?? ((...args: Parameters<typeof fetch>) => fetch(...args))
  const base = options.baseUrl.replace(/\/$/, '')
  const vectorField = options.vectorField ?? 'embedding'
  const keyword = (field: string) => options.keywordFields?.[field] ?? field

  async function resolveVector(query: SearchQuery) {
    const given = query.semantic?.vector
    if (given || !query.semantic) return given
    if (!options.embed) throw SearchError.unsupported(name, 'vector')
    return options.embed(query.q)
  }

  function settings(index: string, query: SearchQuery) {
    const fields = query.fields ?? options.fields?.[index] ?? ['*']
    return {
      page: query.page ?? 1,
      perPage: query.perPage ?? 20,
      fields,
      highlight: query.highlight === false ? [] : (query.highlight ?? query.fields ?? fields),
      ratio: query.semantic?.ratio ?? options.semanticRatio ?? 0.5,
    }
  }

  async function body(index: string, query: SearchQuery) {
    const vector = await resolveVector(query)
    const { page, perPage, fields, highlight, ratio } = settings(index, query)
    const filter = query.filter ? [filterQuery(query.filter, keyword, name)] : []
    const text = textQuery(query, fields)
    const plan = { vectorField, k: page * perPage, ratio, text, filter, q: query.q }
    let search: Query = { query: { bool: { must: [text], filter } } }
    if (vector && name === 'opensearch') search = openSearchVector({ ...plan, vector })
    else if (vector) search = elasticVector({ ...plan, vector })
    return {
      ...search,
      from: (page - 1) * perPage,
      size: perPage,
      track_total_hits: true,
      _source: { excludes: [vectorField] },
      ...sortPart(query, keyword),
      ...facetPart(query, keyword),
      ...highlightPart(query, highlight),
    }
  }

  const fail = (status: number, raw: EsResponse | undefined) => {
    const reason = typeof raw?.error === 'string' ? raw.error : raw?.error?.reason
    return new SearchError(SearchError.kindOf(status), `${name}: ${reason ?? `HTTP ${status}`}`, {
      provider: name,
      status,
      raw,
    })
  }

  async function post(path: string, payload: string, type: string, signal?: AbortSignal) {
    let response: Response
    try {
      response = await send(`${base}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': type },
        body: payload,
        ...(signal ? { signal } : {}),
      })
    } catch (cause) {
      if (signal?.aborted) throw cause
      throw new SearchError('network', `${name}: the request failed.`, { provider: name, cause })
    }
    const raw = (await response.json().catch(() => undefined)) as EsResponse | undefined
    if (!response.ok) throw fail(response.status, raw)
    return raw
  }

  function result<T extends Doc>(raw: EsResponse, page: number, perPage: number): SearchResult<T> {
    if (raw.error) throw fail(raw.status ?? 500, raw)
    return {
      hits: (raw.hits?.hits ?? []).map(hit => ({
        id: hit._id,
        document: { ...hit._source, id: hit._source.id ?? hit._id } as T,
        score: hit._score,
        highlights: Object.fromEntries(
          Object.entries(hit.highlight ?? {}).map(([field, [value = '']]) => [
            field,
            highlightParts(value),
          ]),
        ) as SearchResult<T>['hits'][number]['highlights'],
        raw: hit,
      })),
      total: raw.hits?.total?.value ?? 0,
      totalExact: raw.hits?.total?.relation === 'eq',
      page,
      perPage,
      facets: Object.fromEntries(
        Object.entries(raw.aggregations ?? {}).map(([field, agg]) => [
          field,
          agg.buckets.map(b => ({ value: String(b.key), count: b.doc_count })),
        ]),
      ),
      tookMs: raw.took ?? null,
      raw,
    }
  }

  return {
    name,
    supports: SUPPORTS,
    async search<T extends Doc = Doc>(index: string, query: SearchQuery) {
      const payload = await body(index, query)
      const raw = await post(
        `/${encodeURIComponent(index)}/_search`,
        JSON.stringify(payload),
        'application/json',
        query.signal,
      )
      return result<T>(raw ?? {}, query.page ?? 1, query.perPage ?? 20)
    },
    async multiSearch(requests: SearchRequest[]) {
      const lines = await Promise.all(
        requests.map(async r => [
          JSON.stringify({ index: r.index }),
          JSON.stringify(await body(r.index, r.query)),
        ]),
      )
      const signal = requests.find(r => r.query.signal)?.query.signal
      const raw = (await post(
        '/_msearch',
        lines.flat().join('\n') + '\n',
        'application/x-ndjson',
        signal,
      )) as { responses: EsResponse[] }
      return raw.responses.map((r, i) =>
        result(r, requests[i]?.query.page ?? 1, requests[i]?.query.perPage ?? 20),
      )
    },
  }
}
