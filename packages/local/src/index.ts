// The engine documentation: see the top of `engines.ts`.
import {
  SearchError,
  type Doc,
  type Embed,
  type Feature,
  type Filter,
  type HighlightPart,
  type Hit,
  type SearchProvider,
  type SearchQuery,
  type SearchRequest,
  type SearchResult,
} from '@scribe-ts/core'
import {
  MINISEARCH_FEATURES,
  ORAMA_FEATURES,
  miniSearchEngine,
  oramaEngine,
  words,
  type Engine,
  type EngineHit,
  type IndexSource,
} from './engines'

export type LocalEngine = 'orama' | 'minisearch'

export interface LocalIndex<T extends Doc = Doc> {
  /** An `IndexSchema` from `defineIndex()`, or the same fields. */
  schema: {
    searchable: readonly string[]
    facets?: readonly string[]
    sortable?: readonly string[]
    vector?: string
  }
  docs: T[]
}

export interface LocalOptions {
  /** The engine. Orama has vector and hybrid search. MiniSearch is smaller. */
  engine: LocalEngine
  indexes: Record<string, LocalIndex>
  /** Makes the query vector when `semantic` has no `vector` (ADR 0004). */
  embed?: Embed | undefined
}

const ENGINES: Record<LocalEngine, [readonly Feature[], (source: IndexSource) => Engine]> = {
  orama: [ORAMA_FEATURES, oramaEngine],
  minisearch: [MINISEARCH_FEATURES, miniSearchEngine],
}

/**
 * An in-browser search provider. It keeps the documents in memory and indexes them on the
 * first search. The engine matches and ranks the typed words (and the vector, on Orama). The
 * provider then applies the filter, counts the facets, sorts and cuts the page (ADR 0040).
 */
export function local(options: LocalOptions): SearchProvider {
  const engine = ENGINES[options.engine]
  if (!engine) throw new TypeError(`local: unknown engine "${String(options.engine)}".`)
  return new LocalProvider(options, ...engine)
}

interface Built {
  source: LocalIndex
  engine: Engine
  /** The position of each document, to keep the order of equal sort values. */
  position: Map<string, number>
  docs: Map<string, Doc>
}

class LocalProvider implements SearchProvider {
  readonly name = 'local'
  private readonly built = new Map<string, Built>()

  constructor(
    private readonly options: LocalOptions,
    readonly supports: readonly Feature[],
    private readonly makeEngine: (source: IndexSource) => Engine,
  ) {}

  async multiSearch(requests: SearchRequest[]): Promise<SearchResult[]> {
    return Promise.all(requests.map(request => this.search(request.index, request.query)))
  }

  async search<T extends Doc = Doc>(
    indexName: string,
    query: SearchQuery,
  ): Promise<SearchResult<T>> {
    query.signal?.throwIfAborted()
    const index = this.index(indexName)
    const features = this.checkFeatures(query)

    const fields = query.fields ?? [...index.source.schema.searchable]
    const found = await index.engine.match({
      q: query.q,
      fields,
      typo: query.typo ?? true,
      vector: await this.queryVector(index.source, query),
      hybrid: features.includes('hybrid'),
    })
    query.signal?.throwIfAborted()

    const matched = filterHits(found.hits, index.docs, query.filter)
    const facets = countFacets(matched, query.facets ?? [])
    sortMatched(matched, query.sort ?? [], index.position)

    const { hits, page, perPage } = cutPage<T>(matched, query, fields)
    return {
      hits,
      total: matched.length,
      totalExact: true,
      page,
      perPage,
      facets,
      tookMs: null,
      raw: found.raw,
    }
  }

  private checkFeatures(query: SearchQuery): Feature[] {
    const features = needs(query)
    for (const feature of features)
      if (!this.supports.includes(feature)) throw SearchError.unsupported(this.name, feature)
    return features
  }

  private index(name: string): Built {
    const done = this.built.get(name)
    if (done) return done
    const source = this.options.indexes[name]
    // Each object has a `constructor`, and it is not an index.
    if (!source?.docs)
      throw new SearchError('not-found', `No index ${name}`, { provider: this.name, status: 404 })
    const built: Built = {
      source,
      engine: this.makeEngine(source),
      position: new Map(source.docs.map((doc, i) => [doc.id, i])),
      docs: new Map(source.docs.map(doc => [doc.id, doc])),
    }
    this.built.set(name, built)
    return built
  }

  private async queryVector(source: LocalIndex, query: SearchQuery): Promise<number[] | null> {
    if (!query.semantic) return null
    if (!source.schema.vector) throw SearchError.unsupported(this.name, 'vector')
    if (query.semantic.vector) return query.semantic.vector
    if (!this.options.embed) throw SearchError.unsupported(this.name, 'vector')
    return this.options.embed(query.q)
  }
}

type Matched = { hit: EngineHit; doc: Doc }

function filterHits(
  hits: EngineHit[],
  docs: Map<string, Doc>,
  filter: Filter | undefined,
): Matched[] {
  if (filter) checkValues(filter)
  return hits.flatMap(hit => {
    const doc = docs.get(hit.id)
    return doc && (!filter || passes(doc, filter)) ? [{ hit, doc }] : []
  })
}

/** The items of a list field, or the one value. A field with no value has none. */
const itemsOf = (value: unknown): unknown[] =>
  (Array.isArray(value) ? value : [value]).filter(item => item !== undefined && item !== null)

const facetValues = (doc: Doc, field: string): string[] => itemsOf(read(doc, field)).map(String)

