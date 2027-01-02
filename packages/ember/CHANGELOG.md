# @scribe-ts/ember

## 2.0.0

### Patch Changes

- 3147ed2: The long functions and the template of the palette are in smaller parts, and the header parsers of the
  protocol too. The behavior does not change. The style of `<s.Results>` is a safe string, so Ember gives
  no warning about it.
- Updated dependencies [4ebcd1a]
  - @scribe-ts/core@2.0.0

## 1.1.0

### Patch Changes

- f035e34: The homepage and the docs links are now on https://ember-workbench.dev/.
- e64db73: Show the built-in strings through a msgid translator.

  - Each string that the components show is now in `messages`, in the msgid shape (`id`, `message`). The packages export it from the root and from `./messages`.
  - When the app registers a translator as `translator:main`, the components show its text. Without a translator, they show English, as before.
  - `refusalText` takes an optional translate function as its second argument.
  - The packages follow the msgid contract: they declare the `Message` and `Translator` types and format English themselves. They have no runtime dependency on `msgid`.
  - `@scribe-ts/test-support` has a `StringsHarness` that finds built-in strings that did not go through the msgid pseudo-locale translator.

- f26889d: Publish through OIDC trusted publishing only, with the Ember Workbench release kit. Each version from this release on has npm provenance.
- d1aea22: `SearchState` keeps its status in a Switchyard machine. The public API does not change: `status` is still `'loading'`, `'ready'` or `'error'`, and `isLoading` is still a boolean.

  - The new `machine` property of `SearchState` is a `SearchMachine`. Its states are `SearchPhase.Loading`, `SearchPhase.Ready` and `SearchPhase.Error`.
  - `@scribe-ts/ember` now depends on `@switchyard-ts/core` and `@switchyard-ts/ember` (`>=0.5.0 <0.9.0`), the same range as `@scribe-ts/palette`. Switchyard does not depend on Scribe, so this makes no cycle.
  - `isLoading` is now a getter. Code that wrote to it must call `retry()` or `setQuery()` instead.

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
