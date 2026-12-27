# 0019: The app decides who reads the history of a scope

## Status

Accepted (2026-12-26). Joe Gaudet, the maintainer, decided on that date to add it before 2.0.0. It
adds a hook to ADR 0012, and it adds rules to the log and the undo of ADR 0010.

## Context

ADR 0012 gives each command a policy hook. The hook gets the user and the context of a run. The
history of a scope is different: it has the log rows of more than one command and more than one
user, and a read of it has no context. Only the app knows who may read a scope. So the app needs a
hook for the scope, and each server must use it in the same way.

## Decision

### The hook

- **One hook for each server.** It gets the user and the scope. `true` permits the user to read
  the log rows of all users in the scope. The name is the same in each language:

  | Server  | The hook                                                        |
  | ------- | --------------------------------------------------------------- |
  | Node    | `readsAllHistory: (user, scope) => …` in `createServer()`       |
  | Rails   | `config.reads_all_history = ->(user, scope) { … }`              |
  | Django  | `SCRIBE["READS_ALL_HISTORY"]`: `(user, scope) -> bool`          |
  | FastAPI | `Scribe(reads_all_history=…)`: `(user, scope) -> bool`          |
  | Laravel | `Scribe::readsAllHistory(fn ($user, string $scope): bool => …)` |

- **Only `true` permits it.** With another answer, with an error, and with no hook, the server
  gives no log row of another user. So a text or a number that a hook returns by mistake permits
  nothing. The Node server waits for a promise, and FastAPI waits for an `async` hook. Django gives an
  error for it.
- **The hook gets no context.** `GET /history-entries` sends none. The scope says which part of the
  app the history is of.
- **The server asks one time** for each scope of a read of the history, after the check of
  `filter[scope]`. An undo or a redo that ends in a `stale` error can ask a second time.

### What the server gives without a `true`

- **The own log rows.** These are the rows whose actor has the id of the user. A request with no
  user has no own rows. An app that gives one id to more than one person makes them one user.
- **The rule is for each log row.** A group can have commands in more than one scope
  and commands of more than one user. An entry has only the log rows that the user may read. When a
  row is left out, `undoable` is false.
- **An undo and a redo need all the log rows of the entry,** because the answer has them, and
  because the undo reverts all of them. Else the answer is 403 `forbidden`. The policy hooks of the
  commands come after this check. The order is 404, 403, 409.
- **The `stale` error** has the actor and the seq of the last write only for a user who may read
  that log row. Else both are null. The version is a part of the record, and the client needs it
  for the next write, so it is always there.

### Why the own entries, and not 403

- The undo of the palette finds its entry in the history of the scope (`findEntry`). With 403, the
  undo stops in each app that has no hook, and in each app whose hook says no to a user. Then the
  easy correction is a hook that always gives `true`. With the own entries, the undo works with no
  hook, and a hook such as `user.isAdmin` is enough.
- Each server can do it in the same way. The user id is a column of each log table (in the Node
  store on Postgres, a field of the `actor` column), so the filter is one more condition of the
  query that finds the entries. The pages and the cursors count the filtered rows. The memory store
  of Node uses the same condition. No table changes.
- For the same reason, a hook that does not give `true` does not give 403. The hook adds the rows of
  other users to the own rows. An app that must refuse the route to a user puts its own check before
  the routes of Scribe.

### The rules of a run

`docs/protocol.md` and the conformance suite now also have two rules that the servers had already:
a run is only for the user that started it, and an undo and a redo ask the policy hook of each
command of the entry.

## Consequences

- It is a change of the contract, so it is a part of the major version 2.0.0. The routes and the
  form of the documents do not change.
- An app whose users read the entries of other users sets the hook at the update. The same is true
  for an app whose users undo the entries of other users, and for an app with no sign-in.
- A `CommandStore` of a Node app gets a fourth argument in `historyPage()`, the user id, and gives
  the `scope` in `lastWrite()`. The server checks each row again after the store, so an old store
  gives no row of another user. But its pages can have fewer entries, and its `stale` error names
  the last writer only to that writer.
- The hook decides for a full scope. An app with private records in a shared scope gives `true` only
  to the users that may read all the records, or it gives such records a scope of their own.
- An own log row stays readable for its user after the user lost the access to the record. It has the
  values at the time of that write.
- The conformance app has a second scope, `team:1`, and each server ships the hook in its app.
