// The keyword part of a Postgres search (ADR 0003): `fts`, `bm25-paradedb` and `bm25-lakebase`.
// The documentation links are at the top of `postgres.ts`.
import { SearchError } from '@scribe-ts/core'
import type { PostgresIndex } from './postgres'

const NAME = 'postgres'
/** pg_trgm `word_similarity` from this value is a typo match. It is the pg_trgm default. */
const TYPO_SIMILARITY = 0.6

/** Quotes an identifier. The names come from the index config, not from the client. */
export const ident = (name: string) => `"${name.replace(/"/g, '""')}"`
export const table = (name: string) => name.split('.').map(ident).join('.')

/** The words as one tsquery: all words, the last one as a prefix. */
const prefixed = (terms: string[]) =>
  terms.map((term, i) => (i === terms.length - 1 ? `${term}:*` : term)).join(' & ')

/** Collects the parameters of one statement. `p(value)` gives its placeholder. */
export class Params {
  readonly values: unknown[] = []
  p = (value: unknown) => {
    this.values.push(value)
    return `$${this.values.length}`
  }
}

/** The SQL parts of a keyword query on one statement. */
export interface Keyword {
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
export interface KeywordInput {
  index: PostgresIndex
  fields: string[]
  terms: string[]
  typo: boolean
  params: Params
}

export const WEIGHTS = ['A', 'B', 'C', 'D']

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

/** The keyword builder of a keyword strategy. */
export const KEYWORD_BUILDERS = {
  fts,
  'bm25-paradedb': bm25,
  'bm25-lakebase': lakebase,
} as const
