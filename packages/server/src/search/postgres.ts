// Postgres search for `POST /search-results` (ADR 0003). This file is the reference SQL: the
// Rails, Python and Laravel servers copy it.
//
// - Full text search: https://www.postgresql.org/docs/current/textsearch-controls.html
// - ts_headline: https://www.postgresql.org/docs/current/textsearch-controls.html#TEXTSEARCH-HEADLINE
// - pg_trgm word_similarity: https://www.postgresql.org/docs/current/pgtrgm.html
// - pgvector distance operators: https://github.com/pgvector/pgvector#querying
// - ParadeDB match operators: https://www.paradedb.com/docs/reference/full-text/match.md
// - ParadeDB score: https://www.paradedb.com/docs/reference/full-text/score.md
// - ParadeDB fuzzy: https://www.paradedb.com/docs/reference/full-text/fuzzy.md
// - Neon lakebase_text (<@>, to_bm25query): https://neon.com/docs/extensions/lakebase-text
// - Reciprocal rank fusion: https://plg.uwaterloo.ca/~gvcormac/cormacksigir09-rrf.pdf
import {
  SearchError,
  type Doc,
  type Feature,
  type Filter,
  type HighlightPart,
  type SearchProvider,
  type SearchQuery,
  type SearchResult,
} from '@scribe-ts/core'
import type { Queryable } from '../postgres-store'

/**
 * The SQL strategy of an index (ADR 0003).
 * - `fts`: tsvector and `ts_rank_cd`, with pg_trgm `word_similarity` for typos.
 * - `bm25-paradedb`: the ParadeDB index (`pg_search`) and `pdb.score`.
 * - `bm25-lakebase`: the `fts` match, ranked by the Neon `lakebase_bm25` index (`<@>`).
 * - `vector`: pgvector cosine distance.
 * - `hybrid`: `fts` (or `keyword`) and `vector`, mixed with reciprocal rank fusion.
 */
export type Strategy = 'fts' | 'bm25-paradedb' | 'bm25-lakebase' | 'vector' | 'hybrid'

export interface PostgresIndex {
  /** The table or view, for example `books` or `public.books`. It has a text column `id`. */
  table: string
  strategy: Strategy
  /** The fields of the index. Each field is a column of the table. */
  schema: {
    searchable: readonly string[]
    facets?: readonly string[]
    sortable?: readonly string[]
    /** The pgvector column, for `vector` and `hybrid`. */
    vector?: string
    /**
     * Columns that only a filter of the server uses, for example the `owner` of a policy filter.
     * The search endpoint checks the query of the client without them.
     */
    filterable?: readonly string[]
  }
  /** The keyword strategy of `hybrid`. The default is `fts`. */
  keyword?: 'fts' | 'bm25-paradedb' | 'bm25-lakebase'
  /** The text search configuration of `fts`. The default is `simple` (no stemming). */
  language?: string
  /**
   * A stored tsvector column of the searchable fields (`tsvectorColumnSql`). `fts` uses it,
   * and its GIN index, when the query searches all the searchable fields.
   */
  tsvector?: string
  /**
   * `bm25-lakebase`: the name of the `lakebase_bm25` index on the `tsvector` column, for
   * example `CREATE INDEX books_search_bm25 ON books USING lakebase_bm25 (search)`.
   */
  bm25Index?: string
}

const PLAIN = /^[a-z_][a-z0-9_]*$/

/**
 * The Postgres indexer (plan decision 9): SQL that adds a stored tsvector column of the
 * searchable fields, and a GIN index on it. Postgres updates a generated column on each write,
 * so no trigger is necessary, and bulk updates also keep it up to date.
 */
