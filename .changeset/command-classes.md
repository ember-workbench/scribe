---
'@scribe-ts/palette': major
'@scribe-ts/server': major
---

A command is a class in a `CommandRegistry` (ADR 0018). `defineCommand()` is removed from
`@scribe-ts/palette` and from `@scribe-ts/server`. The wire protocol does not change.

The static fields of the class give the settings of the command. Its methods do the work. The
registry refuses a bad id, a second class with the same id and a class with no title. In the
palette, `@service` works in a command. On the Node server, the `create` option of the registry
gives the dependencies to a new instance for each call.

Before, in the palette:

```ts
export const pin = defineCommand({
  id: 'note.pin',
  title: 'Pin the note',
  needs: ['note'],
  run: ({ context }) => notes.pin(context['note']),
})

const palette = new PaletteMachine({ commands: [pin] })
```

After:

```ts
export class PinNote extends Command {
  static id = 'note.pin'
  static title = 'Pin the note'
  static needs = ['note'] as const

  @service declare notes: NotesService

  run({ context }: Run<typeof PinNote>) {
    return this.notes.pin(context.note)
  }
}

const palette = new PaletteMachine({ commands: new CommandRegistry([PinNote]) })
```

Other changes in the palette:

- `<Cheatsheet>` takes `@palette`, not `@commands`.
- A step can leave out `options`. Then the palette calls the `options(step, q, page)` method of
  the command.
- The commands of the server catalog are instances of `ServerCommand`.

On the Node server, `arguments` is now `static schema`, because a static field with the name
`arguments` collides with `Function.arguments`. The catalog still sends `arguments`.

```ts
class RenameNote extends Command {
  static id = 'note.rename'
  static title = 'Rename the note'
  static needs = ['note'] as const
  static schema = { type: 'object', properties: { title: { type: 'string' } } }
  static undoable = true

  async run({ args, context }: RunContext<typeof RenameNote>) {
    // …
  }
}

createServer({ commands: new CommandRegistry([RenameNote]), store, user })
```

`scribe-django` and `scribe-fastapi` make the same change: a command is a subclass of `Command`,
and `@registry.register` adds it. The `@command` decorator is removed. `scribe-rails` and
`scribe-laravel` keep their command classes, and their registries now refuse a bad id and a
second class with the same id.
