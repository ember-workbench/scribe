---
'@scribe-ts/server': patch
---

The server checks the user of a run, and the policy of an undo and a redo.

- `GET /command-runs/{id}` gives a run only to the user that started it. For another user, it
  answers 404, as for a run that does not exist. The id of a run is a UUID.
- An undo and a redo check the policy hook of each command of the history entry. A refusal
  answers 403. For a run of another user, the hook gets the context of that run.
- The hook gets an empty context for a run of the same user, for a run with no
  `X-Command-Client-Id`, for a run whose first answer is no longer in the store, and for a write
  of a host route. A command that is not in the registry has no hook.
- The record of a context can be gone, for example after a delete. A hook must not fail when it
  does not find the record.
- The server compares and keeps the id of a user as text. An id that is a number on one request
  and text on the next is one user.
- `LoggedCommand` has an optional `clientId`. The memory store and the Postgres store give it.
  A `CommandStore` of your own that gives it also gives the hook the context of a run.

`scribe-rails`, `scribe-django`, `scribe-fastapi` and `scribe-laravel` make the same checks. Each
route of `scribe-fastapi` uses the `get_user` dependency.
