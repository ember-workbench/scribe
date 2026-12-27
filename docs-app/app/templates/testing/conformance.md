# Conformance

`@scribe-ts/conformance` has two suites. The search suite checks search adapters. The command
suite checks command servers over HTTP, in any language. To add an adapter or a server to a
suite, add one file. Do not edit other files.

## Add a search adapter

Add one file to `packages/conformance/suite/providers.d/`. Its default export is a
`ProviderEntry`. The search suite runs each case against each provider in that folder.

```ts
import { local } from '../../../local/src/index.ts'
import { BOOKS, BOOKS_SCHEMA, type ProviderEntry } from '../../src/index.ts'

export default {
  name: 'local (orama)',
  make: () => local({ engine: 'orama', indexes: { books: { schema: BOOKS_SCHEMA, docs: BOOKS } } }),
} satisfies ProviderEntry
```

| Field      | Meaning                                                                                          |
| ---------- | ------------------------------------------------------------------------------------------------ |
| `name`     | The name in the test output.                                                                     |
| `requires` | Environment variables, for example `TYPESENSE_URL`. The provider runs only when each one is set. |
| `timeout`  | Seconds for `setup` and for each case. The default is 60.                                        |
| `setup`    | Loads `BOOKS` into the index `books` of the engine. It runs once, before the cases.              |
| `make`     | Gives the provider. It runs after `setup`.                                                       |
| `teardown` | Deletes what `setup` made. It runs once, after the cases.                                        |

These rules apply:

- `make()` must not call the network, because the suite reads `supports` when it collects the
  cases.
- The suite registers a case only when the provider declares each feature of that case. So no
  case shows as skipped.
- A file with no default export is a helper module. The suite does not run it.
- A real engine needs `requires`, so the suite runs it only where the engine URL is set. Unit
  tests of the adapter use recorded fixtures and the `fetch` option.
- The data set is `BOOKS` and the schema is `BOOKS_SCHEMA`. Each book has a vector `embedding`.
  The vector cases send `semantic.vector`, so no provider needs `embed()` in the suite.

Run the suite from the root of the repository:

```bash
volta run --node 24.11.1 pnpm conformance
```

## Add a command server

A command server speaks the [command protocol](../servers/protocol.md). Add one JSON file to
`packages/conformance/servers.d/`. The command suite runs each case against each server in that
folder.

```json
{
  "name": "node-express",
  "kind": "http",
  "url": "http://127.0.0.1:4100/scribe",
  "start": "node packages/server/tests/conformance/start.ts express 4100",
  "cwd": ".",
  "tokens": true
}
```

| Field      | Meaning                                                                                                              |
| ---------- | -------------------------------------------------------------------------------------------------------------------- |
| `name`     | The name in the test output.                                                                                         |
| `kind`     | `in-process` (only the fake server) or `http`.                                                                       |
| `url`      | The mount path of the Scribe routes.                                                                                 |
| `start`    | The shell command that starts the server. It runs in `cwd`, relative to the repository root.                         |
| `env`      | Extra environment variables for `start`.                                                                             |
| `timeout`  | Seconds to wait for the first answer of `GET <url>/commands`. The default is 60.                                     |
| `requires` | Environment variables. The server runs only when each one is set.                                                    |
| `search`   | `{ "features": [...] }`. The server has `POST /search-results`. The suite runs the search cases with these features. |
| `tokens`   | `true`. The server has `POST /search-tokens`. The suite runs the token cases.                                        |

Without `search` or `tokens`, the suite runs only the command cases.

The suite starts the server with `start`, and it waits until `GET <url>/commands` answers. Before
each case, it calls `POST /test/reset`. At the end, it stops the process group.

## Ship the conformance app

Each server ships a small app with a known state for the suite. `docs/protocol.md` has the
contract of the app. The app has:

- A `note` model with `id`, `title`, `body` and `version`, and three seed rows.
- The commands `nav.home`, `note.create`, `note.rename`, `note.delete`, `note.open`,
  `note.export`, `admin.purge` and `policy.none`.
- Two users. The header `X-Test-User` selects `ada` or `bob`. With no header, the user is
  `ada`. `bob` may not run `admin.purge`, and he may not run `note.delete` on the notes `1` and `3`.
- The hook of the history. `ada` reads the history of all users. `bob` reads it only in the scope
  `team:1`.
- Hooks that give nothing, `false` and a text. The suite checks that they
  [permit nothing](../servers/protocol.md#policy-hooks). `docs/protocol.md` has a table of the answers.
- The route `POST /test/reset`. It puts the store and the log back to the seed rows.

`X-Test-User` and `POST /test/reset` must exist only in the conformance app, not in the package
that you release.

A server with `search` also has the index `books`, with the `BOOKS` data set. A server in
another language reads it from `packages/conformance/fixtures/books.json`. A server with
`tokens` also configures the keys of the protocol for Typesense, Meilisearch and Algolia.

Each server uses a fixed port: Node 4100 (Express), 4105 (Fastify), 4106 (Hono), 4108 (Next.js)
and 4109 (Postgres); Rails 4101, Django 4102, FastAPI 4103 and Laravel 4104. So do not run two
`pnpm conformance` runs at the same time.

## The fake server and the suite

`FakeCommandServer` of `@scribe-ts/test-support` has the entry `fake.json`, with the kind
`in-process`. It is the reference for the protocol. When the contract is not clear, read
`fake-command-server/` in `@scribe-ts/test-support`. An `allowed` hook of the fake server permits only
with `true`. It takes no other value.

The suite exports these parts for your own tests: `commandCases`, `searchCases`,
`searchEndpointCases`, `tokenCases`, `endpointProvider` and `httpClient`.
