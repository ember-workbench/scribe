// The `postgres` search adapter (ADR 0003). It calls `POST /search-results` of a Scribe server,
// which runs the SQL. docs/protocol.md ("Search") is the contract of the request and answer.
import {
  SearchError,
  type Doc,
  type Feature,
  type Hit,
  type SearchProvider,
  type SearchQuery,
  type SearchRequest,
  type SearchResult,
} from '@scribe-ts/core'
import { MEDIA_TYPE, type ErrorObject } from '@scribe-ts/protocol'

export interface PostgresOptions {
  /** The mount path of the Scribe routes, for example `https://app.example/scribe`. */
  url: string
  /** The fetch function. The default is the global `fetch`. */
  fetch?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>
  /** Extra headers, for example a CSRF token. The browser sends the session cookie itself. */
  headers?: Record<string, string>
  /**
   * The features of the indexes on the server. The default is the `fts` strategy: text,
   * facets, highlight, typo, sort and filters. Add `vector` for `vector` or `hybrid`.
   */
  supports?: readonly Feature[]
}

const NAME = 'postgres'
const DEFAULT_FEATURES: Feature[] = ['text', 'facets', 'highlight', 'typo', 'sort', 'filters']

type ResultAttributes = Omit<SearchResult, 'raw' | 'hits'> & { hits: Omit<Hit, 'raw'>[] }
interface ResultResource {
  type: 'search-results'
  id: string
  attributes: ResultAttributes
}

type Answer = { data?: ResultResource[]; errors?: ErrorObject[] }

function parse(text: string): Answer | null {
  try {
    return text ? (JSON.parse(text) as Answer) : null
  } catch {
    // Not JSON: an error page of a proxy. The HTTP status gives the error.
    return null
  }
}

type FetchFn = NonNullable<PostgresOptions['fetch']>

/** The body of a request, before its JSON text. An error here is not a network error. */
function requestData(requests: SearchRequest[]) {
  return {
    data: requests.map(({ index, query }) => {
      // The signal does not go over the wire.
      const { signal: _signal, ...rest } = query
      return { type: 'searches', attributes: { index, query: rest } }
    }),
  }
}

interface Target {
  fetchFn: FetchFn
  endpoint: string
  /** The options are read at each request: the caller can change `headers` after the call. */
  options: PostgresOptions
}

async function post(
  { fetchFn, endpoint, options }: Target,
  requests: SearchRequest[],
): Promise<Response> {
  const signal = requests.find(r => r.query.signal)?.query.signal
  const data = requestData(requests)
  try {
    return await fetchFn(endpoint, {
      method: 'POST',
      headers: { ...options.headers, 'content-type': MEDIA_TYPE, accept: MEDIA_TYPE },
      body: JSON.stringify(data),
      ...(signal ? { signal } : {}),
    })
  } catch (caught) {
    if (signal?.aborted) throw caught
    throw new SearchError('network', 'The search endpoint did not answer', {
      provider: NAME,
      cause: caught,
    })
  }
}

function failure(response: Response, body: { document: Answer | null; text: string }) {
  const { document, text } = body
  const error = document?.errors?.[0]
  return new SearchError(
    error?.code === 'unsupported' ? 'unsupported' : SearchError.kindOf(response.status),
    error?.title ?? `HTTP ${response.status}`,
    { provider: NAME, status: response.status, raw: document ?? text },
  )
}

function toResults(document: Answer | null): SearchResult[] {
  return (document?.data ?? []).map(item => ({
    ...item.attributes,
    hits: item.attributes.hits.map(hit => ({ ...hit, raw: hit })),
    raw: item,
  }))
}

/** A search provider on the search endpoint of a Scribe server. */
export function postgres(options: PostgresOptions): SearchProvider {
  const endpoint = `${options.url.replace(/\/$/, '')}/search-results`
  const fetchFn = options.fetch ?? ((input, init) => fetch(input, init))

  const target: Target = { fetchFn, endpoint, options }

  async function multiSearch(requests: SearchRequest[]): Promise<SearchResult[]> {
    const response = await post(target, requests)
    const text = await response.text()
    const document = parse(text)
    if (!response.ok) throw failure(response, { document, text })
    return toResults(document)
  }

  const provider: SearchProvider = {
    name: NAME,
    supports: options.supports ?? DEFAULT_FEATURES,
    async search<T extends Doc = Doc>(index: string, query: SearchQuery) {
      const [result] = await multiSearch([{ index, query }])
      if (!result) throw new SearchError('engine', 'The answer has no result', { provider: NAME })
      // The server gives the documents of the index, so they have the type of the caller.
      return result as SearchResult<T>
    },
    multiSearch,
  }
  return provider
}
