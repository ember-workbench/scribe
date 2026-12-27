---
'@scribe-ts/server': major
'@scribe-ts/test-support': major
'@scribe-ts/conformance': major
---

The command protocol says when a policy hook permits (ADR 0012, `docs/protocol.md`). `true` permits.
`false`, nothing and an error refuse. For another value, the server decides: it can permit a value that
its language counts as true, or only `true`.

- **The command suite** of `@scribe-ts/conformance` has cases for this rule. The conformance app of a
  server needs the command `policy.none`, and hooks that give nothing, `false` and a text. The table is
  in `docs/protocol.md`.
- **`FakeCommandServer`** of `@scribe-ts/test-support` has the same rule for `allowed` of a command, of a
  search index and of the tokens. It permits only with `true`.
- **Node**: `CommandRegistry` refuses a command class with a static `allowed` or a static `options`. Make
  it a method of the instance. A static method next to that method is no error.
- **`scribe-rails`** refuses a command class with a method `allowed` and no hook. Give the hook as a block.
- **`scribe-django`** and **`scribe-fastapi`** refuse a class in the place of an `allowed` hook, because
  its instance counts as true. A class with a `__bool__` is a hook, as before.
