# Steps and preview

A command can ask for arguments before it runs. Each argument is a step: the user chooses one
option from a list. A step can also show a preview of the active option.

## Define a step

A step has a `name`, a `title` and `options`. `run` gets the chosen value in `args`, under the
`name`. Write `as const` after `steps`, so that `Run<typeof PaintLabel>` gives `args.color` the
type `string`.

```ts
import { service } from '@ember/service'
import { Command, type OptionLoader, type Run } from '@scribe-ts/palette'
import type LabelsService from '../services/labels.ts'

const COLORS = [
  { name: 'Amber', hex: '#ffbf00' },
  { name: 'Blue', hex: '#0000ff' },
  { name: 'Coral', hex: '#ff7f50' },
  { name: 'Denim', hex: '#1560bd' },
]

// Two colors on each page. The cursor is the index of the first color of the page.
const colors: OptionLoader = async (q, { cursor }) => {
  const all = COLORS.filter(color => color.name.toLowerCase().includes(q.toLowerCase()))
  const start = Number(cursor ?? 0)
  return {
    options: all.slice(start, start + 2).map(color => ({
      label: color.name,
      value: color.name.toLowerCase(),
      kind: 'Color',
      preview: { name: color.name, hex: color.hex },
    })),
    next: start + 2 < all.length ? String(start + 2) : null,
  }
}

export class PaintLabel extends Command {
  static id = 'label.color'
  static title = 'Choose a label color'
  static aliases = ['paint']
  static steps = [
    { name: 'color', title: 'Choose a color', options: colors, preview: true },
  ] as const

  @service declare labels: LabelsService

  run({ args }: Run<typeof PaintLabel>) {
    return this.labels.setColor(args.color)
  }
}
```

A loader gets the typed text and a page object with `cursor` (`null` for the first page) and
`signal`. It gives `options` and `next`: the cursor of the next page, or `null` on the last page.

An option has a `label` and a `value`, and can have a `description`, a short `kind` label and
`preview` data.

## Take the options from a search provider

Give a search provider in place of a function. The palette searches the index for the typed
text.

```ts
export class ReadBook extends Command {
  static id = 'book.read'
  static title = 'Read a book'
  static steps = [
    {
      name: 'book',
      title: 'Choose a book',
      options: { search: scribe.books, index: 'books', perPage: 10 },
    },
  ] as const

  @service declare router: RouterService

  run({ args }: Run<typeof ReadBook>) {
    return this.router.transitionTo('book', args.book)
  }
}
```

By default, the option label is the `title` of the document, else its `name`, else its id. The
value is the hit id, and the preview is a copy of the document. Use `toOption` to make options
in another way. The default `perPage` is 20.

## Take the options from a method

A step can leave out `options`. Then the palette calls the `options(step, q, page)` method of
the command. The method can use the services of the command. It gives one page of options, as a
loader does. The registry refuses a step with no `options` when the command has no `options`
method.

```ts
import { Command, type OptionPage, type Run } from '@scribe-ts/palette'
import type FoldersService from '../services/folders.ts'

export class MoveNote extends Command {
  static id = 'note.move'
  static title = 'Move the note'
  static needs = ['note'] as const
  static steps = [{ name: 'folder', title: 'Choose a folder' }] as const

  @service declare folders: FoldersService

  async options(_step: string, q: string): Promise<OptionPage> {
    const found = await this.folders.search(q)
    return { options: found.map(folder => ({ label: folder.name, value: folder.id })), next: null }
  }

  run({ args, context }: Run<typeof MoveNote>) {
    return this.folders.move(context.note, args.folder)
  }
}
```

## Several steps

The palette shows the steps in order, and runs the command after the last step.

- Enter on an option goes to the next step, or runs the command.
- Escape goes back one step, or from the first step to the command list.
- Typed text filters the options of the current step.
- The "Show more" button loads the next page of options.

The palette states are `closed`, `commands`, `loading`, `ready`, `loading-more` and `running`.
The `data-state` attribute of the palette shows the state.

## The preview pane

A step with `preview: true` shows a pane next to the list, with the `preview` object of the
active option. The pane follows the arrow keys. A value that is not text shows as JSON.

## Test a step

`PaletteHarness` has `stepTitle`, `labels`, `choose` and `showMore`. `h.preview` is the harness
of the preview pane. Its `fields` are `name: value` strings.

```gts
import { module, test } from 'qunit'
import { setupRenderingTest } from 'ember-qunit'
import { render } from '@ember/test-helpers'
import { ember } from '@harnessed-ts/ember'
import { CommandPalette, CommandRegistry, PaletteMachine } from '@scribe-ts/palette'
import { testId } from '@harnessed-ts/core'
import { PaletteHarness, ScribeHarness } from '@scribe-ts/test-support'
import { FoldersService, LabelsService, MoveNote, PaintLabel } from './commands.ts'

module('Steps', function (hooks) {
  setupRenderingTest(hooks)
  hooks.beforeEach(function () {
    this.owner.register('service:labels', LabelsService)
    this.owner.register('service:folders', FoldersService)
  })

  test('a step shows pages of options and a preview', async function () {
    const palette = new PaletteMachine({ commands: new CommandRegistry([PaintLabel]) })
    await render(<template><CommandPalette @palette={{palette}} /></template>)
    palette.open()
    const h = new PaletteHarness(ember())
    await h.choose('Choose a label color')
    await h.state.should.equal('ready')
    await h.stepTitle.should.equal('Choose a label color › Choose a color')
    await h.labels.should.eql(['Amber', 'Blue'])
    await h.preview.fields.should.eql(['name: Amber', 'hex: #ffbf00'])
    await h.press('ArrowDown')
    await h.preview.fields.should.eql(['name: Blue', 'hex: #0000ff'])
    await h.showMore()
    await h.labels.should.eql(['Amber', 'Blue', 'Coral', 'Denim'])
  })

  test('Escape goes back to the command list', async function () {
    const palette = new PaletteMachine({ commands: new CommandRegistry([PaintLabel]) })
    await render(<template><CommandPalette @palette={{palette}} /></template>)
    palette.open()
    const h = new PaletteHarness(ember())
    await h.choose('Choose a label color')
    await h.press('Escape')
    await h.state.should.equal('commands')
    await h.press('Escape')
    await h.should.be.absent()
  })

  test('the options hook of the command gives the options of a step', async function () {
    const folders = this.owner.lookup('service:folders') as FoldersService
    const palette = new PaletteMachine({ commands: new CommandRegistry([MoveNote]) })
    await render(
      <template>
        <CommandPalette @palette={{palette}} />
        <output data-test-moved>{{folders.text}}</output>
      </template>,
    )
    palette.open({ values: { note: '7' }, surfaces: [] })
    const h = new PaletteHarness(ember())
    await h.choose('Move the note')
    await h.labels.should.eql(['Inbox', 'Ideas', 'Archive'])
    await h.type('ar')
    await h.labels.should.eql(['Archive'])
    await h.choose('Archive')
    await h.should.be.absent()
    await ScribeHarness.at(ember(), testId('moved')).text.should.equal('7 → f3')
  })
})
```
