// `POST /search-results` and `POST /search-tokens` (docs/protocol.md, "Search").
import { SearchError, type Filter, type SearchQuery, type SearchResult } from '@scribe-ts/core'
import type { ScribeServerConfig, SearchIndexConfig } from './config'
import { HttpError, errorObject, forbidden, invalid, notFound } from './errors'
import { policyFilter, saysYes } from './hooks'
import { attributesOf, json, readJson } from './http'
import { TOKEN_PROVIDERS, mintToken, type TokenConfig, type TokenProvider } from './tokens'
import type { Actor } from './types'

/** One search of the request: the index, its name and the checked query with the policy. */
async function prepareSearch(
  config: ScribeServerConfig,
  user: Actor | null,
  item: unknown,
  n: number,
) {
  const attributes = attributesOf({ data: item })
  const name = String(attributes['index'] ?? '')
  const index = config.search?.[name]
  // Each object has a `constructor`, and it is not an index.
  if (!index?.schema)
    throw notFound(`Index ${name}`, { source: { pointer: `/data/${n}/attributes/index` } })
  if (index.allowed != null && !saysYes(await index.allowed(user))) throw forbidden()
  const query = checkQuery(index, attributes['query'], `/data/${n}/attributes/query`)
  const policy =
    index.filter == null
      ? null
      : policyFilter(`The search index "${name}"`, await index.filter(user))
  if (policy) query.filter = query.filter ? { and: [policy, query.filter] } : policy
  return { name: index.index ?? name, index, query }
}

export async function searchResults(
  config: ScribeServerConfig,
  user: Actor | null,
  request: Request,
) {
  const body = await readJson(request)
  const items = Array.isArray(body?.['data']) ? (body['data'] as unknown[]) : []
  if (items.length === 0) throw invalid('/data', 'data is a list of searches')
  const searches = []
  for (const [n, item] of items.entries()) searches.push(await prepareSearch(config, user, item, n))
  let results
  try {
    results = await Promise.all(searches.map(s => s.index.provider.search(s.name, s.query)))
  } catch (caught) {
    if (!(caught instanceof SearchError)) throw caught
    const code = caught.kind === 'unsupported' ? 'unsupported' : 'invalid-arguments'
    throw new HttpError(422, [errorObject(422, code, caught.message)])
  }
  return json(200, { data: results.map(searchResource) })
}

export async function searchTokens(
  config: ScribeServerConfig,
  user: Actor | null,
  request: Request,
) {
  const attributes = attributesOf(await readJson(request))
  const { tokens, provider, index } = tokenTarget(config.tokens, attributes)
  if (tokens.allowed != null && !saysYes(await tokens.allowed(user, provider, index)))
    throw forbidden()
  const expiresAt = Math.floor(Date.now() / 1000) + (tokens.ttl ?? 3600)
  const filter = policyFilter('The search tokens', await tokens.filter(user, provider, index))
  return json(201, {
    data: {
      type: 'search-tokens',
      id: `${provider}:${index}:${user?.id ?? ''}`,
      attributes: {
        provider,
        index,
        token: mintToken(tokens, provider, index, filter, expiresAt),
        expiresAt: new Date(expiresAt * 1000).toISOString(),
      },
    },
  })
}

const isTokenProvider = (name: string): name is TokenProvider =>
  (TOKEN_PROVIDERS as readonly string[]).includes(name)

/** The checked provider and index of a token request. */
function tokenTarget(tokens: TokenConfig | undefined, attributes: Record<string, unknown>) {
  const provider = String(attributes['provider'] ?? '')
  const index = String(attributes['index'] ?? '')
  if (!tokens || !isTokenProvider(provider) || !tokens.keys[provider])
    throw notFound(`Token minting for ${provider}`)
  if (!tokens.indexes.includes(index)) throw notFound(`Index ${index}`)
  return { tokens, provider, index }
}

/** The resource of one search result. */
function searchResource(result: SearchResult, n: number) {
  return {
    type: 'search-results',
    id: String(n),
    attributes: {
      hits: result.hits.map(hit => ({
        id: hit.id,
        document: hit.document,
        score: hit.score,
        highlights: hit.highlights,
      })),
      total: result.total,
      totalExact: result.totalExact,
      page: result.page,
      perPage: result.perPage,
      facets: result.facets,
      tookMs: result.tookMs,
    },
  }
}

/** Checks a list of field names of a query against the names that the index allows. */
function checkFieldList(names: unknown, allowedNames: readonly string[], at: string): void {
  if (names === undefined || names === false) return
  if (!Array.isArray(names)) throw invalid(at, 'a list of field names', 'Invalid query')
  for (const [i, name] of names.entries())
    if (!allowedNames.includes(String(name)))
      throw invalid(`${at}/${i}`, `the index has no field ${String(name)}`, 'Invalid query')
}