export function tsvectorColumnSql(options: {
  table: string
  fields: readonly string[]
  column?: string
  language?: string
}): string {
  const column = options.column ?? 'search'
  const language = options.language ?? 'simple'
  const names = [...options.table.split('.'), ...options.fields, column, language]
  if (!names.every(name => PLAIN.test(name)))
    throw new TypeError('tsvectorColumnSql: each name must be a plain lower-case identifier.')
  const weights = ['A', 'B', 'C', 'D']
  const expression = options.fields
    .map(
      (field, i) =>
        `setweight(to_tsvector('${language}'::regconfig, coalesce(${ident(field)}::text, '')), '${weights[Math.min(i, 3)]}')`,
    )
    .join(' || ')
  const bare = options.table.split('.').pop() as string
  return [
    `ALTER TABLE ${table(options.table)} ADD COLUMN IF NOT EXISTS ${ident(column)} tsvector`,
    `  GENERATED ALWAYS AS (${expression}) STORED;`,
    `CREATE INDEX IF NOT EXISTS ${ident(`${bare}_${column}_idx`)} ON ${table(options.table)} USING gin (${ident(column)});`,
  ].join('\n')
}

export interface PostgresSearchOptions {
  pool: Queryable
  indexes: Record<string, PostgresIndex>
}

const NAME = 'postgres'
const FEATURES: Record<Strategy, Feature[]> = {
  fts: ['text', 'facets', 'highlight', 'typo', 'sort', 'filters'],
  'bm25-paradedb': ['text', 'facets', 'highlight', 'typo', 'sort', 'filters'],
  'bm25-lakebase': ['text', 'facets', 'highlight', 'typo', 'sort', 'filters'],
  vector: ['vector', 'facets', 'sort', 'filters'],
  hybrid: ['text', 'facets', 'highlight', 'typo', 'sort', 'filters', 'vector', 'hybrid'],
}
/** pg_trgm `word_similarity` from this value is a typo match. It is the pg_trgm default. */
const TYPO_SIMILARITY = 0.6
/** The RRF constant k of Cormack et al. */
const RRF_K = 60
/** The depth of each ranked list that RRF mixes. */
const RRF_DEPTH = 200
// Markers for ts_headline. They cannot be in a document: they are control characters.
const START = '\u0002'
const STOP = '\u0003'

/** Quotes an identifier. The names come from the index config, not from the client. */
const ident = (name: string) => `"${name.replace(/"/g, '""')}"`
const table = (name: string) => name.split('.').map(ident).join('.')

/** The words of a query: letters and digits, in lower case. */
const words = (q: string) => q.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []

/** The words as one tsquery: all words, the last one as a prefix. */
const prefixed = (terms: string[]) =>
  terms.map((term, i) => (i === terms.length - 1 ? `${term}:*` : term)).join(' & ')

/** Collects the parameters of one statement. `p(value)` gives its placeholder. */
class Params {
  readonly values: unknown[] = []
  p = (value: unknown) => {
    this.values.push(value)
    return `$${this.values.length}`
  }
}

/** A search provider on Postgres tables. The server serves it on `POST /search-results`. */
export function postgresSearch(options: PostgresSearchOptions): SearchProvider {
  const features = [
    ...new Set(Object.values(options.indexes).flatMap(index => FEATURES[index.strategy])),
  ]
  const provider: SearchProvider = {
    name: NAME,
    supports: features,
    async search<T extends Doc = Doc>(name: string, query: SearchQuery) {
      const index = options.indexes[name]
      if (!index)
        throw new SearchError('not-found', `Index ${name} does not exist`, { provider: NAME })
      try {
        return (await run(options.pool, index, query)) as SearchResult<T>
      } catch (caught) {
        if (caught instanceof SearchError) throw caught
        const message = caught instanceof Error ? caught.message : String(caught)
        throw new SearchError('engine', message, { provider: NAME, cause: caught })
      }
    },
    multiSearch: requests => Promise.all(requests.map(r => provider.search(r.index, r.query))),
  }
  return provider
}

type LeafOp = Extract<Filter, { op: string }>['op']

/** The SQL of each comparison. `column` is the quoted column, `value` is the placeholder. */
const COMPARISONS: Record<LeafOp, (column: string, value: string) => string> = {
  eq: (column, value) => `${column} = ${value}`,
  neq: (column, value) => `${column} IS DISTINCT FROM ${value}`,
  in: (column, value) => `${column} = ANY(${value})`,
  nin: (column, value) => `NOT (${column} = ANY(${value}))`,
  lt: (column, value) => `${column} < ${value}`,
  lte: (column, value) => `${column} <= ${value}`,
  gt: (column, value) => `${column} > ${value}`,
  gte: (column, value) => `${column} >= ${value}`,
}

