import { describe, expect, it } from 'vitest'
import { SearchError, type Doc, type Filter } from '@scribe-ts/core'
import { local, matches, type LocalEngine } from '../src/index.ts'

// The conformance suite runs the full books data set. These tests need only a few books.
interface Book {
  id: string
  title: string
  author: string
  genre: string
  year: number
  embedding: number[]
}
const BOOKS: Book[] = [
  {
    id: '1',
    title: 'Dune',
    author: 'Frank Herbert',
    genre: 'science-fiction',
    year: 1965,
    embedding: [1, 0, 0],
  },
  {
    id: '2',
    title: 'Neuromancer',
    author: 'William Gibson',
    genre: 'science-fiction',
    year: 1984,
    embedding: [0, 1, 0],
  },
  {
    id: '3',
    title: 'The Hobbit',
    author: 'J. R. R. Tolkien',
    genre: 'fantasy',
    year: 1937,
    embedding: [0, 0, 1],
  },
  {
    id: '4',
    title: 'Emma',
    author: 'Jane Austen',
    genre: 'classic',
    year: 1815,
    embedding: [1, 1, 0],
  },
  {
    id: '5',
    title: 'Persuasion',
    author: 'Jane Austen',
    genre: 'classic',
    year: 1817,
    embedding: [1, 0, 1],
  },
  {
    id: '6',
    title: 'The Moonstone',
    author: 'Wilkie Collins',
    genre: 'mystery',
    year: 1868,
    embedding: [0, 1, 1],
  },
]
const BOOKS_SCHEMA = { searchable: ['title', 'author'], vector: 'embedding' }
const NEUROMANCER = [0.1, 0.9, 0]
const embedText = async (text: string) => (/neuromancer/i.test(text) ? NEUROMANCER : [1, 1, 1])

const make = (engine: LocalEngine, embed?: (text: string) => Promise<number[]>) =>
  local({ engine, indexes: { books: { schema: BOOKS_SCHEMA, docs: BOOKS } }, embed })

const ids = (hits: { id: string }[]) => hits.map(hit => hit.id)
const sorted = (values: string[]) => [...values].sort((a, b) => Number(a) - Number(b))

