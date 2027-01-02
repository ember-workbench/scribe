# @scribe-ts/server

## 2.0.0

### Major Changes

- 5882fc0: A command is a class in a `CommandRegistry` (ADR 0018). `defineCommand()` is removed from
  `@scribe-ts/palette` and from `@scribe-ts/server`. The wire protocol does not change.

  The static fields of the class give the settings of the command. Its methods do the work. The
  registry refuses a bad id, a second class with the same id and a class with no title. In the
  palette, `@service` works in a command. On the Node server, the `create` option of the registry
  gives the dependencies to a new instance for each call.

  Before, in the palette:

  ```ts
  export const pin = defineCommand({
    id: 'note.pin',
    title: 'Pin the note',
    needs: ['note'],
    run: ({ context }) => notes.pin(context['note']),
  })

  const palette = new PaletteMachine({ commands: [pin] })
  ```

  After:

  ```ts
  export class PinNote extends Command {
    static id = 'note.pin'
    static title = 'Pin the note'
    static needs = ['note'] as const

    @service declare notes: NotesService

    run({ context }: Run<typeof PinNote>) {
      return this.notes.pin(context.note)
    }
  }

  const palette = new PaletteMachine({ commands: new CommandRegistry([PinNote]) })
  ```

  Other changes in the palette:

  - `<Cheatsheet>` takes `@palette`, not `@commands`.
  - A step can leave out `options`. Then the palette calls the `options(step, q, page)` method of
    the command.
  - The commands of the server catalog are instances of `ServerCommand`.

  On the Node server, `arguments` is now `static schema`, because a static field with the name
  `arguments` collides with `Function.arguments`. The catalog still sends `arguments`.

  ```ts
  class RenameNote extends Command {
    static id = 'note.rename'
    static title = 'Rename the note'
    static needs = ['note'] as const
    static schema = { type: 'object', properties: { title: { type: 'string' } } }
    static undoable = true

    async run({ args, context }: RunContext<typeof RenameNote>) {
      // …
    }
  }

  createServer({ commands: new CommandRegistry([RenameNote]), store, user })
  ```

  `scribe-django` and `scribe-fastapi` make the same change: a command is a subclass of `Command`,
  and `@registry.register` adds it. The `@command` decorator is removed. `scribe-rails` and
  `scribe-laravel` keep their command classes, and their registries now refuse a bad id and a
  second class with the same id.

- 3ab0b0f: The app decides who reads the history of a scope (ADR 0019).

  Each server has a new hook. It gets the user and the scope, and it gives `true` when the user may
  read the entries of all users in the scope. Without a `true`, and with no hook, a user reads only the
  own entries.

  ```ts
  createServer({
    commands,
    store,
    user,
    readsAllHistory: (user, scope) => projects.isManager(user?.id, scope),
  })
  ```

  The hook is `config.reads_all_history` in `scribe-rails`, `SCRIBE["READS_ALL_HISTORY"]` in
  `scribe-django`, `Scribe(reads_all_history=…)` in `scribe-fastapi` and `Scribe::readsAllHistory()` in
  `scribe-laravel`. The tables do not change.

  What to do at the update:

  - When your users read, undo or redo the entries of other users, set the hook. Without it, an undo of
    the entry of another user gives 403.
  - When your app has no sign-in, set a hook that gives `true`. A request with no user has no own
    entries. The same occurs when the routes of Scribe do not get the signed-in user, for example in
    Rails with no `current_user`, or with tokens of Django REST framework. Then give the user to these
    routes.
  - When your code calls `Scribe::Log.history` (Rails) or `History::page()` (Laravel), it gets all log
    rows, as before. Give a `HistoryReader` as the last argument, or filter the rows yourself.
  - `actor` and `seq` of a 409 `stale` error are null when the user may not read the newer write. When
    your client shows the name, give it a text with no name too.

  An undo of the own commands in the palette needs no hook.

  For a Node app with more than the standard parts:

  - `historyPage()` of a `CommandStore` gets a fourth argument, the id of a user. Then it gives only the
    entries with a log row of that user. `lastWrite()` also gives the `scope` of the write.
  - `server.toResponse(error, request)` takes the request. Without it, the `stale` answer names no
    writer. `scribeErrors()` of `@scribe-ts/express` and `scribeWrites` of `@scribe-ts/fastify` give it.

  `FakeCommandServer` of `@scribe-ts/test-support` has the same option and the same rules. It also
  gives a run only to its user, and it asks the `allowed` hook of a command for an undo and a redo. The
  command suite of `@scribe-ts/conformance` has cases for these rules, so the conformance app of a
  server needs the hook and the scope `team:1` of `docs/protocol.md`.

  In `scribe-rails`, `Scribe::Stale#to_http` takes a `Scribe::HistoryReader`, and it names no writer
  without one. In `scribe-laravel`, `StaleException::of()` replaces `StaleException::withMeta()`.

