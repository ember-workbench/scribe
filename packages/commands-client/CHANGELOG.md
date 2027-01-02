# @scribe-ts/commands-client

## 2.0.0

### Patch Changes

- b904a33: Fixes from a polish round.

  - A 200 answer with no JSON gives a `CommandError` with the status. Before, it gave a `TypeError`.
  - A `baseUrl` with no `/` at the start (`scribe`) does not repeat its path in each URL.
  - `wait()` leaves no listener on the signal after each poll.
  - `findEntry()` with no group and no sequence number gives null, and does not read the full history.

- Updated dependencies [3147ed2]
  - @scribe-ts/protocol@2.0.0

## 1.1.0

### Patch Changes

- f035e34: The homepage and the docs links are now on https://ember-workbench.dev/.
- f26889d: Publish through OIDC trusted publishing only, with the Ember Workbench release kit. Each version from this release on has npm provenance.
- Updated dependencies [f035e34]
- Updated dependencies [f26889d]
  - @scribe-ts/protocol@1.1.0

## 1.0.0

### Major Changes

- 577d3e7: The first release of Scribe: one search component with eight providers, a command palette with
  undo and history, and command servers for Node, Rails, Django, FastAPI and Laravel.

### Patch Changes

- Updated dependencies [577d3e7]
  - @scribe-ts/protocol@1.0.0
