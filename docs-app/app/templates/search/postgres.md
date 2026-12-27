# Postgres search

Scribe can search Postgres tables with no search engine. There are two adapters:

| Adapter     | Path                                                                   |
| ----------- | ---------------------------------------------------------------------- |
| `postgres`  | Calls a Scribe server. The server runs the SQL.                        |
| `postgrest` | Calls a SQL function through PostgREST, for example the Neon Data API. |

## The strategies

A strategy is the way that an index ranks its rows. Each index of the Node server has one
strategy.

| Strategy        | How it ranks                                                              | Declared features                                            |
| --------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------ |
| `fts`           | A weighted `tsvector`, `ts_rank_cd`, and `pg_trgm` for typos.             | text, facets, highlight, typo, sort, filters                 |
| `bm25-paradedb` | The BM25 score of a ParadeDB index (`pg_search`).                         | text, facets, highlight, typo, sort, filters                 |
| `bm25-lakebase` | The `fts` match, ranked by a Neon `lakebase_bm25` index.                  | text, facets, highlight, typo, sort, filters                 |
| `vector`        | The cosine distance of a pgvector column.                                 | vector, facets, sort, filters                                |
| `hybrid`        | A keyword strategy and `vector`, mixed with reciprocal rank fusion (RRF). | text, facets, highlight, typo, sort, filters, vector, hybrid |

Only the Node server has all five strategies. Rails, Django, FastAPI and Laravel have `fts`,
`vector` and `hybrid`. The `postgrest` function has `fts` only.

## The fts strategy

Each typed word must match. The last word matches as a prefix. With typo tolerance on, a word of
four letters or more also matches when the `pg_trgm` function `word_similarity` is 0.6 or more.
The default `language`, `simple`, does not reduce words to their stems.

The document of a hit has no vector column and no stored `tsvector` column.

## Add a stored tsvector column

Without a stored column, an `fts` index is slow on a large table. `tsvectorColumnSql` of
`@scribe-ts/server` gives the SQL for a stored column and a GIN index. The first field gets the
weight `A`, the second `B`, and so on, up to `D`.

```ts
import { tsvectorColumnSql } from '@scribe-ts/server'

tsvectorColumnSql({ table: 'books', fields: ['title', 'author'] })
```

The result is this SQL:

```sql
ALTER TABLE "books" ADD COLUMN IF NOT EXISTS "search" tsvector
  GENERATED ALWAYS AS (setweight(to_tsvector('simple'::regconfig, coalesce("title"::text, '')), 'A') || setweight(to_tsvector('simple'::regconfig, coalesce("author"::text, '')), 'B')) STORED;
CREATE INDEX IF NOT EXISTS "books_search_idx" ON "books" USING gin ("search");
```

Run the SQL in a migration. Postgres updates a generated column, so you do not need a trigger.
The function also takes `column` (default `search`) and `language` (default `simple`). Each name
must be a plain lower-case identifier.

Give the column to the index as `tsvector: 'search'`. The index uses it when the query searches
all the searchable fields.

## Configure the Node server

Give `postgresSearch` to the `search` option of `createServer`. The table needs a text column
`id`.

```ts
import pg from 'pg'
import { CommandRegistry, createServer, memoryStore, postgresSearch } from '@scribe-ts/server'

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL })
const schema = {
  searchable: ['title', 'author'],
  facets: ['genre'],
  sortable: ['year'],
  vector: 'embedding',
}

export const server = createServer({
  store: memoryStore(),
  user: request => currentUser(request),
  commands: new CommandRegistry(),
  search: {
    books: {
      provider: postgresSearch({
        pool,
        indexes: {
          books: {
            table: 'books',
            strategy: 'hybrid',
            schema: { ...schema, filterable: ['owner'] },
            tsvector: 'search',
          },
        },
      }),
      schema,
      allowed: user => user !== null,
      filter: user => ({ field: 'owner', op: 'eq', value: user?.id ?? '' }),
    },
  },
})
```

| Key       | Meaning                                                                                                                                                          |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `schema`  | The fields that a client can use. The server refuses a query on any other field.                                                                                 |
| `allowed` | The policy hook. An empty answer gives 403. Here, a request with no user gets no rows.                                                                           |
| `filter`  | Gives a policy filter for the user. The server joins it to the query with `and`. The client cannot remove it. `null` gives no filter, so the user gets all rows. |

