// Orama: https://docs.orama.com/docs/orama-js/search
// MiniSearch: https://lucaong.github.io/minisearch/classes/MiniSearch.MiniSearch.html
// The in-browser engines are the engine itself, so the adapter uses their own API (ADR 0001).
import {
  create,
  insertMultiple,
  search as oramaSearch,
  type AnyOrama,
  type SearchableType,
} from '@orama/orama'
import MiniSearch from 'minisearch'
import type { Doc, Feature } from '@scribe-ts/core'

/** What the provider asks an engine: the matches of the typed words, the vector, or both. */
export interface MatchQuery {
  q: string
  fields: string[]
  typo: boolean
  /** The query vector, or null for a keyword search. */
  vector: number[] | null
  /** True when the typed words and the vector both rank the hits. */
  hybrid: boolean
}

/** One document that the engine matched, in the order of its rank. */
export interface EngineHit {
  id: string
  score: number
  raw: unknown
  /** True when a word of a field matched the query, for the highlights. */
  marks(word: string): boolean
}

export interface Engine {
  match(query: MatchQuery): Promise<{ hits: EngineHit[]; raw: unknown }>
}

export interface IndexSource {
  schema: { searchable: readonly string[]; vector?: string }
  docs: Doc[]
}

/** The lower-case words of a text. */
export const words = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []

const weights = (fields: string[]) =>
  Object.fromEntries(fields.map((field, rank) => [field, fields.length - rank]))

export const ORAMA_FEATURES: readonly Feature[] = [
  'text',
  'facets',
  'highlight',
  'typo',
  'sort',
  'filters',
  'vector',
  'hybrid',
]

type Fields = Record<string, unknown>

/**
 * The copy of a document that Orama gets. Orama refuses the full index when a text field is not
 * text or a vector is null. So a value that is not text goes in as text, as in MiniSearch, and
 * an empty value stays out.
 */
function oramaDoc(doc: Doc, { searchable, vector }: IndexSource['schema']): Fields {
  const copy: Fields = { ...doc }
  for (const field of searchable) {
    if (copy[field] === undefined || copy[field] === null) delete copy[field]
    else copy[field] = String(copy[field])
  }
  if (vector && !Array.isArray(copy[vector])) delete copy[vector]
  return copy
}

/** The length of the vectors, from the first document that has one. */
function dimensionsOf({ docs, schema: { vector } }: IndexSource): number {
  if (!vector) return 0
  const vectors = docs.map(doc => (doc as unknown as Fields)[vector])
  return vectors.find(Array.isArray)?.length ?? 0
}

export function oramaEngine(source: IndexSource): Engine {
  const vector = source.schema.vector
  const dimensions = dimensionsOf(source)
  const schema: Record<string, SearchableType> = Object.fromEntries(
    source.schema.searchable.map(field => [field, 'string' as const]),
  )
  if (vector && dimensions > 0) schema[vector] = `vector[${dimensions}]`
  const db: AnyOrama = create({ schema })
  // Orama sets the vectors of its stored documents to null in results, so it gets copies.
  const ready = Promise.resolve(
    insertMultiple(db, source.docs.map(doc => oramaDoc(doc, source.schema)) as never[]),
  )
  const limit = source.docs.length

  return {
    async match({ q, fields, typo, vector: value, hybrid }) {
      await ready
      const terms = words(q)
      const tolerance = typo ? 1 : 0
      const text = {
        // A query with no word gives all documents, as an empty query does.
        term: terms.length === 0 ? '' : q,
        properties: fields,
        boost: weights(fields),
        tolerance,
        limit,
      }
      const near = value && vector ? { value, property: vector } : undefined
      // A similarity of 0 keeps each document that points the same way as the query.
      const params = !near
        ? { ...text, threshold: 0 }
        : hybrid
          ? { ...text, mode: 'hybrid' as const, vector: near, similarity: 0 }
          : { mode: 'vector' as const, vector: near, similarity: 0, limit }
      const raw = await oramaSearch(db, params as Parameters<typeof oramaSearch>[1])
      // Orama matches each word as a prefix, and within the tolerance.
      const marks = (word: string) =>
        terms.some(term => word.startsWith(term) || (tolerance > 0 && near1(word, term)))
      return {
        raw,
        hits: raw.hits.map(hit => ({ id: String(hit.id), score: hit.score, raw: hit, marks })),
      }
    },
  }
}

export const MINISEARCH_FEATURES: readonly Feature[] = [
  'text',
  'facets',
  'highlight',
  'typo',
  'sort',
  'filters',
]

export function miniSearchEngine(source: IndexSource): Engine {
  const index = new MiniSearch<Doc>({ fields: [...source.schema.searchable], storeFields: [] })
  index.addAll(source.docs)

  return {
    async match({ q, fields, typo }) {
      const raw = index.search(words(q).length === 0 ? MiniSearch.wildcard : q, {
        fields,
        boost: weights(fields),
        combineWith: 'AND',
        prefix: (_term, i, terms) => i === terms.length - 1,
        // One edit, and only for words of more than three letters (as the fake provider).
        fuzzy: term => (typo && term.length > 3 ? 1 : false),
      })
      return {
        raw,
        hits: raw.map(hit => {
          const matched = new Set(hit.terms)
          return {
            id: String(hit.id),
            score: hit.score,
            raw: hit,
            marks: (word: string) => matched.has(word),
          }
        }),
      }
    },
  }
}

/** True when two words differ by at most one edit. */
function near1(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false
  let i = 0
  while (i < a.length && a[i] === b[i]) i++
  const [x, y] = [a.slice(i + 1), b.slice(i + 1)]
  return x === y || a.slice(i) === y || x === b.slice(i)
}
