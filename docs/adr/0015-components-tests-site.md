# 0015: Harnesses, Jig stories, site and guide

## Status

Proposed (plan, 2026-12-03).

## Decision

- Each component has a harness in `@scribe-ts/test-support`, built on `ComponentHarness`.
- All tests, guide samples and demos use the harnesses and `@harnessed-ts/should`.
- Each component has Jig stories at `ember-workbench.dev/scribe/stories/`. The Jig homepage links
  to them.
- The project has a marketing site and a guide that follow the other Workbench projects.
- The guide's search uses the Scribe palette and the in-browser index.
