// The parts and the arguments of the palette that the other files do not check: the run row,
// the empty state, the errors, the ARIA states, the arguments, and the cleanup.
import { module, test } from 'qunit'
import { setupRenderingTest } from 'ember-qunit'
import { render, rerender, settled, triggerKeyEvent } from '@ember/test-helpers'
import { tracked } from '@glimmer/tracking'
import { role, testId } from '@harnessed-ts/core'
import { ember } from '@harnessed-ts/ember'
import {
  Cheatsheet,
  Command,
  CommandPalette,
  CommandRegistry,
  ContextRegistry,
  PaletteMachine,
  commandContext,
  isMac,
  type OptionLoader,
} from '@scribe-ts/palette'
import { CheatsheetHarness, PaletteHarness, ScribeHarness } from '@scribe-ts/test-support'
import { HeldBooks, RunLog, localCommands, slowCommand } from './fixtures.ts'

const mod = () => (isMac() ? { metaKey: true } : { ctrlKey: true })
const chord = (key: string) => (isMac() ? `Meta+${key}` : `Control+${key}`)

/** The combobox of the palette: its ARIA states and its attributes. */
class InputHarness extends ScribeHarness {
  async expanded(): Promise<string | null> {
    return this.self.attribute('aria-expanded')
  }

  async controls(): Promise<string | null> {
    return this.self.attribute('aria-controls')
  }

  async placeholder(): Promise<string | null> {
    return this.self.attribute('placeholder')
  }

  async isReadonly(): Promise<boolean> {
    return (await this.self.attribute('readonly')) !== null
  }
}

/** The dialog of the palette: its ARIA attributes. */
class DialogHarness extends ScribeHarness {
  async modal(): Promise<string | null> {
    return this.self.attribute('aria-modal')
  }
}

/** The page: a key press that does not wait for a run to end. */
class PageHarness extends ScribeHarness {
  /** Presses the key that opens the palette, and waits only for the next render. */
  async openKey(): Promise<void> {
    const init = { key: 'k', ...mod(), bubbles: true, cancelable: true }
    document.body.dispatchEvent(new KeyboardEvent('keydown', init))
    await rerender()
  }
}

/** A value that a test changes, to show or to hide a part of its page. */
class Flag {
  @tracked on = true
}

// A name of an HTML element is not possible here: a template reads it as a component.
const combobox = () => InputHarness.at(ember(), role('combobox'))
const paletteDialog = () => DialogHarness.at(ember(), role('dialog'))
const runsOf = () => ScribeHarness.at(ember(), testId('runs'))
const backdrop = () => ScribeHarness.at(ember(), testId('scribe-palette-backdrop'))

