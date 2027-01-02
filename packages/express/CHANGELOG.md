# @scribe-ts/express

## 2.0.0

### Patch Changes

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

- Updated dependencies [5882fc0]
- Updated dependencies [4ebcd1a]
- Updated dependencies [3ab0b0f]
- Updated dependencies [fd1f6c3]
- Updated dependencies [c970df8]
- Updated dependencies [dfd7456]
- Updated dependencies [23b403f]
  - @scribe-ts/server@2.0.0

## 1.1.0

### Patch Changes

- f035e34: The homepage and the docs links are now on https://ember-workbench.dev/.
- f26889d: Publish through OIDC trusted publishing only, with the Ember Workbench release kit. Each version from this release on has npm provenance.
- Updated dependencies [f035e34]
- Updated dependencies [f26889d]
  - @scribe-ts/server@1.1.0

## 1.0.0

### Major Changes

- 577d3e7: The first release of Scribe: one search component with eight providers, a command palette with
  undo and history, and command servers for Node, Rails, Django, FastAPI and Laravel.

### Patch Changes

- Updated dependencies [577d3e7]
  - @scribe-ts/server@1.0.0