function countFacets(matched: Matched[], fields: readonly string[]): SearchResult['facets'] {
  const facets: SearchResult['facets'] = {}
  for (const field of fields) {
    const counts = new Map<string, number>()
    for (const { doc } of matched) {
      for (const item of facetValues(doc, field)) counts.set(item, (counts.get(item) ?? 0) + 1)
    }
    facets[field] = [...counts]
      .map(([value, count]) => ({ value, count }))
      .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value))
  }
  return facets
}

function sortMatched(
  matched: Matched[],
  sort: NonNullable<SearchQuery['sort']>,
  position: Map<string, number>,
): void {
  if (sort.length === 0) return
  matched.sort((a, b) => {
    for (const { field, direction } of sort) {
      const order = compare(read(a.doc, field), read(b.doc, field))
      if (order !== 0) return direction === 'asc' ? order : -order
    }
    return (position.get(a.doc.id) ?? 0) - (position.get(b.doc.id) ?? 0)
  })
}

/** The hits of the page of the query. A page and a page size are at least 1. */
function cutPage<T extends Doc>(matched: Matched[], query: SearchQuery, fields: string[]) {
  const page = Math.max(1, query.page ?? 1)
  const perPage = Math.max(1, query.perPage ?? 20)
  const highlightFields = query.highlight === false ? [] : (query.highlight ?? fields)
  const hits = matched
    .slice((page - 1) * perPage, page * perPage)
    .map(entry => toHit<T>(entry, highlightFields))
  return { hits, page, perPage }
}

function toHit<T extends Doc>({ hit, doc }: Matched, highlightFields: readonly string[]): Hit<T> {
  return {
    id: doc.id,
    document: doc as T,
    score: hit.score,
    highlights: Object.fromEntries(
      highlightFields
        .filter(field => typeof read(doc, field) === 'string')
        .map(field => [field, highlight(String(read(doc, field)), hit.marks)]),
    ) as Hit<T>['highlights'],
    raw: hit.raw,
  }
}

function needs(query: SearchQuery): Feature[] {
  const needs: Feature[] = []
  if (query.filter) needs.push('filters')
  if (query.facets?.length) needs.push('facets')
  if (query.sort?.length) needs.push('sort')
  // Typed words and a given vector are a hybrid search. Typed words alone are embedded.
  if (query.semantic)
    needs.push(query.semantic.vector && words(query.q).length > 0 ? 'hybrid' : 'vector')
  return needs
}

const read = (doc: Doc, name: string): unknown => (doc as unknown as Record<string, unknown>)[name]

function compare(a: unknown, b: unknown): number {
  if (typeof a === 'number' && typeof b === 'number') return a - b
  return String(a ?? '').localeCompare(String(b ?? ''), 'en', { numeric: true })
}

/**
 * True when the document passes the filter. Equality is exact, as in a keyword field. A list
 * field passes when one item does, so a filter on a facet value finds the documents of its
 * count. A field with no value is in no range. An empty `or` and an empty `in` match nothing.
 */
export function matches(doc: Doc, filter: Filter): boolean {
  checkValues(filter)
  return passes(doc, filter)
}

function passes(doc: Doc, filter: Filter): boolean {
  if ('and' in filter) return filter.and.every(f => passes(doc, f))
  if ('or' in filter) return filter.or.some(f => passes(doc, f))
  if ('not' in filter) return !passes(doc, filter.not)
  return testField(read(doc, filter.field), filter)
}

/** `undefined`, `null` and `NaN` are no value of a filter. */
const isMissing = (value: unknown) => value === undefined || value === null || Number.isNaN(value)

/** Refuses a filter with no value (see `Filter`). */
function checkValues(filter: Filter): void {
  if ('and' in filter) return filter.and.forEach(checkValues)
  if ('or' in filter) return filter.or.forEach(checkValues)
  if ('not' in filter) return checkValues(filter.not)
  const values: unknown[] = Array.isArray(filter.value) ? filter.value : [filter.value]
  if (values.some(isMissing))
    throw new SearchError('bad-query', `local: the filter on ${filter.field} has no value.`, {
      provider: 'local',
    })
}

type FieldFilter = Extract<Filter, { op: string }>

type RangeOp = Exclude<FieldFilter['op'], 'eq' | 'neq' | 'in' | 'nin'>

/** True when the value, or one item of a list, is equal to one of `wanted`. */
const isOneOf = (value: unknown, wanted: unknown[]) =>
  (Array.isArray(value) ? value : [value]).some(item => wanted.includes(item))

function testField(value: unknown, filter: FieldFilter): boolean {
  switch (filter.op) {
    case 'eq':
      return isOneOf(value, [filter.value])
    case 'neq':
      return !isOneOf(value, [filter.value])
    case 'in':
      return isOneOf(value, filter.value)
    case 'nin':
      return !isOneOf(value, filter.value)
    default:
      return itemsOf(value).some(item => inRange(compare(item, filter.value), filter.op))
  }
}

function inRange(order: number, op: RangeOp): boolean {
  switch (op) {
    case 'lt':
      return order < 0
    case 'lte':
      return order <= 0
    case 'gt':
      return order > 0
    case 'gte':
      return order >= 0
  }
}

/** Splits a text into parts that join back to the text. A matched word is a match part. */
export function highlight(text: string, marks: (word: string) => boolean): HighlightPart[] {
  const parts: HighlightPart[] = []
  for (const piece of text.split(/([\p{L}\p{N}]+)/u)) {
    if (!piece) continue
    const match = /[\p{L}\p{N}]/u.test(piece) && marks(piece.toLowerCase())
    const last = parts[parts.length - 1]
    if (last && last.match === match) last.text += piece
    else parts.push({ text: piece, match })
  }
  return parts
}
