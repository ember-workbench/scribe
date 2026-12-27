# Providers

A provider implements `SearchProvider` of `@scribe-ts/core`: a `name`, a `supports` list,
`search()` and `multiSearch()`. Each package `@scribe-ts/<name>` exports the factory
`<name>(options)`. The provider name is also `<name>`, except for `elasticsearch`. Give the
result of the factory to `defineScribe`.

```ts
import { defineScribe } from '@scribe-ts/core'
import { typesense } from '@scribe-ts/typesense'

export const scribe = defineScribe({
  books: typesense({ baseUrl: 'https://search.example.com', apiKey: searchKey }),
})
```

## The shared options

Each adapter except `local` calls the REST API of its service with `fetch`, not with an SDK.
The provider tables below do not repeat the `fetch` and `embed` rows.

| Option    | Adapters                                                           | Meaning                                                                                                                                |
| --------- | ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| `fetch`   | All except `local`                                                 | A replacement for the global `fetch`. A test gives a recorded response in it.                                                          |
| `baseUrl` | `typesense`, `meilisearch`, `algolia`, `elasticsearch`, `pinecone` | The service URL, or the URL of a proxy on your server. With a proxy, the browser needs no key.                                         |
| `apiKey`  | `typesense`, `meilisearch`, `algolia`                              | A key, or a function that gives a [scoped key](../servers/protocol.md) from your server. The adapter calls it for each request.        |
| `embed`   | `typesense`, `meilisearch`, `elasticsearch`, `local`, `pinecone`   | `(text) => Promise<number[]>`. It gives the vector of a semantic query that has no `semantic.vector`. Scribe ships no embedding model. |

## The declared features

`supports` lists the features that the adapter declares. A query that needs a feature that the
adapter does not declare gets a `SearchError` of the kind `unsupported`.

| Provider           | text | facets | highlight | typo | sort          | filters | vector | hybrid |
| ------------------ | ---- | ------ | --------- | ---- | ------------- | ------- | ------ | ------ |
| `typesense`        | yes  | yes    | yes       | yes  | yes           | yes     | yes    | yes    |
| `meilisearch`      | yes  | yes    | yes       | no   | yes           | yes     | yes    | yes    |
| `algolia`          | yes  | yes    | yes       | yes  | with replicas | no      | no     | no     |
| `elasticsearch`    | yes  | yes    | yes       | yes  | yes           | yes     | yes    | yes    |
| `postgres`         | yes  | yes    | yes       | yes  | yes           | yes     | option | option |
| `postgrest`        | yes  | yes    | yes       | yes  | yes           | yes     | no     | no     |
| `local` Orama      | yes  | yes    | yes       | yes  | yes           | yes     | yes    | yes    |
| `local` MiniSearch | yes  | yes    | yes       | yes  | yes           | yes     | no     | no     |
| `pinecone`         | no   | no     | no        | no   | no            | yes     | yes    | no     |

`algolia` declares no `filters`. Its adapter translates a filter to the Algolia `filters`
syntax, but Algolia refuses some filter trees. For example, it refuses an OR of a facet filter
and a numeric filter.

## Empty filters

An empty group and an empty list have one meaning in every provider:

| Filter                            | What it matches |
| --------------------------------- | --------------- |
| `{ or: [] }`                      | Nothing         |
| `{ field, op: 'in', value: [] }`  | Nothing         |
| `{ and: [] }`                     | Each document   |
| `{ field, op: 'nin', value: [] }` | Each document   |

This is also so inside another group, and `not` turns the answer round. For a filter that matches
nothing, `typesense`, `meilisearch`, `algolia` and `pinecone` give a result with no hits and send no
request. The `raw` of that result is `null`.

No document has an infinite number, because JSON has none. In `elasticsearch`, `pinecone` and `local`,
`gt Infinity` and `lt -Infinity` match nothing, and `lt Infinity` and `gt -Infinity` match each document that
has the field. In Postgres, `gt Infinity` and `lt -Infinity` also match nothing. `typesense`, `meilisearch` and
`algolia` send the number as text, and the engine can refuse it.

`undefined` and `null` are not values. `typesense`, `meilisearch`, `algolia`, `elasticsearch`,
`pinecone` and `local` refuse a filter with one of them: the `SearchError` has the kind `bad-query`. In
Postgres, a comparison with null matches nothing, but `neq` matches the documents that have a value. This is
also so for a null in the list of `in` and `nin`: `in` finds only the other values, and `nin` finds nothing.

## Typesense

| Option        | Meaning                                                                 |
| ------------- | ----------------------------------------------------------------------- |
| `baseUrl`     | The Typesense URL, or the URL of a proxy. Required.                     |
| `apiKey`      | A search key, or a function that gives a scoped key.                    |
| `queryBy`     | The fields to search for each collection. `query.fields` replaces them. |
| `vectorField` | The `float[]` field with the vectors. The default is `embedding`.       |
| `alpha`       | The weight of the vector rank in a hybrid search. The default is `0.3`. |

