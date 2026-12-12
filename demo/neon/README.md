# The demo backend

The marketing page of Scribe calls this backend (ADR 0014). It runs on a free Neon project:

- **Postgres:** 212 public-domain books from the Project Gutenberg catalog
  ([Gutendex](https://gutendex.com)), with `all-MiniLM-L6-v2` vectors (384 dimensions) of the
  title, the author and the summary. The page computes the vector of a query with the same
  model in the browser, so no paid embedder is necessary.
- **A Neon Function** (`src/`): `@scribe-ts/server` on Hono. It has the shelf commands (with the
  command log, undo and history), the search endpoint with two indexes (`books`: Neon BM25 and
  vector, mixed with RRF; `books-fts`: full-text search), CORS for the page, and a limit on
  writes.
- **The Data API:** the `postgrest` adapter calls `scribe_search` with a short anonymous token
  that the Function signs (`/demo/data-api-token`). The Data API checks it with the JWKS of the
  Function (`/.well-known/jwks.json`). The `anonymous` role may read the books and run
  `scribe_search`. It may not read the shelves or the command log.
- **A nightly trigger** calls `POST /demo/reset`, which empties the shelves and the log.

## Commands

```bash
node demo/neon/build.mjs load       # load the database (DATABASE_URL)
node demo/neon/build.mjs function   # dist/index.mjs and dist/function.zip
node demo/neon/smoke.mjs <function URL> [<Data API URL>]
```

The Function needs one environment variable, `DEMO_JWK`: the private ES256 key of the tokens,
as a JWK with a `kid`. Neon gives `DATABASE_URL`. [Till](https://ember-workbench.dev/till/) reads the
env vars (`src/env.ts`) and stops with the names of the keys that are missing or bad.
`till.yml` lists the keys. After you change it, run `npx @till-ts/cli gen` in `demo/neon` to
write `src/till.gen.ts` again.

## Limits

- Each visitor has a random number. The history scope is `visitor:<number>`, so each visitor
  sees only their own undo list. The number is not a secret. A shelf holds only public titles.
- The write limit is in memory, so each instance of the Function has its own count.
- A job run lives in the memory of one instance of the Function.
