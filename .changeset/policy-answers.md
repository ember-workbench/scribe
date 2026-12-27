---
'@scribe-ts/server': major
---

A policy hook permits only when it says yes. This is for `allowed` of a command, of a search index and
of the search tokens. With no hook, every user may, as before.

- **Node**: `undefined` and `null` refuse now, as `false` does. So a hook with no `return` refuses. A
  promise has the same rule after its answer. The policy `filter` of a search index and of the tokens
  can be a promise too.
- **`scribe-fastapi`** waits for an `async def` hook now. It runs on the event loop of the app. This is
  also for the `filter` of a `TokenConfig` and of a `SearchIndex`, and for `reads_all_history`.
- **`scribe-django`** gives an error for an `async def` hook when you register the command, or when you
  make the `TokenConfig` or the `SearchIndex`. Make the hook a plain function.
- **`scribe-rails`** and **`scribe-laravel`** do not change: `nil`, `null` and `false` refused before.

A value that counts as true still permits, for example a record or a role. A command of `scribe-rails`
and the hook of the history take only `true`.

`server.logged()` of the Node server calls the `user` function one time, also for a `stale` error. So
the function can read the body of the request.
