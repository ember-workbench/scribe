# Keys and cheatsheet

The palette runs a command when the user presses one of its key bindings. The cheatsheet lists
the keys of the commands of the current page.

## Write a binding

A binding joins key names with `+`, for example `Mod+Shift+K`.

- `Mod` is Command on macOS and iOS, and Control on other systems.
- The other modifiers are `Ctrl`, `Alt` and `Shift`.
- `Cmd` and `Command` mean Meta, `Control` means `Ctrl`, and `Option` means `Alt`.
- `Esc` means `Escape`, and `Return` means `Enter`.
- The case does not matter.
- With `Alt`, Scribe reads the letter from the key code, so `Alt+K` works on macOS.

```ts
import { service } from '@ember/service'
import type RouterService from '@ember/routing/router-service'
import { Command } from '@scribe-ts/palette'

export class GoSettings extends Command {
  static id = 'go.settings'
  static title = 'Go to settings'
  static section = 'go-to'
  static keys = ['Mod+Shift+S']

  @service declare router: RouterService

  run() {
    return this.router.transitionTo('settings')
  }
}
```

`CommandPalette` listens to `keydown` on the document. A press that matches a command opens the
palette on that command. The first step shows, or, with no steps, the command runs.

## The rules

These rules decide which command, if any, a press runs.

1. A press in a text field goes to the field. Only a command with `inFields: true` answers it.
   The fields are `input`, `textarea`, `select` and a `contenteditable` element.
2. A command with a `surface` answers its keys only while that surface holds the focus. See
   [commands](commands.md).
3. A command with `needs` answers only when the context has each key.
4. When two commands have the same binding, the command with more `needs` keys wins.
5. A press does nothing while the palette is open.

## The key that opens the palette

`Mod+K` opens and closes the palette. The `@openKey` argument changes it:

```gts
<CommandPalette @palette={{palette}} @openKey='Mod+/' />
```

In the palette, the arrow keys move the active item, and Enter chooses it. Escape goes one step
back: the previous step, then the command list, then closed. While a command runs, only Escape
works. It closes the palette, and the run continues.

## Show the keys

The palette list shows the first binding of each command: `⌘ K` on macOS and `Ctrl K` on other
systems. The `@mac` argument forces one of the two. `keyLabels('Mod+K', true)` gives `['⌘', 'K']`.

## The cheatsheet

`<Cheatsheet>` shows the commands that the current page allows and that have `keys` and no
`surface`. It groups them by section and shows the first binding of each.

```gts
import { Cheatsheet } from '@scribe-ts/palette'

<template><Cheatsheet @palette={{palette}} /></template>
```

| Argument    | Meaning                                                                 |
| ----------- | ----------------------------------------------------------------------- |
| `@palette`  | The palette. The cheatsheet lists the same command instances. Required. |
| `@contexts` | The context registry. The default is the registry of the page.          |
| `@sections` | More sections, as for the palette.                                      |
| `@mac`      | `true` for ⌘ labels, `false` for Ctrl labels.                           |

With no keyed commands, the cheatsheet shows "No shortcuts on this page".

## Test the cheatsheet

`CheatsheetHarness` gives the section titles and the shortcuts as `title: keys` strings.

```gts
import { module, test } from 'qunit'
import { setupRenderingTest } from 'ember-qunit'
import { render } from '@ember/test-helpers'
import { ember } from '@harnessed-ts/ember'
import { Cheatsheet, CommandRegistry, PaletteMachine, commandContext } from '@scribe-ts/palette'
import { CheatsheetHarness } from '@scribe-ts/test-support'
import { GoSettings, PinNote } from './commands.ts'

module('Cheatsheet', function (hooks) {
  setupRenderingTest(hooks)

  test('shows the keys of the commands that the page allows', async function () {
    const palette = new PaletteMachine({ commands: new CommandRegistry([PinNote, GoSettings]) })
    await render(
      <template>
        <div {{commandContext note='1'}}></div>
        <Cheatsheet @palette={{palette}} @mac={{false}} />
      </template>,
    )
    const h = new CheatsheetHarness(ember())
    await h.sections.should.eql(['Page', 'Go to'])
    await h.shortcuts.should.eql(['Pin the note: Ctrl P', 'Go to settings: Ctrl Shift S'])
  })
})
```
