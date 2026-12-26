# Commands

A command is one action of the palette. A command is a class: its static fields give its
settings, and its methods do the work. Put the classes in a `CommandRegistry`, and give the
registry to the palette. The palette lists the commands that the current page allows.

`@scribe-ts/palette` and `@scribe-ts/server` each export a different `Command` class and
`CommandRegistry`. This page uses the browser ones of `@scribe-ts/palette`. For the server ones,
see [the Node server page](../servers/node.md).

## Write a command

```ts
import { service } from '@ember/service'
import { Command, CommandRegistry, type Run, type Undo } from '@scribe-ts/palette'
import type NotesService from '../services/notes.ts'

export class PinNote extends Command {
  static id = 'note.pin'
  static title = 'Pin the note'
  static aliases = ['favorite']
  static keys = ['Mod+P']
  static needs = ['note'] as const

  @service declare notes: NotesService

  run({ context }: Run<typeof PinNote>) {
    return this.notes.pin(context.note)
  }

  undo(_result: unknown, { context }: Undo<typeof PinNote>) {
    return this.notes.unpin(context.note)
  }
}

export const commands = new CommandRegistry([PinNote])
```

```ts
const palette = new PaletteMachine({ commands })
```

The `id` must start with a letter and have only letters, digits, dots, hyphens and underscores.
The registry refuses a bad id, a second class with the same id and a class with no title.

| Static field | Meaning                                                                                 |
| ------------ | --------------------------------------------------------------------------------------- |
| `id`         | The identity of the command. Required.                                                  |
| `title`      | The text in the list. Required.                                                         |
| `section`    | The id of the section. The default is `app`, or `page` when the command has `needs`.    |
| `aliases`    | Extra words that the scorer matches.                                                    |
| `keys`       | Key bindings. See [keys and cheatsheet](keys-and-cheatsheet.md).                        |
| `needs`      | The context keys that the command needs.                                                |
| `surface`    | The command answers its keys only while this surface holds the focus.                   |
| `inFields`   | The keys also work in a text field.                                                     |
| `steps`      | The arguments that the palette asks for. See [steps and preview](steps-and-preview.md). |

| Method                   | Meaning                                                                                     |
| ------------------------ | ------------------------------------------------------------------------------------------- |
| `run(api)`               | Does the work. Required.                                                                    |
| `undo(result, api)`      | Reverts the run. See [undo and history](undo-and-history.md).                               |
| `allowed(context)`       | The policy of the host. `false` hides the command.                                          |
| `options(step, q, page)` | The options of a step that has no `options`. See [steps and preview](steps-and-preview.md). |

Write `as const` after `needs` and `steps`. Then `Run<typeof PinNote>` gives `context.note`
and the value of each step the type `string`. The other context keys are `string | undefined`.

## Services and shared code

The palette makes one instance of each class. `<CommandPalette>` and `<Cheatsheet>` give each
instance the owner of the app, so `@service` works in a command. Without these components, for
example in a unit test, give the owner yourself:

```ts
import { setOwner } from '@ember/owner'

palette.adopt(command => setOwner(command, owner))
```

A parent class holds the settings and the code that its subclasses share. A subclass gets the
static fields of its parent:

```ts
abstract class NoteCommand extends Command {
  static needs = ['note'] as const
  static section = 'notes'
  @service declare notes: NotesService
}

export class ArchiveNote extends NoteCommand {
  static id = 'note.archive'
  static title = 'Archive the note'
  run({ context }: Run<typeof ArchiveNote>) {
    return this.notes.archive(context.note)
  }
}
```

`commands.register(ArchiveNote)` adds a class later. The palette shows it at the next render.

## What `run` gets

`run` gets one object:

- `args`: the chosen value of each step as a string, by step name.
- `context`: the context values of the page.
- `signal`: an `AbortSignal`. It aborts when the user closes the palette.
- `progress(value)`: shows the progress of a long run, from 0 to 1.
- `group`: a UUID for the user action.
- `logged(entry)`: tells the palette that the server log has the run.

