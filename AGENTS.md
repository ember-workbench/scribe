# Scribe

The plan and every decision behind it: [docs/plan.md](docs/plan.md). The decisions are in
[docs/adr/](docs/adr/). Progress: [docs/progress.md](docs/progress.md). Change a decision only
with the maintainer's agreement, and record the change in the plan and in an ADR.

## The gate

Use Node 24. The default Node 22 of this machine stops ESLint with `ERR_REQUIRE_CYCLE_MODULE`.

```bash
volta run --node 24.11.1 pnpm install
volta run --node 24.11.1 pnpm gate
```

`pnpm gate` runs each check that CI runs, in the same order: format, build, lint, typecheck,
unit tests, Ember tests (headless Chrome), guide tests, the Ruby, Python and PHP tests, and
conformance. CI runs `pnpm gate` and nothing else. [docs/gate.md](docs/gate.md) has the details.

Composer must be 2.7 or later. On this machine, `~/.local/bin/composer` is 2.11; the older
`/usr/local/bin/composer` does not work with PHP 8.4.

## Shared files: do not edit them

Milestone M0 made all the shared files. A later milestone works only in its own packages and
in its own folders of `test-app`, `docs-app` and `docs/`. Do not edit these files:

- The root files: `package.json`, `pnpm-workspace.yaml`, `pnpm-lock.yaml` (only `pnpm install`
  changes it), the `tsconfig*.json` files, `eslint.config.js`, `vitest.config.ts`,
  `.prettierrc.json`, `.prettierignore`, `.gitignore`, `.changeset/config.json`.
- `.github/workflows/` and `scripts/`.
- `test-app` and `docs-app` config: `package.json`, `vite.config.mjs`, `babel.config.mjs`,
  `testem.cjs`, `config/`, `tests/test-helper.ts`, `tests/index.html`, `jig/`.
- The contracts: `packages/core/src`, `packages/protocol/src`, `packages/conformance/src`,
  `packages/conformance/suite/*.test.ts`, `packages/conformance/fixtures`, the files at the
  root of `packages/test-support/src` and its `fake-command-server/`, `docs/protocol.md`, and
  `docs-app/app/templates/meta.json`.

These folders are open to the tracks. Each track adds only its own files:
`packages/conformance/servers.d/`, `packages/conformance/suite/providers.d/` and
`packages/test-support/src/harnesses/<track>/`.

A track that finds a defect in a contract stops and reports it. It does not change the contract.

If a change to a shared file is necessary, stop and tell the maintainer. A new third-party
dependency changes the lockfile, so it also goes through the maintainer.

## The packages

- **Ember addons (v2):** `ember`, `palette`. They build with Rollup and
  `@embroider/addon-dev`, and `ember-tsc` checks them. Their decorators are the Ember ones
  (`@tracked`). Their unit tests run in Vitest. Their render tests go in
  `test-app/tests/<package>/`.
- **Plain TypeScript:** all the other packages in `packages/`. `tsc --build` writes the
  declarations and `tsup` writes the JavaScript.
- **Servers in other languages:** `ruby/scribe-rails` (RSpec), `python/scribe-django` and
  `python/scribe-fastapi` (uv, pytest), `php/scribe-laravel` (Composer, Pest).

In each TypeScript package, the unit tests are `tests/**/*.test.ts`. A test imports the source
of other packages: `@scribe-ts/<name>` resolves to `packages/<name>/src/index.ts`. A test that
needs a DOM starts with `// @vitest-environment jsdom`.

The shared contracts:

- `@scribe-ts/core`: `SearchProvider`, `defineScribe`, `defineIndex`, `Hit<T>`, the query model.
  Each search adapter implements `SearchProvider` and passes the search suite of
  `@scribe-ts/conformance`.
- `@scribe-ts/protocol`: the command protocol (ADR 0009). [docs/protocol.md](docs/protocol.md)
  is the contract, and it defines the conformance app that each server ships. Each command
  server passes the command suite of `@scribe-ts/conformance` over HTTP. A server milestone
  adds its server as `packages/conformance/servers.d/<name>.json`.
- `@scribe-ts/test-support`: `ScribeHarness`, the fake search provider and the fake command
  server.

## Rules

- Write the test first, and see it fail. Then write the code.
- No suppression: no `@ts-ignore`, no `eslint-disable`, no skipped tests, no wider types.
- No test calls the network. An adapter test uses a recorded fixture and the `fetch` option.
  Tests against real engines run in the conformance step, in Docker, and only when the engine
  URL is set.
- An adapter calls the provider REST API with `fetch`. It does not use the provider SDK. Do
  not write a provider request or response from memory. Read the provider documentation, and
  put its URL at the top of the adapter source file.
- Each component has a harness in `@scribe-ts/test-support` that extends `ScribeHarness`.
- All component, guide and demo tests use the harnesses and the `@harnessed-ts/should`
  matchers. They do not use `assert.*`, `expect(...)` or raw DOM queries. Unit tests of plain
  logic use Vitest `expect`.
- Each component has Jig stories in `test-app/app/stories/<package>/`.
- Components use Joinery components and tokens.
- The palette copies the design of the Casefleet palette (ADR 0007). Do not copy Casefleet
  code, and do not use Casefleet domain names.
- Commit on each gate pass. Stage explicit paths. Do not push.
- Write all prose in ASD-STE100 Simplified Technical English.
