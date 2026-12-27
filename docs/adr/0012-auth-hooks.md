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
