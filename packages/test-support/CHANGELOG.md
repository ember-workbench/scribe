# @scribe-ts/test-support

## 2.0.0

### Major Changes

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

- Updated dependencies [4ebcd1a]
- Updated dependencies [3147ed2]
  - @scribe-ts/core@2.0.0
  - @scribe-ts/protocol@2.0.0

## 1.1.0

### Patch Changes

- f035e34: The homepage and the docs links are now on https://ember-workbench.dev/.
- 96aa892: Accept Switchyard 0.8 and Harnessed 0.11. An app on these versions now gets one copy of each.

  - `@scribe-ts/palette` accepts `@switchyard-ts/core` and `@switchyard-ts/ember` at `>=0.5.0 <0.9.0`. Before, it accepted only `0.5.0`.
  - `@scribe-ts/test-support` accepts `@harnessed-ts/core`, `@harnessed-ts/dom` and `@harnessed-ts/should` at `^0.10.0 || ^0.11.0`.

  The ranges keep the old versions, so an app on Switchyard 0.5 or Harnessed 0.10 continues to work. The code needs no change. The maintainer can change the ranges to accept only the new versions.

- e64db73: Show the built-in strings through a msgid translator.

  - Each string that the components show is now in `messages`, in the msgid shape (`id`, `message`). The packages export it from the root and from `./messages`.
  - When the app registers a translator as `translator:main`, the components show its text. Without a translator, they show English, as before.
  - `refusalText` takes an optional translate function as its second argument.
  - The packages follow the msgid contract: they declare the `Message` and `Translator` types and format English themselves. They have no runtime dependency on `msgid`.
  - `@scribe-ts/test-support` has a `StringsHarness` that finds built-in strings that did not go through the msgid pseudo-locale translator.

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
