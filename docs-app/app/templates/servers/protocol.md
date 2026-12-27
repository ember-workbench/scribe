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

A hook permits only when it says yes:

| The hook                                           | What permits                                                                                    | What refuses                                                                                |
| -------------------------------------------------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `allowed` of a command                             | `true`, and a value that counts as true, for example a record or a role. In Rails, only `true`. | `false`, and a value that counts as false, for example `undefined`, `null`, `nil` or `None` |
| `allowed` of a search index and of the tokens      | `true`, and a value that counts as true                                                         | `false`, and a value that counts as false                                                   |
| The hook of [the history](#the-history-of-a-scope) | Only `true`                                                                                     | Each other value. The user then reads only the own entries.                                 |

The hook `filter` of a search index and of the tokens is different: `null`, `None` or `nil` gives no
filter, so the user gets all documents. On Node, `undefined` is an error. For a search token, only
Node takes `null`, and the other servers give an error. To refuse a user, use `allowed`.

With no hook, each user may use the command, the index and the tokens, and reads only the own
entries. On Node, `null` and `undefined` mean that there is no hook. On each server, `false` in the
place of an `allowed` hook, or of the hook of the history, is an error.

The language decides which value counts as true. Some empty objects do:

- a list in JavaScript
- a relation in Ruby
- a `Collection` in PHP
- a query of SQLAlchemy, and its result, for example of `session.scalars(...)`.

For these, give a boolean, for example the answer of `any?`, of `isNotEmpty()`, or
`session.scalars(...).first() is not None`. A generator is no answer: it permits nothing on Node, and
it is an error on Django and FastAPI.

Node and FastAPI wait for the answer of an asynchronous hook, and then the same table applies. Django
gives an error for an `async def` hook.

The hook has one place on each server, and another place is an error:

- In Node, `allowed` is a method of the instance. The registry refuses a static `allowed` in the place of
  the method, also when a parent class has the method. A static value that the method reads is no error.
- In Rails, `allowed` takes a block. The server refuses a command with a method `allowed` in the place of
  the block. The server knows such a method by its two parameters, so test each hook with a user that it
  must refuse. A method next to the block is no error.
- In Django and FastAPI, a class is not a hook, because its instance counts as true. It is an error,
  unless the class has a `__bool__`.

An undo and a redo check the hooks of each command of the history entry. The user must also be able
to [read the entry](#the-history-of-a-scope). For a run of another user, the hooks get the context
of that run. The hooks get an empty context, as for the catalog, in these cases:

- a run of the same user
- a run with no `X-Command-Client-Id`
- a run whose first answer is no longer in the tables of the server
- a write of your own app, through the write wrapper.

A command that is not in the registry has no hook, for example after you rename it.

The record of a context can be gone, for example after a delete. So a hook must not fail when it
does not find the record.

## The history of a scope

Your app decides who reads the history of a scope. Each server has one hook for it. The hook gets
the user and the scope, and it gives `true` when the user may read the entries of all users in the
scope. Without a `true`, a user reads only the own entries. A server with no hook does the same.

| Server                | The hook                                                        |
| --------------------- | --------------------------------------------------------------- |
| [Node](node.md)       | `readsAllHistory: (user, scope) => …` in `createServer()`       |
| [Rails](rails.md)     | `config.reads_all_history = ->(user, scope) { … }`              |
| [Django](django.md)   | `SCRIBE["READS_ALL_HISTORY"]`, a function of the user and scope |
| [FastAPI](fastapi.md) | `Scribe(reads_all_history=…)`, a function of the user and scope |
| [Laravel](laravel.md) | `Scribe::readsAllHistory(fn ($user, string $scope) => …)`       |

The server uses the hook in each answer that has data of the log:

- `GET /history-entries` gives the entries that the user may read, with pages of these entries.
- An entry has only the changes that the user may read. For example, a group can have a command of
  another user. Then `undoable` is false.
- An undo and a redo need an entry that the user may read in full. Else the answer is 403
  `forbidden`.
- A 409 `stale` error names the user of the newer write only when the user may read that write. Else
  `actor` and `seq` are null.

The palette needs no hook for the undo of the own commands.

These rules help you to write the hook:

- The hook decides for the full scope. When a scope has records that one of its users may not see,
  do not give `true` for that user. Or give these records a scope of their own.
- The scope comes from the request, so it can be any text. Do not give `true` for a scope that your
  app does not know.
- Give `true` itself. The server takes no other value as a permission, for example `1` or a text.
- A request with no user has no own entries. An app with no sign-in needs a hook that gives `true`.
  Your app is such an app for the server when the routes of Scribe do not get the signed-in user. Two
  examples are Rails with no `current_user`, and tokens of Django REST framework. Then give the user
  to these routes.
- `Scribe::Log.history` of Rails and `History::page()` of Laravel give all log rows when your own code
  calls them. Give a `HistoryReader` as the last argument, or filter the rows yourself.
- To refuse the route to a user, put your own check before the routes of Scribe. The hook does not
  refuse the own entries.

## What your app must do

- Give the same user id on each request, and a different id for each person. An admin with the
  id 1 and a customer with the id 1 are one user for the server. If your user has no `id`, set
  the option that gives it: `user_id` for Rails, `ACTOR` for Django or `actor` for FastAPI. For
  Node, the `user` function must give an `id`.
- Accept 404 for a run after the user signs in, signs out or changes the account. A job page
  that is open at that time cannot get its run again.
- Make each hook accept an empty context. The server also asks the hooks for the catalog, an
  undo and a redo.

## Update a server from 1.x

Version 2.0.0 adds the hook of the history. Look at these points before the update:

- **Your users read or undo the entries of other users.** Set the hook. Without it, a user reads
  only the own entries, and an undo of another entry gives 403.
- **Your app has no sign-in.** Set a hook that gives `true`. Without it, the history is empty, and an
  undo gives 403. The same occurs when the routes of Scribe do not get the signed-in user, for example
  in Rails with no `current_user`, or with tokens of Django REST framework.
- **Your code calls `Scribe::Log.history` or `History::page()`.** They give all log rows, as before.
  Give a `HistoryReader` as the last argument, or filter the rows yourself.
- **A policy hook of your Node app gives no answer.** `undefined` and `null` refuse now. See the
  [table](#policy-hooks). From a `filter`, `undefined` is an error now. Give `null` for no filter.
- **Your Django app has an `async def` hook.** The app does not start until the hook is a normal
  function. With an `async` `READS_ALL_HISTORY` or `ACTOR`, the app starts, but each Scribe route gives an
  error.
- **Your FastAPI app has an `async def` hook.** The server now waits for its answer. So the hook refuses
  users for the first time.
- **You have a FastAPI app.** The Scribe routes have a thread limit of their own, so the app can use up to
  two times as many threads and database connections. Make the connection pool large enough.
- **A command of your Node app has a static `allowed` or `options`.** The registration gives an error now.
  Make it a method of the instance. See [Policy hooks](#policy-hooks).
- **A command of your Rails app has a method `allowed` in the place of the block.** This is an error now. The
  app starts, but the catalog, the options, each run, an undo and a redo give an error, also for the other
  commands. Give the hook as a block.
- **Your tests use `FakeCommandServer`.** An `allowed` hook must give `true`. With each other value, the fake
  server gives 403. It does not wait for a promise, so a promise gives 403 too.
- **Your client shows the name in a `stale` error.** `actor` and `seq` can be null, so show a text
  with no name. The palette does this.
- **The user of your Node app is a class with an `id` getter.** The log rows of 1.x have no id for
  such a user, so a user reads the old entries only with a hook that gives `true`.
- **Your Node app has its own `CommandStore`.** `historyPage()` gets a fourth argument, the id of a
  user, and gives only the entries with a log row of that user. `lastWrite()` also gives the `scope`.
- **Your Node app calls `server.toResponse(error)`.** Give the `Request` as the second argument. The
  answer names the last writer only when the server knows the user.
- **Your Rails or Laravel app makes the `stale` answer itself.** In Rails, give a
  `Scribe::HistoryReader` to `to_http`. In Laravel, `StaleException::of()` replaces
  `StaleException::withMeta()`.

The tables do not change.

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
  the `seq` and the `version` of the newer write. `actor` and `seq` are null when the user may not
  read that write.
- 409 `not-writable`: the entry is already undone. For a redo, the entry is not undone.

The history route needs `filter[scope]`. Your app decides
[who reads the history of a scope](#the-history-of-a-scope). A run does not give the id of its history entry. The
client finds the entry in the history of the scope with `findEntry`.

## Error codes

| Status | Code                | When                                                        |
| ------ | ------------------- | ----------------------------------------------------------- |
| 400    | `bad-header`        | A protocol header is malformed.                             |
| 403    | `forbidden`         | A policy hook refuses the user.                             |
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