/**
 * The SQL of a filter. Each value is a parameter. Each field must be a field of the index. A leaf
 * with an `op` that is not one of `COMPARISONS` has no SQL: the result is an empty text, and its
 * value is no parameter. A real filter is never empty, so the empty text marks this case.
 */
function filterSql(filter: Filter, fields: Set<string>, params: Params): string {
  if ('and' in filter)
    return `(${filter.and.map(f => filterSql(f, fields, params)).join(' AND ') || 'true'})`
  if ('or' in filter)
    return `(${filter.or.map(f => filterSql(f, fields, params)).join(' OR ') || 'false'})`
  // The old code wrote the text "undefined" for a `not` of a leaf with no SQL.
  if ('not' in filter) return `(NOT ${filterSql(filter.not, fields, params) || 'undefined'})`
  if (!fields.has(filter.field))
    throw new SearchError('bad-query', `The index has no field ${filter.field}`, { provider: NAME })
  const comparison = comparisonOf(filter.op)
  return comparison ? comparison(`t.${ident(filter.field)}`, params.p(filter.value)) : ''
}

/** The SQL writer of an op, or undefined when the op is not valid. It reads own keys only. */
function comparisonOf(op: unknown): ((column: string, value: string) => string) | undefined {
  return typeof op === 'string' && Object.hasOwn(COMPARISONS, op)
    ? COMPARISONS[op as LeafOp]
    : undefined
}

/** The SQL parts of a keyword query on one statement. */
interface Keyword {
  /** True when the row matches each word. */
  match: string
  // The parts below add their parameters only when a statement uses them.
  /** The score of the row. Higher is better. */
  score(): string
  /** The tsquery, for ts_headline. */
  tsquery(): string
  /** The text search configuration, for ts_headline. */
  config(): string
}

/** The input of a keyword builder. */
interface KeywordInput {
  index: PostgresIndex
  fields: string[]
  terms: string[]
  typo: boolean
  params: Params
}

const WEIGHTS = ['A', 'B', 'C', 'D']

/** The tsvector of the fields: the stored column, or the weighted vector of the fields. */
function ftsVector({ index, fields }: KeywordInput, config: string): string {
  if (index.tsvector && fields.join() === index.schema.searchable.join())
    return `t.${ident(index.tsvector)}`
  return fields
    .map(
      (f, i) =>
        `setweight(to_tsvector(${config}, coalesce(t.${ident(f)}::text, '')), '${WEIGHTS[Math.min(i, 3)]}')`,
    )
    .join(' || ')
}

/**
 * `fts`: each word must match. A word matches the weighted tsvector of the searchable fields
 * (the last word as a prefix, because the user is still typing). With typos on, a word of four
 * or more letters also matches by pg_trgm `word_similarity`.
 */
function fts(input: KeywordInput): Keyword {
  const { fields, terms, typo, params } = input
  const config = `${params.p(input.index.language ?? 'simple')}::regconfig`
  const vector = ftsVector(input, config)
  const text = `concat_ws(' ', ${fields.map(f => `t.${ident(f)}::text`).join(', ')})`
  const tsTerm = (term: string, last: boolean) =>
    `to_tsquery(${config}, ${params.p(last ? `${term}:*` : term)})`
  const match = terms
    .map((term, i) => {
      const exact = `(${vector}) @@ ${tsTerm(term, i === terms.length - 1)}`
      if (!typo || term.length <= 3) return `(${exact})`
      return `(${exact} OR word_similarity(${params.p(term)}, ${text}) >= ${TYPO_SIMILARITY})`
    })
    .join(' AND ')
  const tsquery = () => `to_tsquery(${config}, ${params.p(prefixed(terms))})`
  // ts_rank_cd ranks the exact words. word_similarity orders the typo matches after them.
  const score = () =>
    `(ts_rank_cd(${vector}, ${tsquery()}) + 0.01 * word_similarity(${params.p(terms.join(' '))}, ${text}))`
  return { match, score, tsquery, config: () => config }
}

/**
 * `bm25-paradedb`: each word must match one searchable field (`|||`), with `pdb.fuzzy` for
 * typos and a prefix on the last word. The table needs a ParadeDB index on its id and its
 * searchable fields: `CREATE INDEX ON books USING paradedb (id, title, author)`.
 */
