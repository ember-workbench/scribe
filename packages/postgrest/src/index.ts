// The `postgrest` search adapter (ADR 0003). It calls the RPC function `scribe_search` through
// PostgREST (Neon Data API, Supabase). The package ships the function: SEARCH_MIGRATION.
//
// - Functions (POST /rpc/<name>, named arguments):
//   https://docs.postgrest.org/en/stable/references/api/functions.html
// - Errors (PTxyz gives HTTP xyz): https://docs.postgrest.org/en/stable/references/errors.html
// - Schemas (Content-Profile): https://docs.postgrest.org/en/stable/references/api/schemas.html
import {
  SearchError,
  type Doc,
  type Feature,
  type HighlightPart,
  type Hit,
  type SearchProvider,
  type SearchQuery,
  type SearchRequest,
  type SearchResult,
} from '@scribe-ts/core'

export { SEARCH_MIGRATION } from './migration'

export interface PostgrestOptions {
  /** The PostgREST root, for example `https://<project>.supabase.co/rest/v1`. */
  url: string
  /** The fetch function. The default is the global `fetch`. */
  fetch?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>
  /** For example `apikey` and `Authorization: Bearer <jwt>`. Row level security uses the JWT. */
  headers?: Record<string, string>
  /** The schema of the function (`Content-Profile`). The default is the first PostgREST schema. */
  schema?: string
  /** The name of the function. The default is `scribe_search`. */
  function?: string
}

const NAME = 'postgrest'
const FEATURES: Feature[] = ['text', 'facets', 'highlight', 'typo', 'sort', 'filters']
const START = '\u0002'
const STOP = '\u0003'

type Answer = Omit<SearchResult, 'raw' | 'hits'> & {
  hits: (Omit<Hit, 'raw' | 'highlights'> & { highlights: Record<string, string> })[]
}

/** The parts of one piece of a headline: the text of a match, then the text after it. */
function afterStart(piece: string): HighlightPart[] {
  const [matched = '', rest = ''] = piece.split(STOP)
  return [
    ...(matched ? [{ text: matched, match: true }] : []),
    ...(rest ? [{ text: rest, match: false }] : []),
  ]
}

/** Splits a ts_headline text of `scribe_search` into parts at the markers. */
function parts(text: string): HighlightPart[] {
  // Split first: a destructuring of the call would change the message of a TypeError.
  const split = text.split(START)
  const [first = '', ...pieces] = split
  return [...(first ? [{ text: first, match: false }] : []), ...pieces.flatMap(afterStart)]
}

function parse(text: string): unknown {
  try {
    return text ? JSON.parse(text) : null
  } catch {
    // Not JSON: an error page of a proxy. The HTTP status gives the error.
    return null
  }
}

/** The headers of a request. */
function requestHeaders(options: PostgrestOptions): Record<string, string> {
  return {
    ...options.headers,
    'content-type': 'application/json',
    accept: 'application/json',
    ...(options.schema ? { 'content-profile': options.schema } : {}),
  }
}

/** The error of a response that is not ok. */
function responseError(response: Response, body: unknown): SearchError {
  const error = (body ?? {}) as { message?: string; hint?: string | null }
  return new SearchError(
    error.hint === 'unsupported' ? 'unsupported' : SearchError.kindOf(response.status),
    error.message ?? `HTTP ${response.status}`,
    { provider: NAME, status: response.status, raw: body },
  )
}

/** The result of an answer body: the highlights are split into parts. */
function toResult(body: unknown): SearchResult {
  const answer = body as Answer
  return {
    ...answer,
    hits: answer.hits.map(hit => ({
      ...hit,
      highlights: Object.fromEntries(
        Object.entries(hit.highlights ?? {}).map(([field, text]) => [field, parts(text)]),
      ),
      raw: hit,
    })),
    raw: body,
  }
}

/** A search provider on the `scribe_search` RPC function of PostgREST. */
export function postgrest(options: PostgrestOptions): SearchProvider {
  const endpoint = `${options.url.replace(/\/$/, '')}/rpc/${options.function ?? 'scribe_search'}`
  const fetchFn = options.fetch ?? ((input, init) => fetch(input, init))

  async function send(index: string, query: SearchQuery): Promise<Response> {
    const { signal, ...rest } = query
    try {
      return await fetchFn(endpoint, {
        method: 'POST',
        headers: requestHeaders(options),
        body: JSON.stringify({ request: { index, query: rest } }),
        ...(signal ? { signal } : {}),
      })
    } catch (caught) {
      if (signal?.aborted) throw caught
      throw new SearchError('network', 'PostgREST did not answer', {
        provider: NAME,
        cause: caught,
      })
    }
  }

  async function search<T extends Doc = Doc>(index: string, query: SearchQuery) {
    const response = await send(index, query)
    const body = parse(await response.text())
    if (!response.ok) throw responseError(response, body)
    return toResult(body) as SearchResult<T>
  }

  return {
    name: NAME,
    supports: FEATURES,
    search,
    // PostgREST calls one function for each request, so the searches run side by side.
    multiSearch: (requests: SearchRequest[]) =>
      Promise.all(requests.map(r => search(r.index, r.query))),
  }
}
