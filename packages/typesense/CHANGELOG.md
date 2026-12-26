# @scribe-ts/typesense

## 2.0.0

### Patch Changes

- bf2c2b5: A filter on a text value with a backtick now gives a `SearchError` of the kind `bad-query`. Before, the backtick ended the quoted text, and the rest of the value was filter syntax. When the signal aborts while the adapter reads the answer, the search rejects with the reason of the abort.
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