function bm25({ index, fields, terms, typo, params }: KeywordInput): Keyword {
  const match = terms
    .map((term, i) => {
      const last = i === terms.length - 1
      const distance = typo && term.length > 3 ? 1 : 0
      const value = `${params.p(term)}::pdb.fuzzy(${distance}${last ? ', t' : ''})`
      return `(${fields.map(f => `t.${ident(f)} ||| ${value}`).join(' OR ')})`
    })
    .join(' AND ')
  const config = () => `${params.p(index.language ?? 'simple')}::regconfig`
  const tsquery = () => `to_tsquery(${config()}, ${params.p(prefixed(terms))})`
  return { match, score: () => 'pdb.score(t.id)', tsquery, config }
}

/**
 * `bm25-lakebase`: the Neon docs give no prefix or typo matching for `lakebase_bm25`, so the
 * match is the `fts` match. The score is the BM25 score of the index. `<@>` gives a negative
 * score (lower is better), so the score here is its negation.
 */
function lakebase(input: KeywordInput): Keyword {
  const { index, terms, params } = input
  if (!index.tsvector || !index.bm25Index)
    throw new SearchError(
      'unsupported',
      'bm25-lakebase needs the index options tsvector and bm25Index',
      { provider: NAME },
    )
  const base = fts(input)
  const column = `t.${ident(index.tsvector)}`
  return {
    ...base,
    score: () =>
      `-(${column} <@> to_bm25query(to_tsvector(${base.config()}, ${params.p(terms.join(' '))}), ${params.p(index.bm25Index)}))`,
  }
}

/** Splits the text of ts_headline into parts at the markers. */
function parts(text: string): HighlightPart[] {
  const result: HighlightPart[] = []
  for (const [n, piece] of text.split(START).entries()) {
    if (n === 0) {
      if (piece) result.push({ text: piece, match: false })
      continue
    }
    const [matched = '', rest = ''] = piece.split(STOP)
    if (matched) result.push({ text: matched, match: true })
    if (rest) result.push({ text: rest, match: false })
  }
  return result
}

/** What each statement of one search needs. */
interface Plan {
  pool: Queryable
  index: PostgresIndex
  query: SearchQuery
  terms: string[]
  vector: number[] | undefined
  fields: string[]
  known: Set<string>
  /** The FROM source: the table with its alias. */
  from: string
  /** The keyword builder of the index. */
  keywordBuilder: (input: KeywordInput) => Keyword
}

/** The keyword builder of a keyword strategy. */
const KEYWORD_BUILDERS = {
  fts,
  'bm25-paradedb': bm25,
  'bm25-lakebase': lakebase,
} as const

/** Throws when the index cannot run the query. */
function assertSupported(index: PostgresIndex, terms: string[], vector: unknown): void {
  const supported = FEATURES[index.strategy]
  if (terms.length > 0 && !supported.includes('text')) throw SearchError.unsupported(NAME, 'text')
  if (vector) assertVectorSupported(index, terms.length > 0)
}

function assertVectorSupported(index: PostgresIndex, withText: boolean): void {
  const supported = FEATURES[index.strategy]
  if (!supported.includes('vector')) throw SearchError.unsupported(NAME, 'vector')
  if (withText && !supported.includes('hybrid')) throw SearchError.unsupported(NAME, 'hybrid')
  if (!index.schema.vector)
    throw new SearchError('unsupported', 'The index has no vector column', { provider: NAME })
}

function makePlan(pool: Queryable, index: PostgresIndex, query: SearchQuery): Plan {
  const vector = query.semantic?.vector
  const terms = words(query.q)
  assertSupported(index, terms, vector)
  const { searchable, facets = [], sortable = [], filterable = [] } = index.schema
  const strategy = index.strategy === 'hybrid' ? (index.keyword ?? 'fts') : index.strategy
  return {
    pool,
    index,
    query,
    terms,
    vector,
    fields: (query.fields ?? searchable).filter(f => searchable.includes(f)),
    known: new Set(['id', ...searchable, ...facets, ...sortable, ...filterable]),
    from: `${table(index.table)} t`,
    keywordBuilder: KEYWORD_BUILDERS[strategy as keyof typeof KEYWORD_BUILDERS] ?? fts,
  }
}

