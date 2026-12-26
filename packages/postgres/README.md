# @scribe-ts/postgres

The Postgres adapter of Scribe. It calls `POST /search-results` of a Scribe server, and the
server runs the SQL (ADR 0003). With the Node server, use `postgresSearch()` of
`@scribe-ts/server`.

```ts
import { postgres } from '@scribe-ts/postgres'

export const scribe = defineScribe({
  books: postgres({ url: '/scribe' }), // the mount path of the Scribe routes
})
```

| Option     | Meaning                                                                              |
| ---------- | ------------------------------------------------------------------------------------ |
| `url`      | The mount path of the Scribe routes.                                                 |
| `fetch`    | The fetch function. The default is the global `fetch`.                               |
| `headers`  | Extra headers, for example a CSRF token.                                             |
| `supports` | The features of the server indexes. The default is the `fts` strategy (no `vector`). |

The adapter puts each hit object of the answer in `Hit.raw`, and each result object in
`SearchResult.raw`. An answer with the error code `unsupported` gives a `SearchError` of the
kind `unsupported`.

Part of [Scribe](https://ember-workbench.dev/scribe/). Not released yet.
