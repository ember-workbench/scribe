---
'@scribe-ts/server': patch
---

`scribe-django` and `scribe-fastapi`: a policy hook must give `True` or `False`.

- `scribe-fastapi` waits for an `async def` hook. This is for `allowed` of a command, and for `allowed`
  and `filter` of a `TokenConfig` and of a `SearchIndex`. The hook runs on the event loop of the app.
- `scribe-django` gives an error for an `async def` hook when you register the command, or when you
  make the `TokenConfig` or the `SearchIndex`. Make the hook a plain function.
- `None` or an empty value refuses, as before. Any other value is now an error, for example `1`, a
  record or a query set with rows. Give `bool(value)`, or a comparison.

The Node server does not change.