/** The condition of the filter of the query. */
const filterConditions = ({ query, known }: Plan, params: Params) =>
  query.filter ? [filterSql(query.filter, known, params)] : []

/** The keyword parts of one statement, or null for a query with no word. */
function keywordOf(plan: Plan, params: Params): Keyword | null {
  const { query, terms, fields, index } = plan
  if (terms.length === 0) return null
  return plan.keywordBuilder({ index, fields, terms, typo: query.typo ?? true, params })
}

const where = (conditions: string[]) =>
  conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''

/**
 * The conditions of a count statement. A hybrid query ranks the whole filtered set. Its
 * statement has no keyword part, so it gets no parameter of one: Postgres refuses a parameter
 * that the text does not use.
 */
function countConditions(plan: Plan, params: Params): string[] {
  const conditions = filterConditions(plan, params)
  const keyword = plan.vector ? null : keywordOf(plan, params)
  return keyword ? [...conditions, keyword.match] : conditions
}

const orderBy = (query: SearchQuery, score: string) => {
  if (query.sort?.length) {
    const sorts = query.sort.map(
      s => `t.${ident(s.field)} ${s.direction === 'desc' ? 'DESC' : 'ASC'}`,
    )
    return [...sorts, 't.id'].join(', ')
  }
  return score ? `${score} DESC, t.id` : 't.id'
}

/** The columns that the document leaves out: the vector is large, and the tsvector is stored. */
function documentSql(index: PostgresIndex): string {
  const hidden = [index.schema.vector, index.tsvector].filter((name): name is string => !!name)
  return `to_jsonb(t)${hidden.map(name => ` - '${name.replace(/'/g, "''")}'`).join('')}`
}

function headlinesOf(keyword: Keyword | null, highlight: string[], params: Params): string[] {
  if (!keyword) return []
  return highlight.map(
    f =>
      `ts_headline(${keyword.config()}, coalesce(t.${ident(f)}::text, ''), ${keyword.tsquery()}, ${params.p(`StartSel=${START}, StopSel=${STOP}, HighlightAll=true`)}) AS ${ident(`_h_${f}`)}`,
  )
}

/** The input of a page statement. */
interface PageInput {
  plan: Plan
  conditions: string[]
  headlines: string[]
  params: Params
}

/** Hybrid: reciprocal rank fusion of the keyword list and the vector list (ADR 0003). */
function hybridSql(input: PageInput, vector: number[], keyword: Keyword): string {
  const { plan, conditions, headlines, params } = input
  const { query, from } = plan
  const perPage = query.perPage ?? 20
  const page = query.page ?? 1
  const ratio = query.semantic?.ratio ?? 0.5
  const vectorColumn = `t.${ident(plan.index.schema.vector as string)}`
  const vec = `${vectorColumn} <=> ${params.p(JSON.stringify(vector))}::vector`
  const filter = conditions.length ? `AND ${conditions.join(' AND ')}` : ''
  return `WITH kw AS (
        SELECT t.id, row_number() OVER (ORDER BY ${keyword.score()} DESC, t.id) AS r
          FROM ${from} WHERE ${keyword.match} ${filter}
          ORDER BY r LIMIT ${RRF_DEPTH}
      ), vec AS (
        SELECT t.id, row_number() OVER (ORDER BY ${vec}, t.id) AS r
          FROM ${from} ${where(conditions)}
          ORDER BY r LIMIT ${RRF_DEPTH}
      ), fused AS (
        SELECT id, sum(w / (${RRF_K} + r)) AS score FROM (
          SELECT id, r, ${params.p(1 - ratio)}::float8 AS w FROM kw
          UNION ALL SELECT id, r, ${params.p(ratio)}::float8 AS w FROM vec
        ) u GROUP BY id
      )
      SELECT ${documentSql(plan.index)} AS doc, f.score AS score, count(*) OVER () AS total ${headlines.map(h => `, ${h}`).join('')}
        FROM fused f JOIN ${from} ON t.id = f.id
       ORDER BY ${query.sort?.length ? orderBy(query, '') : 'f.score DESC, t.id'}
       LIMIT ${params.p(perPage)} OFFSET ${params.p((page - 1) * perPage)}`
}

