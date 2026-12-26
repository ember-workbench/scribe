# @scribe-ts/elasticsearch

The Elasticsearch and OpenSearch adapter for Scribe. It calls the REST API with `fetch`. It does
not use a client library.

Part of [Scribe](https://ember-workbench.dev/scribe/). Not released yet.

## Use it through a proxy only

Elasticsearch and OpenSearch have no key that is safe in a browser (ADR 0002). The adapter
sends no key. Set `baseUrl` to a proxy on your server. The proxy adds the credentials, and it
must let through only `POST /{index}/_search` and `POST /_msearch` for the indexes that the
user may read.

```ts
import { defineScribe } from '@scribe-ts/core'
import { elasticsearch } from '@scribe-ts/elasticsearch'

export const scribe = defineScribe({
  books: elasticsearch({
    baseUrl: '/search-proxy',
    flavor: 'opensearch', // Or 'elasticsearch', the default.
    fields: { books: ['title', 'author'] },
    keywordFields: { author: 'author.keyword' },
  }),
})
```

## Options

| Option          | Description                                                                      |
| --------------- | -------------------------------------------------------------------------------- |
| `baseUrl`       | The URL of the proxy.                                                            |
| `flavor`        | `elasticsearch` (the default) or `opensearch`. They have different k-NN queries. |
| `fields`        | The fields to search, for each index. The default is all fields (`*`).           |
| `keywordFields` | The `keyword` field that filters, counts and sorts a `text` field.               |
| `vectorField`   | The `dense_vector` or `knn_vector` field. The default is `embedding`.            |
| `embed`         | Gives a vector for a semantic query that has no `semantic.vector`.               |
| `semanticRatio` | The weight of the vector score in a hybrid search. The default is 0.5.           |
| `fetch`         | The `fetch` function. The tests give one that replays recorded answers.          |

## Features

`text`, `facets`, `highlight`, `typo`, `sort`, `filters`, `vector` and `hybrid`.

- Typed words go to a `bool_prefix` `multi_match`, so the last word matches as a prefix.
  `fuzziness` has no effect on that last word, so a second `multi_match` with
  `fuzziness: AUTO` allows typos. `typo: false` removes the second query. When `typo` is not
  given, typos are on.
- The adapter sends `track_total_hits: true`, so `total` is exact.
- Facets are `terms` aggregations with their default size (10 values).
- Elasticsearch: a vector search sends a top-level `knn`. A hybrid search sends `query` and
  `knn` together, with the boosts `1 - ratio` and `ratio`. Elasticsearch adds the two scores.
- OpenSearch: a vector search sends a `knn` query. A hybrid search sends a `bool` with the
  text query and the `knn` query, with the same boosts. A `knn` filter needs the `lucene` or
  `faiss` engine in the `knn_vector` mapping.
- `multiSearch()` sends NDJSON to `POST /_msearch`. An error in one response throws a
  `SearchError` with the status of that response.

## Tests

The unit tests replay answers that `pnpm conformance` recorded from Elasticsearch and
OpenSearch in Docker (`docker/`). To record them again, start the engines and run:

```bash
SCRIBE_RECORD=1 ELASTICSEARCH_URL=http://localhost:19200 pnpm conformance
SCRIBE_RECORD=1 OPENSEARCH_URL=http://localhost:19201 pnpm conformance
npx prettier --write packages/elasticsearch/tests/fixtures
```