The return value goes to `undo()` and to the `onResult` option of the palette.

## Give context from the DOM

A command with `needs` shows only when the context has each key. The `commandContext` modifier
of `@scribe-ts/palette` gives context values while its element is in the DOM.

```gts
import { commandContext } from '@scribe-ts/palette'

<template>
  <article {{commandContext note=@note.id}}>
    <h2>{{@note.title}}</h2>
  </article>
</template>
```

The values are strings. A `null` or `undefined` value is not set. When two elements give the
same key, the deeper element wins.

With `surface`, the element gives its values and its surface name only while it holds the focus:

```gts
<div {{commandContext surface='editor' note=@note.id}}>…</div>
```

## Sections

The palette groups the list in sections. A lower rank comes first.

| Id       | Title  | Rank |
| -------- | ------ | ---- |
| `recent` | Recent | 0    |
| `page`   | Page   | 10   |
| `go-to`  | Go to  | 20   |
| `search` | Search | 30   |
| `app`    | App    | 40   |

With no text, the recent commands come first. With text, a fuzzy scorer ranks the commands,
and the Search section hits come after them. A title match scores higher than an alias match,
and a recent command scores higher.

Use the `sections` option to add a section or to change a title or a rank. A section with a
built-in `id` replaces the built-in section.

```ts
import { PaletteMachine, type Section } from '@scribe-ts/palette'

const sections: Section[] = [{ id: 'billing', title: 'Billing', rank: 25 }]

const palette = new PaletteMachine({ commands, sections })
```

A command with an unknown `section` still shows. That section has its id as its title and
comes after the known sections.

## Recents and the Search section

`Recents` keeps the ids of the last commands that the user ran, newest first. The default
limit is 5. Give a `storageKey` to keep them in `localStorage`.

```ts
import { PaletteMachine, Recents } from '@scribe-ts/palette'

const palette = new PaletteMachine({
  commands,
  recents: new Recents({ storageKey: 'palette-recents' }),
  search: {
    provider: scribe.books,
    index: 'books',
    onSelect: hit => router.transitionTo('book', hit.id),
  },
})
```

The Search section searches for the typed text 150 ms after the last key. The `debounce`
option changes this wait. The default `perPage` of `search` is 5.

## Test a command

```gts
import { module, test } from 'qunit'
import { setupRenderingTest } from 'ember-qunit'
import { render, settled } from '@ember/test-helpers'
import { ember } from '@harnessed-ts/ember'
import { testId } from '@harnessed-ts/core'
import { CommandPalette, PaletteMachine } from '@scribe-ts/palette'
import { PaletteHarness, ScribeHarness } from '@scribe-ts/test-support'
import { NotesService, commands } from './commands.ts'

module('Commands', function (hooks) {
  setupRenderingTest(hooks)
  hooks.beforeEach(function () {
    this.owner.register('service:notes', NotesService)
  })

  test('a command that needs a note shows only with a note', async function () {
    const palette = new PaletteMachine({ commands })
    await render(<template><CommandPalette @palette={{palette}} /></template>)
    const h = new PaletteHarness(ember())
    palette.open()
    await settled()
    await h.labels.should.eql([])
    palette.close()
    palette.open({ values: { note: '1' }, surfaces: [] })
    await settled()
    await h.sections.should.eql(['Page'])
    await h.labels.should.eql(['Pin the note'])
  })

  test('the run uses the notes service', async function () {
    const notes = this.owner.lookup('service:notes') as NotesService
    const palette = new PaletteMachine({ commands })
    await render(
      <template>
        <CommandPalette @palette={{palette}} />
        <output data-test-pinned>{{notes.text}}</output>
      </template>,
    )
    palette.open({ values: { note: '7' }, surfaces: [] })
    await new PaletteHarness(ember()).choose('Pin the note')
    await ScribeHarness.at(ember(), testId('pinned')).text.should.equal('7')
  })
})
```
