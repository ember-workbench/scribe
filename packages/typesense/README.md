# @scribe-ts/typesense

The Typesense adapter for Scribe. It calls the Typesense REST API with `fetch`. It does not use
the Typesense SDK.

Part of [Scribe](https://ember-workbench.dev/scribe/). Not released yet.

```ts
import { defineScribe } from '@scribe-ts/core'
import { typesense } from '@scribe-ts/typesense'

export const scribe = defineScribe({
  books: typesense({
    baseUrl: 'https://search.example.com',
    apiKey: () => fetchScopedKey(), // A scoped key from the server (ADR 0002).
    queryBy: { books: ['title', 'author'] },
  }),
})
```

## Options

| Option        | Description                                                                      |
| ------------- | -------------------------------------------------------------------------------- |
| `baseUrl`     | The Typesense URL, or the URL of a proxy on your server.                         |
| `apiKey`      | A search key, or a function that gives a key. Do not set it for a proxy.         |
| `queryBy`     | The fields to search, for each collection. Typesense needs them for typed words. |
| `vectorField` | The `float[]` field for vector and hybrid search. The default is `embedding`.    |
| `embed`       | Gives a vector for a semantic query that has no `semantic.vector`.               |
| `alpha`       | The weight of the vector rank in a hybrid search. The default is 0.3.            |
| `fetch`       | The `fetch` function. The tests give one that replays recorded answers.          |

## Features

`text`, `facets`, `highlight`, `typo`, `sort`, `filters`, `vector` and `hybrid`.

- Each search goes to `POST /multi_search`, so a long vector is in the body, not in the URL.
- A query with typed words and a vector is a hybrid search of Typesense. `semantic.ratio` is
  the `alpha` of the vector rank.
- `typo: false` sends `num_typos: 0`.
- `filter_by` cannot negate a group. The adapter moves each `not` down to the fields.
- A text value in a filter cannot have a backtick, because the adapter quotes the text with
  backticks. The search rejects with a `bad-query` error.
- The adapter does not get the vector field back (`exclude_fields`).
- `hit.score` is `vector_distance` for a vector search (lower is nearer), and `text_match` for
  the other searches.

## Tests

The unit tests replay answers that `pnpm conformance` recorded from Typesense in Docker
(`docker/`). To record them again, start the engines and run:

```bash
SCRIBE_RECORD=1 TYPESENSE_URL=http://localhost:18108 pnpm conformance
npx prettier --write packages/typesense/tests/fixtures
```
