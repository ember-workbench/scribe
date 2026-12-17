# @scribe-ts/palette

## 1.2.0

### Patch Changes

- @scribe-ts/commands-client@1.2.0
  - @scribe-ts/core@1.2.0
  - @scribe-ts/protocol@1.2.0

## 1.1.0

### Minor Changes

- 2084ed3: Add the standalone palette for static sites. `@scribe-ts/palette/standalone` (`dist/standalone/palette.js` and `palette.css`) mounts the palette on each `[data-scribe-palette]` element, with no Ember app. `@scribe-ts/palette/build-index` writes the JSON search index from the HTML of the pages.

  `CommandPalette` now gives the focus back when it closes, also when a button of the host opened it with `palette.open()`, and when the focus was in a shadow root.

  `@label` of `CommandPalette` now also names the input (the default stays "Search commands"). On a static page, the `data-label` and `data-placeholder` attributes of the target set the label and the placeholder. The default label is "Search the guide".

### Patch Changes

- f035e34: The homepage and the docs links are now on https://ember-workbench.dev/.
- 96aa892: Accept Switchyard 0.8 and Harnessed 0.11. An app on these versions now gets one copy of each.

  - `@scribe-ts/palette` accepts `@switchyard-ts/core` and `@switchyard-ts/ember` at `>=0.5.0 <0.9.0`. Before, it accepted only `0.5.0`.
  - `@scribe-ts/test-support` accepts `@harnessed-ts/core`, `@harnessed-ts/dom` and `@harnessed-ts/should` at `^0.10.0 || ^0.11.0`.

  The ranges keep the old versions, so an app on Switchyard 0.5 or Harnessed 0.10 continues to work. The code needs no change. The maintainer can change the ranges to accept only the new versions.

- e64db73: Show the built-in strings through a msgid translator.

  - Each string that the components show is now in `messages`, in the msgid shape (`id`, `message`). The packages export it from the root and from `./messages`.
  - When the app registers a translator as `translator:main`, the components show its text. Without a translator, they show English, as before.
  - `refusalText` takes an optional translate function as its second argument.
  - The packages follow the msgid contract: they declare the `Message` and `Translator` types and format English themselves. They have no runtime dependency on `msgid`.
  - `@scribe-ts/test-support` has a `StringsHarness` that finds built-in strings that did not go through the msgid pseudo-locale translator.

- f26889d: Publish through OIDC trusted publishing only, with the Ember Workbench release kit. Each version from this release on has npm provenance.
- Updated dependencies [f035e34]
- Updated dependencies [f26889d]
  - @scribe-ts/commands-client@1.1.0
  - @scribe-ts/core@1.1.0
  - @scribe-ts/protocol@1.1.0

## 1.0.0

### Major Changes

- 577d3e7: The first release of Scribe: one search component with eight providers, a command palette with
  undo and history, and command servers for Node, Rails, Django, FastAPI and Laravel.

### Patch Changes

- Updated dependencies [577d3e7]
  - @scribe-ts/commands-client@1.0.0
  - @scribe-ts/core@1.0.0
  - @scribe-ts/protocol@1.0.0
