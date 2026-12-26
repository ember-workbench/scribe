# @scribe-ts/conformance

The Scribe conformance suites: one for search adapters, one for command servers over HTTP.

- `servers.d/<name>.json`: one command server for each file. `servers.d/README.md` has the
  fields. A server with `search` also runs the search cases through `POST /search-results`. A
  server with `tokens` also runs the token cases.
- `suite/providers.d/<name>.ts`: one search provider for each file. The default export is a
  `ProviderEntry`. It runs only when each variable of `requires` is set.
- `fixtures/books.json`: the data set and the schema of the search suite, for the servers in
  other languages.

Part of [Scribe](https://ember-workbench.dev/scribe/). Not released yet.
