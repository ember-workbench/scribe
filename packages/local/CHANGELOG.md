# @scribe-ts/local

## 2.0.0

### Patch Changes

- e5bee10: Fixes from a polish round.

  - A filter on a list field passes when one item of the list passes. Before, a facet value of a list field found no document.
  - A document with no value in a field is in no range. Before, it was in the range `lt`.
  - On Orama, a searchable field that is null, a number or a list does not make each search fail, and the first document can have no vector.
  - On Orama, a query with no word, for example `?!`, gives all documents, as on MiniSearch.
  - A search of an index with the name `constructor` gives a `not-found` error.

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
