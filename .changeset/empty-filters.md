---
'@scribe-ts/core': patch
'@scribe-ts/algolia': patch
'@scribe-ts/elasticsearch': patch
'@scribe-ts/local': patch
'@scribe-ts/meilisearch': patch
'@scribe-ts/pinecone': patch
'@scribe-ts/postgrest': patch
'@scribe-ts/server': patch
'@scribe-ts/typesense': patch
---

An empty `or` in a filter matches nothing, and an empty `and` matches each document, in every provider.
An empty `in` is the same as an empty `or`, and an empty `nin` is the same as an empty `and`.

- **`elasticsearch`**: an empty group and an empty list give `match_none` or `match_all`.
- **`typesense`, `meilisearch`, `algolia` and `pinecone`**: a filter that matches nothing gives a result with
  no hits, and the adapter sends no request. `raw` is `null`. `filterBy()`, `filterExpression()`,
  `algoliaFilters()` and `pineconeFilter()` throw a `bad-query` for such a filter.
- **These five adapters and `local`**: a filter whose value is `undefined`, `null` or `NaN` is a
  `SearchError` of the kind `bad-query`. Leave the filter out when there is no value.
- **`elasticsearch` and `pinecone`**: `gt Infinity` and `lt -Infinity` match nothing, also with `gte` and `lte`.
  `lt Infinity` and `gt -Infinity` match each document that has the field.
- **`postgrest`**: a `null` in the JSON of a filter is no value, so `gt` and `gte` with it match nothing.
  A `null` in the list of `in` or `nin` is no value too: `in` finds only the other values, and `nin` finds nothing.
  Run `SEARCH_MIGRATION` again: it replaces the functions.
- **`postgresSearch()` of `@scribe-ts/server`**: a filter with an unknown operator is a `bad-query`.

The Postgres searches of `scribe-rails`, `scribe-django`, `scribe-fastapi` and `scribe-laravel` had this rule
for empty groups and lists, and they do not change.
