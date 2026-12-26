# @scribe-ts/postgrest

The PostgREST adapter of Scribe (Neon Data API, Supabase, PostgREST). It calls the RPC function
`scribe_search` (`POST /rpc/scribe_search`), and the package ships that function.

## Set up the database

1. Run `migrations/0001_scribe_search.sql` (or `SEARCH_MIGRATION`). It needs `pg_trgm`.
2. Add one row for each index:

   ```sql
   INSERT INTO scribe_search_indexes (name, table_name, searchable, facets, sortable)
   VALUES ('books', 'books', '{title,author}', '{genre,author}', '{year,pages}');
   ```

3. Give the PostgREST role `EXECUTE` on `scribe_search` and `SELECT` on the table. The function
   is `SECURITY INVOKER`, so the row level security of the table applies to each user.

## Use it

```ts
import { postgrest } from '@scribe-ts/postgrest'

export const scribe = defineScribe({
  books: postgrest({
    url: 'https://<project>.supabase.co/rest/v1',
    headers: { apikey: ANON_KEY, Authorization: `Bearer ${userJwt}` },
  }),
})
```

The strategy is `fts` (tsvector, `ts_rank_cd`, pg_trgm for typos): text, facets, highlights,
typo tolerance, sort, filters and pages. Vector search is not in this function. An error with
the SQLSTATE `PT404` or `PT422` gives HTTP 404 or 422 through PostgREST.

Part of [Scribe](https://ember-workbench.dev/scribe/). Not released yet.
