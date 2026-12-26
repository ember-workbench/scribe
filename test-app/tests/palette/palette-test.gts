import { module, test } from 'qunit'
import { setupRenderingTest } from 'ember-qunit'
import { render, settled, triggerKeyEvent } from '@ember/test-helpers'
import { on } from '@ember/modifier'
import { Button } from '@ember-joinery/ember'
import Service, { service } from '@ember/service'
import { ember } from '@harnessed-ts/ember'
import {
  Command,
  CommandPalette,
  CommandRegistry,
  PaletteMachine,
  Recents,
  UndoStack,
  commandContext,
  isMac,
} from '@scribe-ts/palette'
import { role, testId } from '@harnessed-ts/core'
import { PaletteHarness, ScribeHarness } from '@scribe-ts/test-support'
import { RunLog, books, localCommands, notesServer } from './fixtures.ts'

/** The run runs in the page. */
const runsOf = () => ScribeHarness.at(ember(), testId('runs'))
const mod = () => (isMac() ? { metaKey: true } : { ctrlKey: true })

/** The page: the text of the element that has the focus. */
class FocusHarness extends ScribeHarness {
  async focused(): Promise<string | null> {
    return document.activeElement?.textContent?.trim() ?? null
  }
}

module('Palette | CommandPalette', function (hooks) {
  setupRenderingTest(hooks)

  test('is absent while closed, and Mod+K opens it on the ranked sections', async function () {
    const palette = new PaletteMachine({ commands: localCommands() })
    await render(<template><CommandPalette @palette={{palette}} /></template>)
    const h = new PaletteHarness(ember())
    await h.should.be.absent()
    await triggerKeyEvent(document.body, 'keydown', 'K', mod())
    await h.state.should.equal('commands')
    await h.sections.should.eql(['Go to', 'App'])
    await triggerKeyEvent(document.body, 'keydown', 'K', mod())
    await h.should.be.absent()
  })

  test('filters as the user types, moves with the arrows, and runs on Enter', async function () {
    const runs = new RunLog()
    const recents = new Recents()
    const palette = new PaletteMachine({ commands: localCommands(runs), recents })
    await render(
      <template>
        <CommandPalette @palette={{palette}} /><output data-test-runs>{{runs.text}}</output>
      </template>,
    )
    palette.open()
    const h = new PaletteHarness(ember())
    await h.type('paint')
    await h.labels.should.eql(['Choose a label color'])
    await h.type('')
    await h.activeItem.should.equal('Go to settings')
    await h.press('ArrowDown')
    await h.activeItem.should.equal('Toggle the theme')
    await h.press('Enter')
    await h.should.be.absent()
    await settled()
    palette.open()
    await h.sections.should.include('Recent')
    await runsOf().text.should.equal('theme.toggle')
  })

  test('names the input "Search commands"', async function () {
    const palette = new PaletteMachine({ commands: localCommands() })
    await render(<template><CommandPalette @palette={{palette}} /></template>)
    palette.open()
    await settled()
    const input = ScribeHarness.at(ember(), role('combobox', { name: 'Search commands' }))
    await input.should.not.be.absent()
  })

  test('names the input with @label', async function () {
    const palette = new PaletteMachine({ commands: localCommands() })
    await render(
      <template><CommandPalette @palette={{palette}} @label="Search the guide" /></template>,
    )
    palette.open()
    await settled()
    const input = ScribeHarness.at(ember(), role('combobox', { name: 'Search the guide' }))
    await input.should.not.be.absent()
  })

  test('shows the key labels and the kind of each item', async function () {
    const palette = new PaletteMachine({ commands: localCommands() })
    await render(<template><CommandPalette @palette={{palette}} /></template>)
    palette.open()
    const h = new PaletteHarness(ember())
    await h.type('toggle')
    const [item] = await h.items()
    await item!.keys.should.eql(isMac() ? ['⌘', 'J'] : ['Ctrl', 'J'])
  })

  test('walks a step with pages of options and the preview pane', async function () {
    const runs = new RunLog()
    const palette = new PaletteMachine({ commands: localCommands(runs) })
    await render(
      <template>
        <CommandPalette @palette={{palette}} /><output data-test-runs>{{runs.text}}</output>
      </template>,
    )
    palette.open()
    const h = new PaletteHarness(ember())
    await h.choose('Choose a label color')
    await h.state.should.equal('ready')
    await h.stepTitle.should.equal('Choose a label color › Choose a color')
    await h.labels.should.eql(['Amber', 'Blue'])
    await h.preview.fields.should.eql(['name: Amber'])
    await h.press('ArrowDown')
    await h.preview.fields.should.eql(['name: Blue'])
    await h.showMore()
    await h.labels.should.eql(['Amber', 'Blue', 'Coral', 'Denim'])
    const [first] = await h.items()
    await first!.kind.should.equal('Color')
    await h.choose('Coral')
    await h.should.be.absent()
    await runsOf().text.should.equal('label.color coral')
  })

  test('loads step options from the search provider, and goes back on Escape', async function () {
    const palette = new PaletteMachine({ commands: localCommands() })
    await render(<template><CommandPalette @palette={{palette}} /></template>)
    palette.open()
    const h = new PaletteHarness(ember())
    await h.choose('Read a book')
    await h.type('dra')
    await h.labels.should.eql(['Dracula'])
    await h.press('Escape')
    await h.state.should.equal('commands')
    await h.press('Escape')
    await h.should.be.absent()
  })

  test('shows the hits of the Search section', async function () {
    const runs = new RunLog()
    const palette = new PaletteMachine({
      commands: localCommands(),
      search: { provider: books, index: 'books', onSelect: hit => void runs.push(`hit ${hit.id}`) },
      debounce: 0,
    })
    await render(
      <template>
        <CommandPalette @palette={{palette}} /><output data-test-runs>{{runs.text}}</output>
      </template>,
    )
    palette.open()
    const h = new PaletteHarness(ember())
    await h.type('emma')
    await h.sections.should.include('Search')
    await h.choose('Emma')
    await h.should.be.absent()
    await runsOf().text.should.equal('hit 3')
  })

  test('shows an empty state and the error of a run', async function () {
    class Broken extends Command {
      static id = 'broken'
      static title = 'Break things'
      run(): never {
        throw new Error('It broke')
      }
    }
    const palette = new PaletteMachine({ commands: new CommandRegistry([Broken]) })
    await render(<template><CommandPalette @palette={{palette}} /></template>)
    palette.open()
    const h = new PaletteHarness(ember())
    await h.type('zzz')
    await h.empty.should.equal('No results')
    await h.type('break')
    await h.press('Enter')
    await h.error.should.equal('It broke')
  })

  test('runs the command of a key with the context of {{commandContext}}', async function () {
    const runs = new RunLog()
    const palette = new PaletteMachine({ commands: localCommands(runs) })
    await render(
      <template>
        <CommandPalette @palette={{palette}} />
        <output data-test-runs>{{runs.text}}</output>
        <section {{commandContext note="7"}}>
          <label>Title <input /></label>
        </section>
      </template>,
    )
    await triggerKeyEvent(document.body, 'keydown', 'P', mod())
    await runsOf().text.should.equal('note.pin 7')
  })

  test('leaves a key in a text field to the field', async function () {
    const runs = new RunLog()
    const palette = new PaletteMachine({ commands: localCommands(runs) })
    await render(
      <template>
        <CommandPalette @palette={{palette}} />
        <output data-test-runs>{{runs.text}}</output>
        <label>Title <input data-test-title /></label>
      </template>,
    )
    const h = new PaletteHarness(ember())
    const field = PaletteHarness.at(ember(), { type: 'testId', testId: 'title' })
    await field.self.press(isMac() ? 'Meta+j' : 'Control+j')
    await h.should.be.absent()
    await runsOf().text.should.equal('')
  })

  test('gives each command the owner of the app, so @service works', async function () {
    class Shelf extends Service {
      books: string[] = []
    }
    this.owner.register('service:shelf', Shelf)
    const runs = new RunLog()
    class ShelveBook extends Command {
      static id = 'book.shelve'
      static title = 'Shelve the book'
      static keys = ['Mod+Shift+B']
      @service('shelf') declare shelf: Shelf
      run() {
        this.shelf.books.push('Dune')
        runs.push(`shelf: ${this.shelf.books.join(', ')}`)
      }
    }
    const palette = new PaletteMachine({ commands: new CommandRegistry([ShelveBook]) })
    await render(
      <template>
        <CommandPalette @palette={{palette}} /><output data-test-runs>{{runs.text}}</output>
      </template>,
    )
    await triggerKeyEvent(document.body, 'keydown', 'B', { ...mod(), shiftKey: true })
    await runsOf().text.should.equal('shelf: Dune')
  })

  test('lists the server commands, loads their options, and logs an undoable run', async function () {
    const { client } = notesServer()
    const undo = new UndoStack({ client })
    const runs = new RunLog()
    const palette = new PaletteMachine({
      server: { client, scope: () => 'notes:1' },
      undo,
      onResult: (command, result) => void runs.push(`${command.id} ${JSON.stringify(result)}`),
    })
    await render(
      <template>
        <CommandPalette @palette={{palette}} /><output data-test-runs>{{runs.text}}</output>
      </template>,
    )
    palette.open()
    await settled()
    const h = new PaletteHarness(ember())
    await h.labels.should.include('Open a note')
    await h.choose('Open a note')
    await h.labels.should.eql(['Alpha', 'Beta', 'Gamma'])
    await h.preview.fields.should.eql(['body: one'])
    await h.choose('Beta')
    await h.should.be.absent()
    await runsOf().text.should.equal('note.open {"href":"/notes/2"}')

    palette.open({ values: { note: '1' }, surfaces: [] })
    await settled()
    await h.choose('Delete the note')
    await h.should.be.absent()
    palette.open()
    await settled()
    await h.choose('Open a note')
    await h.labels.should.eql(['Beta', 'Gamma'])
    await h.press('Escape')
    await h.press('Escape')
    await undo.undo()
    palette.open()
    await settled()
    await h.choose('Open a note')
    await h.labels.should.eql(['Alpha', 'Beta', 'Gamma'])
  })

  test('gives the focus back when it closes, also when a button opened it', async function () {
    const palette = new PaletteMachine({ commands: localCommands() })
    const open = () => palette.open()
    await render(
      <template>
        <Button {{on "click" open}}>Open</Button><CommandPalette @palette={{palette}} />
      </template>,
    )
    await ScribeHarness.at(ember(), role('button', { name: 'Open' })).self.click()
    const h = new PaletteHarness(ember())
    await h.state.should.equal('commands')
    await h.press('Escape')
    await h.should.be.absent()
    await new FocusHarness(ember()).focused.should.equal('Open')
  })
})
