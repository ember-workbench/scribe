---
'@scribe-ts/server': major
---

A policy hook permits only when it says yes. This is for `allowed` of a command, of a search index and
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
- **`scribe-rails`** gives an error for `allowed` with no block. Else it does not change, and
  **`scribe-laravel`** does not change: `nil`, `null` and `false` refused before.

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