The query `{ typo: false }` sets `num_typos` to 0. A query with `semantic` and typed words is a
hybrid search. `semantic.ratio` replaces `alpha`.

## Meilisearch

| Option          | Meaning                                                                 |
| --------------- | ----------------------------------------------------------------------- |
| `baseUrl`       | The Meilisearch URL, or the URL of a proxy. Required.                   |
| `apiKey`        | A search key or a tenant token, or a function that gives one.           |
| `embedder`      | The name of the embedder for vector search. The default is `default`.   |
| `semanticRatio` | The weight of semantic search in a hybrid search. The default is `0.5`. |

Meilisearch sets typo tolerance for each index, not for each search. So the query
`{ typo: false }` gets `unsupported`.

## Algolia

| Option     | Meaning                                                                         |
| ---------- | ------------------------------------------------------------------------------- |
| `appId`    | The application ID. The default `baseUrl` is `https://{appId}-dsn.algolia.net`. |
| `apiKey`   | A search key or a secured key, or a function that gives one.                    |
| `baseUrl`  | The Algolia host, or the URL of a proxy.                                        |
| `replicas` | The replica index of each sort, for each index. See below.                      |

Algolia sorts with replica indexes. The adapter declares `sort` only when you give `replicas`.
The key of a sort is `'<field>:<asc|desc>'`. A query with another sort gets `unsupported`.

```ts
algolia({
  appId: 'APP_ID',
  apiKey: searchKey,
  replicas: { books: { 'year:desc': 'books_year_desc' } },
})
```

## Elasticsearch and OpenSearch

The provider name is the `flavor`: `elasticsearch` or `opensearch`.

| Option          | Meaning                                                                           |
| --------------- | --------------------------------------------------------------------------------- |
| `baseUrl`       | The URL of a proxy on your server. Required.                                      |
| `flavor`        | `elasticsearch` (the default) or `opensearch`. `opensearch` sends the k-NN query. |
| `fields`        | The fields to search for each index. `query.fields` replaces them.                |
| `keywordFields` | The keyword field of a text field, for example `{ author: 'author.keyword' }`.    |
| `vectorField`   | The vector field. The default is `embedding`.                                     |
| `semanticRatio` | The weight of the vector score in a hybrid search. The default is `0.5`.          |

Elasticsearch has no safe browser key, so the adapter sends no key. The proxy must add the
credentials.

## Postgres

The adapter calls `POST /search-results` of a Scribe server. The server runs the SQL. See
[Postgres search](postgres.md) for the strategies.

| Option     | Meaning                                                                  |
| ---------- | ------------------------------------------------------------------------ |
| `url`      | The mount path of the Scribe routes, for example `/scribe`. Required.    |
| `headers`  | Extra headers, for example a CSRF token.                                 |
| `supports` | The features of the indexes on the server. The default is the `fts` set. |

Add `vector` and `hybrid` to `supports` when the server index uses the `vector` or `hybrid`
strategy. The adapter has no `embed` option, so give `semantic.vector` in the query.

## PostgREST

The adapter calls the SQL function `scribe_search` through PostgREST, for example the Neon Data
API or Supabase. See [Postgres search](postgres.md) for the migration.

| Option     | Meaning                                                                  |
| ---------- | ------------------------------------------------------------------------ |
| `url`      | The PostgREST root, for example `https://<project>.supabase.co/rest/v1`. |
| `headers`  | For example `apikey` and `Authorization: Bearer <jwt>`.                  |
| `schema`   | The schema of the function. The adapter sends it as `Content-Profile`.   |
| `function` | The name of the function. The default is `scribe_search`.                |

## Local

See [the in-browser index](in-browser-index.md). The provider indexes the documents at the
first search.

| Option    | Meaning                                                  |
| --------- | -------------------------------------------------------- |
| `engine`  | `orama` or `minisearch`. Required.                       |
| `indexes` | The indexes by name. Each has a `schema` and the `docs`. |

## Pinecone

| Option       | Meaning                                                                         |
| ------------ | ------------------------------------------------------------------------------- |
| `baseUrl`    | The URL of a proxy. The adapter sends `POST {baseUrl}/{index}/query`. Required. |
| `embed`      | Gives the vector of the typed words.                                            |
| `apiVersion` | The `X-Pinecone-Api-Version` header. The default is `2026-07`.                  |

Without `embed`, a query needs `semantic.vector`. Hits have no highlights. `total` is the
number of matches that Pinecone returned, and `totalExact` is `false`. Pinecone has no offset,
so page `n` asks for `n` pages of matches.