describe('local', () => {
  it('says which features each engine has', () => {
    expect(make('orama').supports).toContain('hybrid')
    expect(make('minisearch').supports).not.toContain('vector')
    expect(make('minisearch').supports).toContain('typo')
  })

  it('refuses an unknown engine', () => {
    expect(() => make('lucene' as LocalEngine)).toThrow(TypeError)
  })

  for (const engine of ['orama', 'minisearch'] as const) {
    describe(engine, () => {
      it('filters with neq and nin', async () => {
        const provider = make(engine)
        const neq = await provider.search('books', {
          q: '',
          filter: { field: 'genre', op: 'neq', value: 'classic' },
          perPage: 100,
        })
        expect(sorted(ids(neq.hits))).toEqual(
          sorted(BOOKS.filter(b => b.genre !== 'classic').map(b => b.id)),
        )
        const nin = await provider.search('books', {
          q: '',
          filter: { field: 'genre', op: 'nin', value: ['classic', 'fantasy'] },
          perPage: 100,
        })
        expect(sorted(ids(nin.hits))).toEqual(
          sorted(BOOKS.filter(b => !['classic', 'fantasy'].includes(b.genre)).map(b => b.id)),
        )
      })

      it('sorts by more than one field', async () => {
        const result = await make(engine).search('books', {
          q: '',
          sort: [
            { field: 'genre', direction: 'asc' },
            { field: 'year', direction: 'desc' },
          ],
          perPage: 100,
        })
        const expected = [...BOOKS]
          .sort((a, b) => a.genre.localeCompare(b.genre) || b.year - a.year)
          .map(b => b.id)
        expect(ids(result.hits)).toEqual(expected)
      })

      it('counts every facet value, not only the first ten', async () => {
        const result = await make(engine).search('books', { q: '', facets: ['author'] })
        expect(result.facets['author']?.reduce((sum, v) => sum + v.count, 0)).toBe(BOOKS.length)
      })

      it('stops when the signal aborts', async () => {
        const controller = new AbortController()
        controller.abort()
        await expect(
          make(engine).search('books', { q: 'Dune', signal: controller.signal }),
        ).rejects.toThrow()
      })

      it('cuts the page, and takes a page and a page size of at least 1', async () => {
        const search = (page?: number, perPage?: number) =>
          make(engine).search('books', {
            q: '',
            sort: [{ field: 'year', direction: 'asc' }],
            ...(page === undefined ? {} : { page }),
            ...(perPage === undefined ? {} : { perPage }),
          })
        const second = await search(2, 4)
        expect(ids(second.hits)).toEqual(['1', '2'])
        expect([second.page, second.perPage, second.total]).toEqual([2, 4, 6])
        const least = await search(0, 0)
        expect(ids(least.hits)).toEqual(['4'])
        expect([least.page, least.perPage]).toEqual([1, 1])
        const plain = await search()
        expect([plain.page, plain.perPage, plain.hits.length]).toEqual([1, 20, 6])
      })

      it('highlights the fields of the query, else the searched fields', async () => {
        const [all, own, searched] = await make(engine).multiSearch([
          { index: 'books', query: { q: 'Emma' } },
          { index: 'books', query: { q: 'Emma', highlight: ['author', 'year'] } },
          { index: 'books', query: { q: 'Emma', fields: ['title'] } },
        ])
        expect(all?.hits[0]?.highlights).toEqual({
          title: [{ text: 'Emma', match: true }],
          author: [{ text: 'Jane Austen', match: false }],
        })
        expect(Object.keys(own?.hits[0]?.highlights ?? {})).toEqual(['author'])
        expect(Object.keys(searched?.hits[0]?.highlights ?? {})).toEqual(['title'])
      })

      it('turns highlights off with highlight: false', async () => {
        const result = await make(engine).search('books', { q: 'Dune', highlight: false })
        expect(result.hits[0]?.highlights).toEqual({})
      })
    })
  }

  it('calls embed for a vector search with no vector (orama)', async () => {
    const provider = make('orama', embedText)
    const result = await provider.search('books', { q: 'Neuromancer William Gibson', semantic: {} })
    expect(result.hits[0]?.id).toBe('2')
  })

  it('does not change the documents of the host (orama)', async () => {
    const docs = BOOKS.map(book => ({ ...book }))
    const provider = local({ engine: 'orama', indexes: { books: { schema: BOOKS_SCHEMA, docs } } })
    const result = await provider.search<Book>('books', {
      q: '',
      semantic: { vector: [1, 0, 0] },
    })
    expect(docs[0]?.embedding).toEqual(BOOKS[0]?.embedding)
    expect(result.hits[0]?.document.embedding).toHaveLength(3)
  })

  it('runs a hybrid search (orama)', async () => {
    const result = await make('orama').search('books', {
      q: 'Neuromancer',
      semantic: { vector: NEUROMANCER },
    })
    expect(result.hits[0]?.id).toBe('2')
  })

  it('throws an unsupported SearchError for a vector search on minisearch', async () => {
    const error = await make('minisearch')
      .search('books', { q: '', semantic: { vector: [1, 0, 0] } })
      .catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(SearchError)
    expect((error as SearchError).kind).toBe('unsupported')
  })
})

