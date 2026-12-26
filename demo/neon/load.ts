// Loads the demo database: the schema, the command log, the Data API search function, the books
// and the search indexes. It is safe to run again: each step keeps what exists.
//
//   DATABASE_URL=<the Neon connection string> node demo/neon/load.ts
//
// Provision the Data API first: it makes the `anonymous` role that the grants below need.
import { readFileSync } from 'node:fs'
import pg from 'pg'
import { SEARCH_MIGRATION } from '../../packages/postgrest/src/index.ts'
import { LOG_MIGRATION, tsvectorColumnSql } from '../../packages/server/src/index.ts'
import { loadEnv } from './src/env.ts'

interface Book {
  id: string
  title: string
  author: string
  genre: string
  born: number | null
  downloads: number
  summary: string
  embedding: number[]
}

// Till stops with a clear message if DATABASE_URL is missing or is not a URL.
const { DATABASE_URL } = await loadEnv()
const pool = new pg.Pool({ connectionString: DATABASE_URL })
const books = JSON.parse(
  readFileSync(new URL('data/books.json', import.meta.url), 'utf8'),
) as Book[]

await pool.query(readFileSync(new URL('schema.sql', import.meta.url), 'utf8'))
await pool.query(LOG_MIGRATION)
for (const book of books)
  await pool.query(
    `INSERT INTO books (id, title, author, genre, born, downloads, summary, embedding)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::vector)
     ON CONFLICT (id) DO UPDATE SET title = EXCLUDED.title, author = EXCLUDED.author,
       genre = EXCLUDED.genre, born = EXCLUDED.born, downloads = EXCLUDED.downloads,
       summary = EXCLUDED.summary, embedding = EXCLUDED.embedding`,
    [
      book.id,
      book.title,
      book.author,
      book.genre,
      book.born,
      book.downloads,
      book.summary,
      `[${book.embedding.join(',')}]`,
    ],
  )
await pool.query(tsvectorColumnSql({ table: 'books', fields: ['title', 'author', 'summary'] }))
await pool.query(
  'CREATE INDEX IF NOT EXISTS books_search_bm25 ON books USING lakebase_bm25 (search)',
)
await pool.query(
  'CREATE INDEX IF NOT EXISTS books_embedding_idx ON books USING hnsw (embedding vector_cosine_ops)',
)

// The `postgrest` adapter: POST /rpc/scribe_search through the Neon Data API.
await pool.query(SEARCH_MIGRATION)
await pool.query(
  `INSERT INTO scribe_search_indexes (name, table_name, searchable, facets, sortable)
   VALUES ('books', 'books', '{title,author,summary}', '{genre,author}', '{downloads,born}')
   ON CONFLICT (name) DO UPDATE SET table_name = EXCLUDED.table_name,
     searchable = EXCLUDED.searchable, facets = EXCLUDED.facets, sortable = EXCLUDED.sortable`,
)
// The anonymous role of the Data API may run the search function and read the public book
// catalog that the function reads (it is SECURITY INVOKER). It gets nothing else: not the
// shelves and not the command log.
await pool.query(`
  REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anonymous;
  GRANT USAGE ON SCHEMA public TO anonymous;
  GRANT SELECT ON books, scribe_search_indexes TO anonymous;
  GRANT EXECUTE ON FUNCTION scribe_search(jsonb) TO anonymous;
`)
const { rows } = await pool.query<{ count: string }>('SELECT count(*) FROM books')
console.log(`books: ${rows[0]?.count}`)
await pool.end()