module('Palette | CommandPalette | parts', function (hooks) {
  setupRenderingTest(hooks)

  test('shows the command that runs and its progress, and takes no text', async function () {
    const slow = slowCommand()
    const palette = new PaletteMachine({ commands: new CommandRegistry([slow.command]) })
    await render(<template><CommandPalette @palette={{palette}} /></template>)
    palette.open()
    palette.pick(slow.command)
    await rerender()
    const h = new PaletteHarness(ember())
    try {
      await h.state.should.equal('running')
      await h.running.should.equal('Export the notes')
      await h.labels.should.eql([])
      await h.empty.should.equal(null)
      await combobox().isReadonly.should.equal(true)
      slow.state.api?.progress(0.5)
      await rerender()
      await h.running.should.equal('Export the notes 50%')
      await ScribeHarness.at(
        ember(),
        role('progressbar', { name: 'Progress' }),
      ).should.not.be.absent()
      // The key that opens the palette does not close it while the command runs.
      await new PageHarness(ember()).openKey()
      await h.state.should.equal('running')
    } finally {
      slow.finish()
    }
    await settled()
    await h.should.be.absent()
  })

  test('does not say "No results" while the Search section searches', async function () {
    const provider = new HeldBooks()
    const palette = new PaletteMachine({
      search: { provider, index: 'books', onSelect: () => undefined },
      debounce: 0,
    })
    await render(<template><CommandPalette @palette={{palette}} /></template>)
    palette.open()
    palette.type('dune')
    await rerender()
    const h = new PaletteHarness(ember())
    try {
      await h.empty.should.equal(null)
      await ScribeHarness.at(ember(), role('status', { name: 'Loading' })).should.not.be.absent()
    } finally {
      provider.release()
    }
    await settled()
    await h.labels.should.eql(['Dune'])
    await h.type('zzz')
    await h.empty.should.equal('No results')
  })

  test('shows the error of a step that does not load', async function () {
    const options: OptionLoader = () => Promise.reject(new Error('No colors'))
    class Paint extends Command {
      static id = 'paint'
      static title = 'Paint'
      static steps = [{ name: 'color', title: 'Choose a color', options }]
      run() {
        return undefined
      }
    }
    const palette = new PaletteMachine({ commands: new CommandRegistry([Paint]) })
    await render(<template><CommandPalette @palette={{palette}} /></template>)
    palette.open()
    const h = new PaletteHarness(ember())
    await h.choose('Paint')
    await h.state.should.equal('ready')
    await h.error.should.equal('No colors')
    await h.empty.should.equal(null)
  })

  test('shows no "Show more" in the command list after a step with pages', async function () {
    const palette = new PaletteMachine({ commands: localCommands() })
    await render(<template><CommandPalette @palette={{palette}} /></template>)
    palette.open()
    const h = new PaletteHarness(ember())
    const more = ScribeHarness.at(ember(), role('button', { name: 'Show more' }))
    await h.choose('Choose a label color')
    await more.should.not.be.absent()
    await h.press('Escape')
    await h.state.should.equal('commands')
    await more.should.be.absent()
  })

  test('says if the list is open, and which list the input controls', async function () {
    const palette = new PaletteMachine({ commands: localCommands() })
    await render(<template><CommandPalette @palette={{palette}} /></template>)
    palette.open()
    const h = new PaletteHarness(ember())
    await h.labels.should.include('Toggle the theme')
    await combobox().expanded.should.equal('true')
    await combobox().controls.should.match(/-list$/)
    await h.type('zzz')
    await combobox().expanded.should.equal('false')
    await combobox().controls.should.equal(null)
  })

  test('names the group of a section whose id has a space', async function () {
    class Measure extends Command {
      static id = 'tools.measure'
      static title = 'Measure'
      static section = 'My tools'
      run() {
        return undefined
      }
    }
    const palette = new PaletteMachine({
      commands: new CommandRegistry([...localCommands(), Measure]),
    })
    await render(<template><CommandPalette @palette={{palette}} /></template>)
    palette.open()
    const h = new PaletteHarness(ember())
    await h.sections.should.eql(['Go to', 'App', 'My tools'])
    await ScribeHarness.at(ember(), role('group', { name: 'My tools' })).should.not.be.absent()
    await ScribeHarness.at(ember(), role('group', { name: 'Go to' })).should.not.be.absent()
  })
})