/** A keyword, vector or plain statement of one page. */
function plainSql(input: PageInput, keyword: Keyword | null): string {
  const { plan, headlines, params } = input
  const { query, from, vector } = plan
  const perPage = query.perPage ?? 20
  const page = query.page ?? 1
  const all = [...input.conditions]
  let score = ''
  if (keyword) {
    all.push(keyword.match)
    score = keyword.score()
  } else if (vector) {
    const column = `t.${ident(plan.index.schema.vector as string)}`
    score = `(1 - (${column} <=> ${params.p(JSON.stringify(vector))}::vector))`
  }
  return `SELECT ${documentSql(plan.index)} AS doc, ${score || 'NULL::float8'} AS score ${headlines.map(h => `, ${h}`).join('')}
             FROM ${from} ${where(all)}
            ORDER BY ${orderBy(query, score)}
            LIMIT ${params.p(perPage)} OFFSET ${params.p((page - 1) * perPage)}`
}

type Rows = Record<string, unknown>[]

/** The total of the filtered set. */
async function totalOf(plan: Plan, hits: Rows, hybrid: boolean): Promise<number> {
  const page = plan.query.page ?? 1
  if (hybrid) {
    const total = Number(hits[0]?.['total'] ?? (page === 1 ? 0 : NaN))
    if (!Number.isNaN(total)) return total
    // A page after the last one of a hybrid query: count the fused list on page 1.
    const first = await run(plan.pool, plan.index, {
      ...plan.query,
      page: 1,
      perPage: 1,
      facets: [],
    })
    return first.total
  }
  const params = new Params()
  const conditions = countConditions(plan, params)
  const { rows } = await plan.pool.query(
    `SELECT count(*) AS n FROM ${plan.from} ${where(conditions)}`,
    params.values,
  )
  return Number(rows[0]?.['n'] ?? 0)
}

/** The facet counts over the filtered set: one GROUP BY for each facet. */
async function facetsOf(plan: Plan): Promise<SearchResult['facets']> {
  const facetCounts: SearchResult['facets'] = {}
  for (const facet of plan.query.facets ?? []) {
    const params = new Params()
    const conditions = countConditions(plan, params)
    const { rows } = await plan.pool.query(
      `SELECT t.${ident(facet)}::text AS value, count(*) AS count FROM ${plan.from} ${where(conditions)}
        GROUP BY 1 ORDER BY 2 DESC, 1`,
      params.values,
    )
    facetCounts[facet] = rows
      .filter(row => row['value'] !== null)
      .map(row => ({ value: String(row['value']), count: Number(row['count']) }))
  }
  return facetCounts
}

function toHit(row: Record<string, unknown>, highlight: string[] | null) {
  const document = row['doc'] as Doc
  const highlights: Record<string, HighlightPart[]> = {}
  for (const f of highlight ?? []) highlights[f] = parts(String(row[`_h_${f}`] ?? ''))
  return {
    id: String(document.id),
    document: { ...document, id: String(document.id) },
    score: row['score'] === null ? null : Number(row['score']),
    highlights,
    raw: row,
  }
}

async function run(
  pool: Queryable,
  index: PostgresIndex,
  query: SearchQuery,
): Promise<SearchResult> {
  const started = Date.now()
  const plan = makePlan(pool, index, query)
  const { vector } = plan

  // 1. The hits of the page.
  const params = new Params()
  const conditions = filterConditions(plan, params)
  const keyword = keywordOf(plan, params)
  const highlight = query.highlight === false ? [] : (query.highlight ?? plan.fields)
  const input = { plan, conditions, headlines: headlinesOf(keyword, highlight, params), params }
  const sql = vector && keyword ? hybridSql(input, vector, keyword) : plainSql(input, keyword)
  const hits = await pool.query(sql, params.values)

  // 2. The total of the filtered set, then 3. the facet counts.
  const total = await totalOf(plan, hits.rows, !!(vector && keyword))
  const facets = await facetsOf(plan)

  return {
    hits: hits.rows.map(row => toHit(row, keyword ? highlight : null)),
    total,
    totalExact: true,
    page: query.page ?? 1,
    perPage: query.perPage ?? 20,
    facets,
    tookMs: Date.now() - started,
    raw: { rows: hits.rows },
  }
}
