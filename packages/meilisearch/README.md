# @scribe-ts/meilisearch

The Meilisearch adapter for Scribe. It calls the Meilisearch REST API with `fetch`. It does not
use the Meilisearch SDK.

Part of [Scribe](https://ember-workbench.dev/scribe/). Not released yet.

```ts
import { defineScribe } from '@scribe-ts/core'
import { meilisearch } from '@scribe-ts/meilisearch'

export const scribe = defineScribe({
  books: meilisearch({
    baseUrl: 'https://search.example.com',
    apiKey: () => fetchTenantToken(), // A tenant token from the server (ADR 0002).
  }),
})
```

## Options

| Option          | Description                                                                    |
| --------------- | ------------------------------------------------------------------------------ |
| `baseUrl`       | The Meilisearch URL, or the URL of a proxy on your server.                     |
| `apiKey`        | A search key or a tenant token, or a function that gives one. Not for a proxy. |
| `embedder`      | The embedder for vector and hybrid search. The default is `default`.           |
| `embed`         | Gives a vector for a semantic query that has no `semantic.vector`.             |
| `semanticRatio` | The weight of semantic search in a hybrid search. The default is 0.5.          |
| `fetch`         | The `fetch` function. The tests give one that replays recorded answers.        |

## Features

`text`, `facets`, `highlight`, `sort`, `filters`, `vector` and `hybrid`.

- No `typo`. Typo tolerance is an index setting of Meilisearch (`typoTolerance`), so one search
  cannot turn it off. A query with `typo: false` gets an `unsupported` error.
- `search()` sends `POST /indexes/{index}/search`. `multiSearch()` sends `POST /multi-search`.
- The adapter sends `page` and `hitsPerPage`, so `total` is exact.
- A vector search with no typed words sends `semanticRatio: 1`. A search with typed words and a
  vector is a hybrid search, and `semantic.ratio` is its `semanticRatio`.
- For vectors, configure a `userProvided` embedder, and give each document its vector in
  `_vectors`.
- `hit.score` is `_rankingScore`, from 0 to 1.

## Tests

The unit tests replay answers that `pnpm conformance` recorded from Meilisearch in Docker
(`docker/`). To record them again, start the engines and run:

```bash
SCRIBE_RECORD=1 MEILISEARCH_URL=http://localhost:17700 pnpm conformance
npx prettier --write packages/meilisearch/tests/fixtures
```
