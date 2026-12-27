# 0070: The Python servers

## Status

Accepted (M10, Python track, 2026-12-03).

## Context

`scribe-django` and `scribe-fastapi` speak the same protocol. Most of the protocol logic does
not need a web framework or an ORM. The docs do not say how a job reports its progress, how a
host write answers a retry, or what the id of a history entry is.

## Decision

- **One core, two copies.** The logic of the protocol is in `_core/` (headers, JSON Schema
  checks, the registry, the service, the log, jobs and token minting). It has no framework
  import. Each package has the same copy, because a third Python package needs a change to
  `scripts/python-check.sh`. A test of `scribe-fastapi` makes sure that the two copies are
  equal. Each stack gives a `Store` (the log tables, the runs and the reverters).
- **A job is a generator function.** It yields its progress (0 to 1) and returns the result.
  The run answers `202`. Django runs a job in a thread (the default) or in Celery. FastAPI
  runs it as a background task. In a job, `ctx.user` is `None`, and `record()` does nothing.
- **The log row is written at the first `record()`,** in the transaction of the write. So a
  write that changes nothing makes no log row, and the FastAPI dependency can set
  `X-Command-Seq` before the endpoint returns.
- **A retry of a host write** (the write wrapper) applies nothing. It answers `200` with
  `{"meta": {"seq": n, "retry": true}}` and the `X-Command-Seq` of the first write. The
  wrapper does not keep the body of the first answer. A retry of a run answers the first run,
  as the protocol says.
- **The id of a history entry** is the group, or `<scope>/<seq>` for a write with no group.
  `seq` has no gaps in its scope, so the scope makes the id unique.
- **Undo and redo check the policy hook** of each command of the entry. A user that may not
  run a command may not undo it.
- **The answers of the policy hooks** (added on 2026-12-26, ADR 0012). A coroutine is never an answer,
  because it is always true. FastAPI waits for an `async` hook, and for an `async` `filter`: the
  service runs in a worker thread, and the hook runs on the event loop of the app. These threads have
  a limit of their own, so a hook can also use the thread pool of the app. Django refuses an
  `async` hook when the host registers the command, or makes the `TokenConfig` or the `SearchIndex`.
  Django reads the setting `SCRIBE` at each request. So an `async` `READS_ALL_HISTORY` or `ACTOR`
  stops each Scribe route with an error, also the catalog and a run.
- **A class is not an `allowed` hook** (added on 2026-12-27). A call of a class gives an instance, and
  an instance counts as true. So it is an error, unless the class has a `__bool__`.
- **A write with no scope** (no scope in `X-Command`, and no `scope` on the command) goes in
  the log with the scope `""`. It is on no undo list.
- **The default reverter** of a model sets `version` itself. A model whose `save()` changes
  `version` needs its own reverter.

## Consequences

- A change to `_core/` is a change to both packages.
- A later `scribe-py` package can hold the core when the gate script lists it.