- fd1f6c3: A policy hook permits only when it says yes. This is for `allowed` of a command, of a search index and
  of the search tokens. With no hook, every user may, as before.

  - **Node**: `undefined` and `null` refuse now, as `false` does. So a hook with no `return` refuses. A
    promise has the same rule after its answer. A generator does not permit.
  - **Node, the policy `filter`** of a search index and of the tokens: only `null` means no filter, so the
    user gets all documents. `undefined` is an error now, with no rows and no token. In Python, Ruby and
    PHP, `None`, `nil` and `null` mean no filter for a search index, as before. The filter can be a
    promise too.
  - **Node, a hook that is not a function**, for example `allowed: false`, stops `createServer()` or the
    registration of the command. `null` and `undefined` mean that there is no hook.
  - **`scribe-fastapi`** waits for an `async def` hook now. It runs on the event loop of the app. This is
    also for the `filter` of a `TokenConfig` and of a `SearchIndex`, and for `reads_all_history`.
  - **`scribe-django`** gives an error for an `async def` hook when you register the command, or when you
    make the `TokenConfig` or the `SearchIndex`. Make the hook a plain function.
  - **`scribe-django`** and **`scribe-fastapi`** give an error for `False` in the place of a hook, for an
    `async` function that gives the id of the user (`ACTOR`, `actor`), and for a generator.
  - **`scribe-rails`** gives an error for `allowed` with no block. **`scribe-laravel`** does not change. In
    these two, `nil`, `null` and `false` refused before.

  At the update:

  - A Django app with an `async def` hook does not start until the hook is a normal function.
    With an `async` `READS_ALL_HISTORY` or `ACTOR`, it starts, but each Scribe route gives an error.
  - A FastAPI app with an `async def` hook refuses users for the first time.
  - The Scribe routes of a FastAPI app have a thread limit of their own, so the app can use up to two times
    as many threads and database connections.

  A value that counts as true still permits, for example a record or a role. A command of `scribe-rails`
  and the hook of the history take only `true`.

  `server.logged()` of the Node server calls the `user` function one time, also for a `stale` error. So
  the function can read the body of the request.

- c970df8: The command protocol says when a policy hook permits (ADR 0012, `docs/protocol.md`). `true` permits.
  `false`, nothing and an error refuse. For another value, the server decides: it can permit a value that
  its language counts as true, or only `true`.

  - **The command suite** of `@scribe-ts/conformance` has cases for this rule. The conformance app of a
    server needs the command `policy.none`, and hooks that give nothing, `false` and a text. The table is
    in `docs/protocol.md`.
  - **`FakeCommandServer`** of `@scribe-ts/test-support` has the same rule for `allowed` of a command, of a
    search index and of the tokens. It permits only with `true`.
  - **Node**: `CommandRegistry` refuses a command class with a static `allowed` or a static `options` in the
    place of the method, also when a parent class has the method. Make it a method of the instance. A static
    method next to that method is no error.
  - **`scribe-rails`** refuses a command class with a method `allowed` in the place of the hook, also when a
    parent class has a hook. Give the hook as a block. With such a class, the app starts, but the catalog, the
    options, each run, an undo and a redo give an error, also for the other commands. A class that extends the
    macro `allowed` with its own arguments is no error.
  - **`scribe-django`** and **`scribe-fastapi`** refuse a class in the place of an `allowed` hook, because
    its instance counts as true. A class with a `__bool__` is a hook, as before.

### Patch Changes

