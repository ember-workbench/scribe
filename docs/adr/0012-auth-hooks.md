# 0012: Host policy hooks

## Status

Proposed (plan, 2026-12-03).

## Decision

- Each command can have `allowed(user, context)`. The catalog lists only allowed commands.
  Run checks it again.
- Adapters: Pundit (Rails), Django permissions, Laravel Gate, and a plain function in every
  stack.
- The host gives the current user. Scribe ships no auth.
- The same hook gives the filters for scoped search keys (ADR 0002).
- The history of a scope has a hook of its own (ADR 0019).
- A hook permits only when it says yes (added on 2026-12-26). An empty answer refuses in each server,
  for example `undefined`, `null`, `nil` or `None`. A value that counts as true permits, because a
  record or a role is a usual answer. A command of Rails and the hook of the history take only `true`.
  A server waits for an asynchronous hook, or it gives an error. With no hook, every user may. A value
  such as `false` in the place of a hook is an error.
- That rule is a part of the contract (Joe Gaudet, the maintainer, decided on 2026-12-27):
  `docs/protocol.md`, "The policy hooks". The languages are different for a value that counts as true,
  so the contract asks only for this: `true` permits, and `false`, nothing and an error refuse. The
  command suite of `@scribe-ts/conformance` has cases for nothing and `false`, and the conformance app
  of each server has hooks that give them. `FakeCommandServer` permits only with `true`.
- The hook of a command has one place in each language, and another place is an error when the host
  registers the command: a static `allowed` in Node, and a method `allowed` and no hook in Rails. PHP
  itself refuses a static `allowed()`. Python reads a hook on the class and on the instance.
- The hook `filter` gives no filter with `null`, `None` or `nil`. On Node, `undefined` is an error,
  because a function with no `return` gives it.
