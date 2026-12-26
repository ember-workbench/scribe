# @scribe-ts/server

## 2.0.0

### Major Changes

- 5882fc0: A command is a class in a `CommandRegistry` (ADR 0018). `defineCommand()` is removed from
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

### Patch Changes

- dfd7456: Fixes from a polish round.

  - A hybrid query with facets works on Postgres. Before, each such query gave 422.
  - The write wrapper passes an answer with no body (204). Before, it gave 500 after the commit.
  - Two requests with one `X-Command-Client-Id` at the same time apply the write only once. `saveReplay` of a `CommandStore` must throw when another request already kept a reply.
  - A job starts after the commit. The status in the 202 answer is always `queued`.
  - `postgresStore` gives its client back when `BEGIN` fails, and gives it back only once.
  - `sendWebResponse` sends each `Set-Cookie` header.
  - A security fix for the policy filter of a Typesense token.
  - A filter, a semantic part, a cursor or a path with a wrong shape gives 422, the first page or 404, and not 500.

- @scribe-ts/core@2.0.0
  - @scribe-ts/protocol@2.0.0

## 1.1.0

### Patch Changes

- f035e34: The homepage and the docs links are now on https://ember-workbench.dev/.
- f26889d: Publish through OIDC trusted publishing only, with the Ember Workbench release kit. Each version from this release on has npm provenance.
- Updated dependencies [f035e34]
- Updated dependencies [f26889d]
  - @scribe-ts/core@1.1.0
  - @scribe-ts/protocol@1.1.0

## 1.0.0

### Major Changes

- 577d3e7: The first release of Scribe: one search component with eight providers, a command palette with
  undo and history, and command servers for Node, Rails, Django, FastAPI and Laravel.

### Patch Changes

- Updated dependencies [577d3e7]
  - @scribe-ts/core@1.0.0
  - @scribe-ts/protocol@1.0.0
