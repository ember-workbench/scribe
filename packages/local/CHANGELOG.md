# @scribe-ts/local

## 2.0.0

### Patch Changes

- 4ebcd1a: An empty `or` in a filter matches nothing, and an empty `and` matches each document, in every provider.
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

- e5bee10: Fixes from a polish round.

  - A filter on a list field passes when one item of the list passes. Before, a facet value of a list field found no document.
  - A document with no value in a field is in no range. Before, it was in the range `lt`.
  - On Orama, a searchable field that is null, a number or a list does not make each search fail, and the first document can have no vector.
  - On Orama, a query with no word, for example `?!`, gives all documents, as on MiniSearch.
  - A search of an index with the name `constructor` gives a `not-found` error.

- Updated dependencies [4ebcd1a]
  - @scribe-ts/core@2.0.0

## 1.1.0

### Patch Changes

- f035e34: The homepage and the docs links are now on https://ember-workbench.dev/.
- f26889d: Publish through OIDC trusted publishing only, with the Ember Workbench release kit. Each version from this release on has npm provenance.
- Updated dependencies [f035e34]
- Updated dependencies [f26889d]
  - @scribe-ts/core@1.1.0

## 1.0.0

### Major Changes

- 577d3e7: The first release of Scribe: one search component with eight providers, a command palette with
  undo and history, and command servers for Node, Rails, Django, FastAPI and Laravel.

### Patch Changes

- Updated dependencies [577d3e7]
  - @scribe-ts/core@1.0.0
