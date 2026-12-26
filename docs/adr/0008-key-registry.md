# 0008: Commands, context and the key registry

## Status

Proposed (plan, 2026-12-03). ADR 0018 replaces the `defineCommand()` decision.

## Decision

- `defineCommand({ id, title, keys, needs, steps, run, undo, allowed })` defines a command
  in a module.
- The `{{command-context}}` modifier gives context values from the DOM to the commands under
  it, for as long as the element is in the DOM.
- A key typed in a field belongs to the field, unless the command sets `inFields`.
- If two commands match a key, the command that needs the most context keys runs.
- A command with a `surface` answers only while that surface has the keys. Two surfaces on
  one page keep their own keys.
- Key labels follow the platform (⌘ on macOS, Ctrl on other platforms).