describe('local, documents that are not complete', () => {
  /** A provider with one index. `vector` is the vector field. */
  const over = (engine: LocalEngine, docs: object[]) =>
    local({
      engine,
      indexes: { b: { schema: { searchable: ['title'], vector: 'v' }, docs: docs as Doc[] } },
    })

  for (const engine of ['orama', 'minisearch'] as const) {
    it(`reads a searchable field that is null, a number or a list (${engine})`, async () => {
      const docs = [
        { id: '1', title: null },
        { id: '2', title: 1984 },
        { id: '3', title: ['dune', 'messiah'] },
        { id: '4' },
      ]
      const provider = over(engine, docs)
      expect(ids((await provider.search('b', { q: '1984', typo: false })).hits)).toEqual(['2'])
      const list = await provider.search('b', { q: 'messiah' })
      expect(ids(list.hits)).toEqual(['3'])
      expect(list.hits[0]?.document).toBe(docs[2])
    })

    it(`gives all documents for a query with no word (${engine})`, async () => {
      const result = await over(engine, [
        { id: '1', title: 'a' },
        { id: '2', title: 'b' },
      ]).search('b', { q: '?!' })
      expect(sorted(ids(result.hits))).toEqual(['1', '2'])
    })
  }

  it('finds the vectors when the first document has none, or a document has null (orama)', async () => {
    const provider = over('orama', [
      { id: '1', title: 'a' },
      { id: '2', title: 'b', v: null },
      { id: '3', title: 'c', v: [1, 0] },
    ])
    const result = await provider.search('b', { q: '', semantic: { vector: [1, 0] } })
    expect(ids(result.hits)).toEqual(['3'])
  })

  it('gives not-found for the name of a property of each object', async () => {
    for (const name of ['nope', 'constructor', '__proto__'])
      await expect(over('minisearch', []).search(name, { q: '' })).rejects.toMatchObject({
        kind: 'not-found',
        status: 404,
      })
  })
})

describe('matches', () => {
  const doc = { id: 'a', year: 1984, genre: 'classic' } as Doc
  const check = (filter: Filter) => matches(doc, filter)

  it('tests each operator', () => {
    expect(check({ field: 'genre', op: 'eq', value: 'classic' })).toBe(true)
    expect(check({ field: 'genre', op: 'neq', value: 'classic' })).toBe(false)
    expect(check({ field: 'genre', op: 'in', value: ['classic', 'x'] })).toBe(true)
    expect(check({ field: 'genre', op: 'nin', value: ['classic'] })).toBe(false)
    expect(check({ field: 'year', op: 'lt', value: 1984 })).toBe(false)
    expect(check({ field: 'year', op: 'lte', value: 1984 })).toBe(true)
    expect(check({ field: 'year', op: 'gt', value: 1984 })).toBe(false)
    expect(check({ field: 'year', op: 'gte', value: 1984 })).toBe(true)
    expect(check({ field: 'year', op: 'gt', value: 1983 })).toBe(true)
  })

  it('joins filters with and, or and not', () => {
    const yes: Filter = { field: 'genre', op: 'eq', value: 'classic' }
    const no: Filter = { field: 'genre', op: 'eq', value: 'x' }
    expect(check({ and: [yes, no] })).toBe(false)
    expect(check({ or: [yes, no] })).toBe(true)
    expect(check({ not: yes })).toBe(false)
  })

  it('tests each item of a list, as the facet counts do', () => {
    const list = { id: 'a', tags: ['x', 'y'], years: [1900, 2000] } as Doc
    expect(matches(list, { field: 'tags', op: 'eq', value: 'x' })).toBe(true)
    expect(matches(list, { field: 'tags', op: 'neq', value: 'x' })).toBe(false)
    expect(matches(list, { field: 'tags', op: 'neq', value: 'z' })).toBe(true)
    expect(matches(list, { field: 'tags', op: 'in', value: ['y', 'z'] })).toBe(true)
    expect(matches(list, { field: 'tags', op: 'in', value: ['z'] })).toBe(false)
    expect(matches(list, { field: 'tags', op: 'nin', value: ['y', 'z'] })).toBe(false)
    expect(matches(list, { field: 'tags', op: 'nin', value: ['z'] })).toBe(true)
    expect(matches(list, { field: 'years', op: 'gt', value: 1950 })).toBe(true)
    expect(matches(list, { field: 'years', op: 'gt', value: 2000 })).toBe(false)
  })

  it('gives false for a range on a field with no value', () => {
    for (const op of ['lt', 'lte', 'gt', 'gte'] as const) {
      expect(check({ field: 'pages', op, value: 100 })).toBe(false)
      expect(matches({ id: 'a', pages: null } as Doc, { field: 'pages', op, value: 100 })).toBe(
        false,
      )
    }
    expect(check({ field: 'pages', op: 'neq', value: 100 })).toBe(true)
    expect(check({ field: 'pages', op: 'nin', value: [100] })).toBe(true)
  })
})