module('Palette | CommandPalette | arguments', function (hooks) {
  setupRenderingTest(hooks)

  test('opens and closes with the key of @openKey', async function () {
    const palette = new PaletteMachine({ commands: localCommands() })
    await render(<template><CommandPalette @palette={{palette}} @openKey="Mod+/" /></template>)
    const h = new PaletteHarness(ember())
    await triggerKeyEvent(document.body, 'keydown', 'K', mod())
    await h.should.be.absent()
    await triggerKeyEvent(document.body, 'keydown', '/', mod())
    await h.state.should.equal('commands')
    await h.press(chord('/'))
    await h.should.be.absent()
  })

  test('shows @placeholder in the input, and the built-in text without it', async function () {
    const palette = new PaletteMachine({ commands: localCommands() })
    const own = new Flag()
    await render(
      <template>
        <CommandPalette @palette={{palette}} @placeholder={{if own.on "Find a note…"}} />
      </template>,
    )
    palette.open()
    await settled()
    await combobox().placeholder.should.equal('Find a note…')
    own.on = false
    await settled()
    await combobox().placeholder.should.equal('Type a command or search…')
  })

  test('is a modal dialog, and a click outside it closes it', async function () {
    const palette = new PaletteMachine({ commands: localCommands() })
    await render(<template><CommandPalette @palette={{palette}} /></template>)
    palette.open()
    await settled()
    await paletteDialog().modal.should.equal('true')
    await backdrop().self.click()
    await new PaletteHarness(ember()).should.be.absent()
  })

  test('shows in the page flow with @inline: not modal, and with nothing behind it', async function () {
    const palette = new PaletteMachine({ commands: localCommands() })
    await render(<template><CommandPalette @palette={{palette}} @inline={{true}} /></template>)
    palette.open()
    await settled()
    await paletteDialog().modal.should.equal('false')
    await backdrop().should.be.absent()
  })

  test('reads the context from the registry of @contexts', async function () {
    const runs = new RunLog()
    const registry = new ContextRegistry()
    const palette = new PaletteMachine({ commands: localCommands(runs) })
    await render(
      <template>
        <CommandPalette @palette={{palette}} @contexts={{registry}} />
        <output data-test-runs>{{runs.text}}</output>
        <section {{commandContext note="7"}}></section>
        <section {{commandContext note="9" registry=registry}}></section>
      </template>,
    )
    await triggerKeyEvent(document.body, 'keydown', 'P', mod())
    await runsOf().text.should.equal('note.pin 9')
  })

  test('answers the key of a surface command only while its surface has the focus', async function () {
    const runs = new RunLog()
    class Bold extends Command {
      static id = 'text.bold'
      static title = 'Bold'
      static keys = ['Mod+B']
      static surface = 'editor'
      static inFields = true
      run() {
        runs.push('text.bold')
      }
    }
    const palette = new PaletteMachine({ commands: new CommandRegistry([Bold]) })
    await render(
      <template>
        <CommandPalette @palette={{palette}} /><output data-test-runs>{{runs.text}}</output>
        <input aria-label="Title" data-test-title />
        <div {{commandContext surface="editor"}}>
          <textarea aria-label="Text" data-test-editor></textarea>
        </div>
      </template>,
    )
    await ScribeHarness.at(ember(), testId('title')).self.press(chord('b'))
    await runsOf().text.should.equal('')
    await ScribeHarness.at(ember(), testId('editor')).self.press(chord('b'))
    await runsOf().text.should.equal('text.bold')
  })
})

module('Palette | cleanup', function (hooks) {
  setupRenderingTest(hooks)

  test('the palette stops its keys when it is destroyed', async function () {
    const palette = new PaletteMachine({ commands: localCommands() })
    const shown = new Flag()
    await render(
      <template>
        {{#if shown.on}}<CommandPalette @palette={{palette}} />{{/if}}
        <output data-test-runs>{{if palette.isOpen "open" "closed"}}</output>
      </template>,
    )
    await triggerKeyEvent(document.body, 'keydown', 'K', mod())
    await runsOf().text.should.equal('open')
    await triggerKeyEvent(document.body, 'keydown', 'K', mod())
    await runsOf().text.should.equal('closed')
    shown.on = false
    await settled()
    await triggerKeyEvent(document.body, 'keydown', 'K', mod())
    await runsOf().text.should.equal('closed')
  })

  test('{{commandContext}} removes its values when its element leaves the page', async function () {
    const palette = new PaletteMachine({ commands: localCommands() })
    const shown = new Flag()
    await render(
      <template>
        {{#if shown.on}}<div {{commandContext note="1"}}></div>{{/if}}
        <Cheatsheet @palette={{palette}} @mac={{false}} />
      </template>,
    )
    const h = new CheatsheetHarness(ember())
    await h.sections.should.eql(['Page', 'Go to', 'App'])
    shown.on = false
    await settled()
    await h.sections.should.eql(['Go to', 'App'])
  })
})
