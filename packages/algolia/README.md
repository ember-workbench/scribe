# @scribe-ts/algolia

The Algolia adapter for Scribe. It calls the Algolia Search REST API with `fetch`. It does not
use the Algolia client.

Part of [Scribe](https://ember-workbench.dev/scribe/). Not released yet.

```ts
import { defineScribe } from '@scribe-ts/core'
import { algolia } from '@scribe-ts/algolia'

export const scribe = defineScribe({
  books: algolia({
    appId: 'YOUR_APP_ID',
    apiKey: () => fetchSecuredKey(), // A secured key from the server (ADR 0002).
    replicas: { books: { 'year:asc': 'books_year_asc', 'year:desc': 'books_year_desc' } },
  }),
})
```

## Options

| Option     | Description                                                                   |
| ---------- | ----------------------------------------------------------------------------- |
| `appId`    | The application ID. The default host is `https://{appId}-dsn.algolia.net`.    |
| `apiKey`   | A search key or a secured key, or a function that gives one. Not for a proxy. |
| `baseUrl`  | Another Algolia host, or the URL of a proxy on your server.                   |
| `replicas` | For each index, the replica index of each sort (`'<field>:<asc or desc>'`).   |
| `fetch`    | The `fetch` function. The tests give one that replays answers.                |

## Features

`text`, `facets`, `highlight` and `typo`. Also `sort` when you give `replicas`.

- **Sort.** Algolia has no sort parameter. It sorts with replica indexes. A sort with no
  replica in `replicas` gets an `unsupported` error.
- **Filters.** The adapter translates the `filter` tree to the `filters` syntax of Algolia, and
  moves each `not` down to the fields. But Algolia refuses some trees: an OR of a facet filter
  and a numeric filter, an AND inside an OR, and a NOT of a group. The engine then gives a
  `bad-query` error. So the provider does not declare `filters`, and the suite does not run
  its filter, facet and sort cases on Algolia (ADR 0050).
- **No vectors.** Algolia NeuralSearch is an index setting, not a query with a vector. A query
  with `semantic` gets an `unsupported` error.
- `hit.score` is null. Algolia gives no score.

## Tests

Algolia has no Docker image (ADR 0005). The fixtures follow the documented response schema, and
their answers come from the books of the suite. The test file cites the documentation pages.
