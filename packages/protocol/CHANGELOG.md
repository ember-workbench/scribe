# @scribe-ts/protocol

## 2.0.0

### Patch Changes

- 3147ed2: The long functions and the template of the palette are in smaller parts, and the header parsers of the
  protocol too. The behavior does not change. The style of `<s.Results>` is a safe string, so Ember gives
  no warning about it.

## 1.1.0

### Patch Changes

- f035e34: The homepage and the docs links are now on https://ember-workbench.dev/.
- f26889d: Publish through OIDC trusted publishing only, with the Ember Workbench release kit. Each version from this release on has npm provenance.

## 1.0.0

### Major Changes

- 577d3e7: The first release of Scribe: one search component with eight providers, a command palette with
  undo and history, and command servers for Node, Rails, Django, FastAPI and Laravel.
