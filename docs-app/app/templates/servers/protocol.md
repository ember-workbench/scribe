# The command protocol

All Scribe servers use the same protocol. The palette and the commands client use it too. This
page is a short guide. The contract is
[docs/protocol.md](https://github.com/ember-workbench/scribe/blob/main/docs/protocol.md), and the
`@scribe-ts/protocol` package has its types in TypeScript. Read the contract before you write a
server or a client.

## The format

All bodies are JSON:API documents with the media type `application/vnd.api+json`. All routes
are below a mount path that you choose, for example `/scribe`.

| Method | Route                    | Answer                                          |
| ------ | ------------------------ | ----------------------------------------------- |
| GET    | `/commands`              | 200, the commands that the user may run         |
| GET    | `/commands/{id}/options` | 200, one page of options for one step           |
| POST   | `/command-runs`          | 201 (done or failed) or 202 (queued or running) |
| GET    | `/command-runs/{id}`     | 200, the run                                    |
| GET    | `/history-entries`       | 200, one page of history, newest first          |
| POST   | `/undos`                 | 201, the history entry after the undo           |
| POST   | `/redos`                 | 201, the history entry after the redo           |
| POST   | `/search-results`        | 200, one result for each search                 |
| POST   | `/search-tokens`         | 201, a scoped search key                        |

A server without a search index does not need `/search-results`. A server without a token
configuration does not need `/search-tokens`.

## A run

The body of `POST /command-runs` has the `command`, its `arguments` and its `context`. The
server does these checks in this order:

| Order | Check                                               | Failure                 |
| ----- | --------------------------------------------------- | ----------------------- |
| 1     | The command exists.                                 | 404 `not-found`         |
| 2     | The policy hook allows the user.                    | 403 `forbidden`         |
| 3     | The context has each key of `needs`.                | 422 `invalid-arguments` |
| 4     | The arguments match the JSON Schema of the command. | 422 `invalid-arguments` |
| 5     | The headers are well formed.                        | 400 `bad-header`        |

A fast command answers 201. A job answers 202 with the status `queued` or `running`. The client
polls `GET /command-runs/{id}` until the status is `done` or `failed`. A run is only for the
user that started it. For another user, the answer is 404 `not-found`, as for a run that does
not exist.

## Policy hooks

Each command has policy hooks. `GET /commands` lists only the commands that the hooks allow. A
run checks the hooks again, and a refusal gives 403 `forbidden`. Each server page shows the
form of its hooks.

An undo and a redo check the hooks of each command of the history entry. For a run of another
user, the hooks get the context of that run. The hooks get an empty context, as for the catalog,
in these cases:

- a run of the same user
- a run with no `X-Command-Client-Id`
- a run whose first answer is no longer in the tables of the server
- a write of your own app, through the write wrapper.

A command that is not in the registry has no hook, for example after you rename it.

The record of a context can be gone, for example after a delete. So a hook must not fail when it
does not find the record.

The server does not ask the hooks for `GET /history-entries`, so your app must protect this route
itself.

## What your app must do

- Give the same user id on each request, and a different id for each person. An admin with the
  id 1 and a customer with the id 1 are one user for the server. If your user has no `id`, set
  the option that gives it: `user_id` for Rails, `ACTOR` for Django or `actor` for FastAPI. For
  Node, the `user` function must give an `id`.
- Accept 404 for a run after the user signs in, signs out or changes the account. A job page
  that is open at that time cannot get its run again.
- Make each hook accept an empty context. The server also asks the hooks for the catalog, an
  undo and a redo.

## The headers

| Header                | Where    | Meaning                                                             |
| --------------------- | -------- | ------------------------------------------------------------------- |
| `X-Command`           | request  | `<id>` or `<id>; scope=<kind>:<number>`. The scope is a log scope.  |
| `X-Command-Group`     | request  | A UUID. Commands with the same group are one history entry.         |
| `X-Command-Client-Id` | request  | A UUID. A retry with the same id and user answers the first result. |
| `If-Match`            | request  | The version of the record, as `2`, `"2"`, `W/"2"` or `*`.           |
| `X-Command-Seq`       | response | The sequence number of the log row of a logged write.               |

A write of your own app can send these headers. The write wrapper of each server reads them and
writes the log. A request without `X-Command` is not logged. [The server pages](node.md) show
the wrapper of each stack.

## The log and undo

A server keeps one log row for each logged command. It keeps one change row for each record that
the command wrote. A change row has the values and the versions before and after. A history
entry is a group of commands.

An undo reverts all commands of the group, newest change first. A redo applies them again. Two
errors can refuse an undo:

- 409 `stale`: a record is not at its logged version. The error has `meta` with the `actor`,
  the `seq` and the `version` of the newer write.
- 409 `not-writable`: the entry is already undone. For a redo, the entry is not undone.

The history route needs `filter[scope]`. A run does not give the id of its history entry. The
client finds the entry in the history of the scope with `findEntry`.

## Error codes

| Status | Code                | When                                                        |
| ------ | ------------------- | ----------------------------------------------------------- |
| 400    | `bad-header`        | A protocol header is malformed.                             |
| 403    | `forbidden`         | The policy hook refuses the user.                           |
| 404    | `not-found`         | No such command, run, history entry, index or provider.     |
| 409    | `stale`             | A record is newer than the version that the request names.  |
| 409    | `not-writable`      | The server cannot do the undo or redo now.                  |
| 422    | `invalid-arguments` | The arguments, the context or a search query are not valid. |
| 422    | `unsupported`       | The search query needs a feature that the index lacks.      |
| 500    | `command-failed`    | A synchronous command failed.                               |

## Scoped search tokens

A hosted search engine needs a key in the browser. A scoped key limits what the browser can
read. The server makes the scoped key from a search key of the engine and the policy filter of
the user. `POST /search-tokens` supports Typesense, Meilisearch and Algolia.

```json
{ "data": { "type": "search-tokens", "attributes": { "provider": "typesense", "index": "books" } } }
```

The answer has the `token` and `expiresAt`. The token contains the policy filter, for example
`owner = ada`, and the client cannot remove it.

The token configuration is the same on each server:

| Option    | Meaning                                                                   |
| --------- | ------------------------------------------------------------------------- |
| `keys`    | The search key of each provider. Keep each key on the server.             |
| `indexes` | The indexes that can get a token.                                         |
| `filter`  | The policy filter of the user. It has only `eq` terms, joined with `and`. |
| `allowed` | A hook that gets the user. `false` gives 403.                             |
| `ttl`     | The life of a token in seconds. The default is 3600.                      |

Give the adapter a function for `apiKey`. The adapter calls it for each request, so keep the
token until `expiresAt`:

```ts
import { typesense } from '@scribe-ts/typesense'

let cached: { token: string; expiresAt: number } | undefined

async function mintKey(): Promise<string> {
  if (cached && cached.expiresAt > Date.now() + 60_000) return cached.token
  const response = await fetch('/scribe/search-tokens', {
    method: 'POST',
    headers: { 'content-type': 'application/vnd.api+json', accept: 'application/vnd.api+json' },
    body: JSON.stringify({
      data: { type: 'search-tokens', attributes: { provider: 'typesense', index: 'books' } },
    }),
  })
  const { data } = await response.json()
  cached = { token: data.attributes.token, expiresAt: Date.parse(data.attributes.expiresAt) }
  return cached.token
}

export const books = typesense({ baseUrl: 'https://search.example.com', apiKey: mintKey })
```

## The conformance app

Each server has a small app with the commands of the contract, a notes model, two users and a
reset route. The conformance suite runs against that app over HTTP. See
[conformance](../testing/conformance.md).

## Your stack

| Stack   | Page                  | A command is                    | The registry         | Write wrapper                       |
| ------- | --------------------- | ------------------------------- | -------------------- | ----------------------------------- |
| Node    | [Node](node.md)       | a subclass of `Command`         | `CommandRegistry`    | `scribeWrites`, `logged`            |
| Rails   | [Rails](rails.md)     | a subclass of `Scribe::Command` | `config.commands`    | `Scribe::CommandWrites`             |
| Django  | [Django](django.md)   | a subclass of `Command`         | `@registry.register` | `logged_write`, `CommandWriteMixin` |
| FastAPI | [FastAPI](fastapi.md) | a subclass of `Command`         | `@registry.register` | the `scribe.write` dependency       |
| Laravel | [Laravel](laravel.md) | a subclass of `Command`         | `Scribe::commands()` | the middleware `scribe.command`     |

Each registry refuses an id that the protocol does not allow and a second command with the
same id.