A policy filter can use a column that is not in the client schema, for example `owner`. The
Node server answers 422 `invalid-arguments` unless `filterable` of the index `schema` lists
that column. The Django and FastAPI servers have no `filterable` list. There, put the column in
`searchable`, `facets` or `sortable`.

## The options of one Postgres index

| Option      | Meaning                                                                                  |
| ----------- | ---------------------------------------------------------------------------------------- |
| `table`     | The table or view, for example `books` or `public.books`. Required.                      |
| `strategy`  | One of the five strategies. Required.                                                    |
| `schema`    | `searchable`, `facets`, `sortable`, `vector` and `filterable`.                           |
| `keyword`   | The keyword strategy of `hybrid`: `fts` (the default), `bm25-paradedb`, `bm25-lakebase`. |
| `language`  | The text search configuration of `fts`. The default is `simple`.                         |
| `tsvector`  | The name of a stored `tsvector` column.                                                  |
| `bm25Index` | For `bm25-lakebase`: the name of the `lakebase_bm25` index.                              |

## The BM25 strategies

Create the ParadeDB index on the id and on the searchable fields:

```sql
CREATE EXTENSION IF NOT EXISTS pg_search;
CREATE INDEX ON books USING paradedb (id, title, author);
```

Then use `strategy: 'bm25-paradedb'`.

Neon does not have `pg_search`, so on Neon use `bm25-lakebase`. It needs a stored `tsvector`
column and a `lakebase_bm25` index on that column. If you do not give both names, the server
answers `unsupported`.

```sql
CREATE INDEX books_search_bm25 ON books USING lakebase_bm25 (search);
```

```ts
{ table: 'books', strategy: 'bm25-lakebase', schema, tsvector: 'search', bm25Index: 'books_search_bm25' }
```

The Scribe CI tests `bm25-paradedb` in Docker. It tests `bm25-lakebase` only in a live test that
you must enable.

## Vectors and hybrid search

The `vector` strategy needs the `vector` extension and a pgvector column. Your page makes the
query vector and gives it in `semantic.vector`.

The `hybrid` strategy mixes the ranked lists of the keyword search and the vector search with
RRF. Each list has at most 200 rows, and the RRF constant is 60. The vector list has the weight
`semantic.ratio` (default `0.5`), and the keyword list has the weight `1 - ratio`.

## Call the server from the browser

```ts
import { defineScribe } from '@scribe-ts/core'
import { postgres } from '@scribe-ts/postgres'

export const scribe = defineScribe({
  books: postgres({
    url: '/scribe',
    supports: ['text', 'facets', 'highlight', 'typo', 'sort', 'filters', 'vector', 'hybrid'],
  }),
})
```

Make sure that `supports` matches the strategy of the server index. The server gives the error
code `unsupported` when a query needs a feature that the strategy does not have.

## The Data API path

`@scribe-ts/postgrest` needs no Scribe server. It calls the SQL function `scribe_search` through
PostgREST. Neon calls this service the Data API. Supabase has the same service.

1. Run `SEARCH_MIGRATION` (also `migrations/0001_scribe_search.sql` in the package). It needs
   the `pg_trgm` extension.
2. Add one row for each index to the table `scribe_search_indexes`.
3. Give the PostgREST role `EXECUTE` on `scribe_search` and `SELECT` on the table.

```sql
INSERT INTO scribe_search_indexes (name, table_name, searchable, facets, sortable)
VALUES ('books', 'books', '{title,author}', '{genre,author}', '{year,pages}');
```

The function is `SECURITY INVOKER`, so the row level security of the table applies to each
user. Send the JWT of the user in the `headers` option.

```ts
import { defineScribe } from '@scribe-ts/core'
import { postgrest } from '@scribe-ts/postgrest'

export const scribe = defineScribe({
  books: postgrest({
    url: 'https://<project>.supabase.co/rest/v1',
    headers: { apikey: ANON_KEY, Authorization: `Bearer ${userJwt}` },
  }),
})
```

A query with `semantic` gets the error `unsupported`. The `perPage` value is 250 at most. The
SQLSTATE `PT404` or `PT422` becomes the HTTP status 404 or 422.
