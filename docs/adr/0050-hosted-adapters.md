# 0050: Hosted search adapters

## Status

Accepted (2026-12-03, M6, hosted adapters track).

## Context

ADR 0001, 0002, 0004 and 0005 give the frame. Each engine has limits that the search contract
does not show. These decisions record how each adapter maps the contract to its engine.

## Decision

- **Keys.** Each adapter takes `baseUrl`. Typesense, Meilisearch and Algolia also take
  `apiKey`: a string, or a function that gives a scoped key, a tenant token or a secured key.
  With no key, the adapter sends no key header, for a proxy. Elasticsearch, OpenSearch and
  Pinecone take no key.
- **Pinecone path.** The Pinecone adapter sends `POST {baseUrl}/{index}/query`. The proxy finds
  the host of the index, adds the key and gives a 404 for an unknown index. So the not-found
  case of the suite works.
- **Meilisearch has no `typo`.** Typo tolerance is an index setting. One search cannot turn it
  off, so `typo: false` gets an `unsupported` error.
- **Algolia has no `filters`.** Algolia refuses an OR of a facet filter and a numeric filter,
  an AND inside an OR, and a NOT of a group. The suite has an OR of `author` and `pages`. The
  adapter translates the tree, and the engine refuses what it cannot do (`bad-query`). Algolia
  declares `sort` only when the host gives replica indexes (`replicas`).
- **No vectors for Algolia.** NeuralSearch is an index setting, not a query with a vector.
- **Elasticsearch typos.** `bool_prefix` ignores `fuzziness` on the last word. A second
  `multi_match` with `fuzziness: AUTO` allows typos. With no `typo`, typos are on, as in the
  other engines.
- **Hybrid modes (ADR 0004).** Typesense: `vector_query` with `alpha`. Meilisearch: `hybrid`
  with `semanticRatio`. Elasticsearch: `query` and `knn` together, with boosts. OpenSearch: a
  `bool` of the text query and a `knn` query, with boosts. This needs no search pipeline and no
  paid license. `semantic.ratio` is the weight of the vector score in each engine.
- **`not`.** Typesense, Algolia and Pinecone cannot negate a group. Their adapters move each
  `not` down to the fields (De Morgan, and the inverse operator).
- **Empty groups and empty lists** (added on 2026-12-27). An empty `or` or `in` matches nothing, and an
  empty `and` or `nin` matches each document (`Filter` of `@scribe-ts/core`). Elasticsearch and
  OpenSearch have `match_none` and `match_all`. The documentation of Typesense, Meilisearch, Algolia
  and Pinecone gives no filter that matches nothing. So these adapters take the empty parts out of the
  tree first. For a tree that matches nothing, they give a result with no hits and send no request. The
  exported functions, for example `filterBy`, throw for such a tree.
- **A filter with no value** (added on 2026-12-27). `undefined`, `null` and `NaN` are a `bad-query` in each
  adapter, before the request. Elasticsearch and Pinecone also refuse a date that is not valid, because it is
  `null` in the JSON.
- **An infinite number** (added on 2026-12-27) is `null` in the JSON of Elasticsearch and Pinecone. No document has
  one. So `eq`, `in`, `gt Infinity` and `lt -Infinity` match nothing in these adapters, and `neq` and `nin` match
  each document. `lt Infinity` and `gt -Infinity` match each document that has the field: a range with no bound
  in Elasticsearch, and `$exists` in Pinecone. The other adapters write the number as text.
- **Highlight tags.** Each adapter asks for the tags U+E000 and U+E001 (private use), not
  `<em>` or `<mark>`. A document text cannot contain them by accident.
- **Fixtures.** `pnpm conformance` records the fixtures of Typesense, Meilisearch,
  Elasticsearch and OpenSearch when `SCRIBE_RECORD=1` is set. The Algolia and Pinecone fixtures
  follow the documented response schema, and their answers come from `BOOKS`. The fixture tools
  (`recorder()`, `replay()`) are named exports of `suite/providers.d/typesense.ts`, because the
  track owns no other shared folder.
- **Imports.** The tests and the provider entries import other packages with relative paths
  (`../../conformance/src/index.ts`). No adapter has `@scribe-ts/conformance` as a dependency,
  and `@scribe-ts/conformance` has no adapter as a dependency. A new workspace dependency
  changes `pnpm-lock.yaml`, which the track does not change.

## Consequences

- The integration session can add the workspace dev dependencies, and change the relative
  imports to package names.
- A change to the requests of an adapter needs a new recording, with the engines in Docker.