function checkSort(sorts: SearchQuery['sort'], sortable: readonly string[], pointer: string): void {
  if (sorts !== undefined && !Array.isArray(sorts))
    throw invalid(pointer, 'a list of sort fields', 'Invalid query')
  for (const [i, sort] of (sorts ?? []).entries())
    if (!['id', ...sortable].includes(sort?.field) || !['asc', 'desc'].includes(sort?.direction))
      throw invalid(
        `${pointer}/${i}`,
        `the index cannot sort by ${String(sort?.field)}`,
        'Invalid query',
      )
}

function checkPaging(query: SearchQuery, pointer: string): void {
  for (const name of ['page', 'perPage'] as const) {
    const n = query[name]
    if (n !== undefined && (!Number.isInteger(n) || n < 1 || (name === 'perPage' && n > 250)))
      throw invalid(`${pointer}/${name}`, `${name} is a positive integer`, 'Invalid query')
  }
}

const isMissing = (value: unknown) => value === undefined || value === null
const isNumberList = (value: unknown) =>
  Array.isArray(value) && value.every(item => typeof item === 'number')
const isRatio = (value: unknown) => typeof value === 'number' && value >= 0 && value <= 1

/** Checks the vector and the ratio of a query. */
function checkSemantic(semantic: unknown, pointer: string): void {
  if (isMissing(semantic)) return
  if (typeof semantic !== 'object') throw invalid(pointer, 'semantic is an object', 'Invalid query')
  const { vector, ratio } = semantic as { vector?: unknown; ratio?: unknown }
  if (!isMissing(vector) && !isNumberList(vector))
    throw invalid(`${pointer}/vector`, 'vector is a list of numbers', 'Invalid query')
  if (!isMissing(ratio) && !isRatio(ratio))
    throw invalid(`${pointer}/ratio`, 'ratio is a number from 0 to 1', 'Invalid query')
}

/** Checks a query of the search endpoint against the fields of the index. */
function checkQuery(index: SearchIndexConfig, value: unknown, pointer: string): SearchQuery {
  if (!value || typeof value !== 'object')
    throw invalid(pointer, 'query is an object', 'Invalid query')
  const query = { ...(value as SearchQuery) }
  if (typeof query.q !== 'string') throw invalid(`${pointer}/q`, 'q is a string', 'Invalid query')
  const { searchable, facets = [], sortable = [] } = index.schema
  const known = new Set(['id', ...searchable, ...facets, ...sortable])
  checkFieldList(query.facets, facets, `${pointer}/facets`)
  checkFieldList(query.fields, searchable, `${pointer}/fields`)
  checkFieldList(query.highlight, searchable, `${pointer}/highlight`)
  checkSort(query.sort, sortable, `${pointer}/sort`)
  checkPaging(query, pointer)
  checkSemantic(query.semantic, `${pointer}/semantic`)
  if (query.filter) checkFilter(query.filter, known, `${pointer}/filter`)
  return query
}

const FILTER_OPS = ['eq', 'neq', 'in', 'nin', 'lt', 'lte', 'gt', 'gte']

/** Checks a filter that is not `and`, `or` or `not`: a field, an operator and a value. */
function checkLeaf(filter: Filter, known: Set<string>, pointer: string): void {
  if (!('field' in filter) || !known.has(filter.field))
    throw invalid(
      `${pointer}/field`,
      `the index has no field ${String((filter as { field?: unknown }).field)}`,
      'Invalid query',
    )
  if (!FILTER_OPS.includes(filter.op))
    throw invalid(`${pointer}/op`, `no operator ${String(filter.op)}`, 'Invalid query')
  if ((filter.op === 'in' || filter.op === 'nin') !== Array.isArray(filter.value))
    throw invalid(
      `${pointer}/value`,
      'in and nin take a list, other operators a value',
      'Invalid query',
    )
  const values: unknown[] = Array.isArray(filter.value) ? filter.value : [filter.value]
  if (!values.every(isParameter))
    throw invalid(`${pointer}/value`, 'a value is a text, a number or a boolean', 'Invalid query')
}

/** Postgres takes no null character in a text. An object or a nested list is no value. */
const isParameter = (value: unknown) =>
  typeof value === 'string' ? !value.includes('\0') : value === null || typeof value !== 'object'

/** The filters of an `and` or an `or`. */
function groupOf(filters: unknown, pointer: string): Filter[] {
  if (!Array.isArray(filters)) throw invalid(pointer, 'a list of filters', 'Invalid query')
  return filters
}

function checkFilter(filter: Filter, known: Set<string>, pointer: string): void {
  if (!filter || typeof filter !== 'object') throw invalid(pointer, 'a filter', 'Invalid query')
  // One call of forEach for each level, so a deep filter uses no more of the stack than before.
  if ('and' in filter)
    return groupOf(filter.and, `${pointer}/and`).forEach((f, i) =>
      checkFilter(f, known, `${pointer}/and/${i}`),
    )
  if ('or' in filter)
    return groupOf(filter.or, `${pointer}/or`).forEach((f, i) =>
      checkFilter(f, known, `${pointer}/or/${i}`),
    )
  if ('not' in filter) return checkFilter(filter.not, known, `${pointer}/not`)
  checkLeaf(filter, known, pointer)
}
