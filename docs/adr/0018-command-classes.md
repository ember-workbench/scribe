# 0018: Commands are classes in a registry

## Status

Accepted (2026-12-05). It replaces the `defineCommand()` decision of ADR 0008 and the Node,
Next.js and Python lines of ADR 0011.

## Context

In 1.0, the palette and the Node server define a command with `defineCommand({ ... })`: an
object with functions. Python uses an `@command` decorator on a function. Rails and Laravel use
classes. A function in an object cannot get an Ember service, and a list of objects has no
place for shared code. The other Workbench tools use typed classes (Switchyard machines, Real
Enums values). No stack refuses two commands with the same id.

## Decision

- **A command is a class.** Its catalog entry is in static fields: `id`, `title`, `section`,
  `aliases`, `keys`, `needs`, `steps`, and in a server, the argument schema and `undoable`.
  Its work is in instance methods: `run`, `undo`, `allowed`, `options`, and `job` in a server.
- **Static fields, not decorators.** The key registry, the cheatsheet and the catalog read a
  command without an instance. Static fields work the same in the Babel build of an Ember app
  and in `tsc`. Decorators are only for injection (`@service`).
- **A registry in each stack.** `CommandRegistry` in TypeScript, `registry.register` in
  Python, `config.commands` in Rails and `Scribe::commands()` in Laravel. Each refuses a bad
  id and a second command with the same id. The Node registry also refuses a class that has
  both `run` and `job`, and a class that has neither.
- **Instances.** The palette makes one instance of each class. `<CommandPalette>` and
  `<Cheatsheet>` give it the owner of the app, so `@service` works. A server makes a new
  instance for each call (run, options, policy), as Rails and Laravel do. The Node registry
  takes a `create` function, for dependency injection.
- **Server commands.** The commands of the server catalog are instances of `ServerCommand`, a
  built-in subclass. The palette keeps them next to the local instances, so keys, ranking and
  the cheatsheet have one code path. They are not in the registry, because the catalog
  changes with the context of each open.
- **Types.** `Run<typeof PinNote>` gives `context` a string for each key of `needs`, and
  `args` a string for each step. The other context keys are `string | undefined`. The base
  class declares no static fields and no optional hooks: with `noImplicitOverride`, each
  command would need `override` on them. The type of `register()` requires `id` and `title`,
  and checks the hooks.
- **`static schema` in TypeScript.** `static arguments` collides with `Function.arguments`
  (TS2699) when `useDefineForClassFields` is off. The wire attribute stays `arguments`. Ruby,
  Python and PHP keep the name `arguments`.
- **The `options` hook of the palette.** A palette step can leave out `options`. Then the
  palette calls `options(step, q, page)` on the command instance, which can use services.
- **The cheatsheet** takes `@palette`, not `@commands`. It shows the same instances as the
  palette, with their `allowed` hooks.
- **The wire does not change.** The catalog is the same JSON, so `docs/protocol.md` and the
  conformance suite do not change. `FakeCommandServer` keeps its objects: it fakes the wire,
  not the authoring API.

## Consequences

- `defineCommand()` and the Python `@command` decorator are removed. The `@scribe-ts/*`
  packages go to 2.0.0, and `scribe-django` and `scribe-fastapi` get a new major version.
- A host changes each command to a class and puts the classes in a registry. The changelog
  has an example before and after.