- 4ebcd1a: An empty `or` in a filter matches nothing, and an empty `and` matches each document, in every provider.
  An empty `in` is the same as an empty `or`, and an empty `nin` is the same as an empty `and`.

  - **`elasticsearch`**: an empty group and an empty list give `match_none` or `match_all`.
  - **`typesense`, `meilisearch`, `algolia` and `pinecone`**: a filter that matches nothing gives a result with
    no hits, and the adapter sends no request. `raw` is `null`. `filterBy()`, `filterExpression()`,
    `algoliaFilters()` and `pineconeFilter()` throw a `bad-query` for such a filter.
  - **These five adapters and `local`**: a filter whose value is `undefined`, `null` or `NaN` is a
    `SearchError` of the kind `bad-query`. Leave the filter out when there is no value.
  - **`elasticsearch` and `pinecone`**: `gt Infinity` and `lt -Infinity` match nothing, also with `gte` and `lte`.
    `lt Infinity` and `gt -Infinity` match each document that has the field.
  - **`postgrest`**: a `null` in the JSON of a filter is no value, so `gt` and `gte` with it match nothing.
    A `null` in the list of `in` or `nin` is no value too: `in` finds only the other values, and `nin` finds nothing.
    Run `SEARCH_MIGRATION` again: it replaces the functions.
  - **`postgresSearch()` of `@scribe-ts/server`**: a filter with an unknown operator is a `bad-query`.

  The Postgres searches of `scribe-rails`, `scribe-django`, `scribe-fastapi` and `scribe-laravel` had this rule
  for empty groups and lists, and they do not change.

- dfd7456: Fixes from a polish round.

  - A hybrid query with facets works on Postgres. Before, each such query gave 422.
  - The write wrapper passes an answer with no body (204). Before, it gave 500 after the commit.
  - Two requests with one `X-Command-Client-Id` at the same time apply the write only once. `saveReplay` of a `CommandStore` must throw when another request already kept a reply.
  - A job starts after the commit. The status in the 202 answer is always `queued`.
  - `postgresStore` gives its client back when `BEGIN` fails, and gives it back only once.
  - `sendWebResponse` sends each `Set-Cookie` header.
  - A security fix for the policy filter of a Typesense token.
  - A filter, a semantic part, a cursor or a path with a wrong shape gives 422, the first page or 404, and not 500.

- 23b403f: The server checks the user of a run, and the policy of an undo and a redo.

  - `GET /command-runs/{id}` gives a run only to the user that started it. For another user, it
    answers 404, as for a run that does not exist. The id of a run is a UUID.
  - An undo and a redo check the policy hook of each command of the history entry. A refusal
    answers 403. For a run of another user, the hook gets the context of that run.
  - The hook gets an empty context for a run of the same user, for a run with no
    `X-Command-Client-Id`, for a run whose first answer is no longer in the store, and for a write
    of a host route. A command that is not in the registry has no hook.
  - The record of a context can be gone, for example after a delete. A hook must not fail when it
    does not find the record.
  - The server now compares and keeps the id of a user as text. The id 1 is `"1"` in a new log row,
    in the history and in the `stale` error. The log row also has the id when it is a getter of a
    class.
  - `LoggedCommand` has an optional `clientId`. The memory store and the Postgres store give it.
    A `CommandStore` of your own that gives it also gives the hook the context of a run.

  `scribe-rails`, `scribe-django`, `scribe-fastapi` and `scribe-laravel` make the same checks. Each
  route of `scribe-fastapi` uses the `get_user` dependency.

- Updated dependencies [4ebcd1a]
- Updated dependencies [3147ed2]
  - @scribe-ts/core@2.0.0
  - @scribe-ts/protocol@2.0.0

## 1.1.0

### Patch Changes

- f035e34: The homepage and the docs links are now on https://ember-workbench.dev/.
- f26889d: Publish through OIDC trusted publishing only, with the Ember Workbench release kit. Each version from this release on has npm provenance.
- Updated dependencies [f035e34]
- Updated dependencies [f26889d]
  - @scribe-ts/core@1.1.0
  - @scribe-ts/protocol@1.1.0

## 1.0.0

### Major Changes

- 577d3e7: The first release of Scribe: one search component with eight providers, a command palette with
  undo and history, and command servers for Node, Rails, Django, FastAPI and Laravel.

### Patch Changes

- Updated dependencies [577d3e7]
  - @scribe-ts/core@1.0.0
  - @scribe-ts/protocol@1.0.0
