// The focus and the keys of the palette dialog: the palette gives the focus back when it closes,
// keeps it while it is open, and leaves the keys of an input method alone.
import { module, test } from 'qunit'
import { setupRenderingTest } from 'ember-qunit'
import { render, settled } from '@ember/test-helpers'
import { on } from '@ember/modifier'
import { modifier } from 'ember-modifier'
import { Button } from '@ember-joinery/ember'
import { role, testId } from '@harnessed-ts/core'
import { ember } from '@harnessed-ts/ember'
import { Command, CommandPalette, CommandRegistry, PaletteMachine, isMac } from '@scribe-ts/palette'
import { PaletteHarness, ScribeHarness } from '@scribe-ts/test-support'
import { RunLog, books, localCommands } from './fixtures.ts'

/** The page: the element that has the focus, and a key that an input method sends. */
class PageHarness extends ScribeHarness {
  /** The label or the text of the element with the focus. `(the page)`: no element has it. */
  async focused(): Promise<string> {
    const active = document.activeElement
    if (!active || active === document.body) return '(the page)'
    return active.getAttribute('aria-label') ?? active.textContent?.trim() ?? ''
  }

  /** Presses a key in the element with the focus while an input method composes text. */
  async compose(key: string): Promise<void> {
    const init = { key, isComposing: true, bubbles: true, cancelable: true }
    document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', init))
    await settled()
  }

  /** Presses a key in a field. The event goes out of the shadow root that has the field. */
  async pressIn(field: HTMLElement | null, init: KeyboardEventInit): Promise<void> {
    field?.focus()
    const event = { ...init, bubbles: true, composed: true, cancelable: true }
    field?.dispatchEvent(new KeyboardEvent('keydown', event))
    await settled()
  }
}

const page = () => new PageHarness(ember())
const button = (name: string) => ScribeHarness.at(ember(), role('button', { name }))
const runsOf = () => ScribeHarness.at(ember(), testId('runs'))

module('Palette | CommandPalette | focus', function (hooks) {
  setupRenderingTest(hooks)

  test('gives the focus back when a command ran and the palette closed', async function () {
    const runs = new RunLog()
    const palette = new PaletteMachine({ commands: localCommands(runs) })
    const open = () => palette.open()
    await render(
      <template>
        <Button {{on "click" open}}>Open</Button>
        <CommandPalette @palette={{palette}} /><output data-test-runs>{{runs.text}}</output>
      </template>,
    )
    await button('Open').self.click()
    const h = new PaletteHarness(ember())
    await h.type('toggle')
    await h.press('Enter')
    await h.should.be.absent()
    await runsOf().text.should.equal('theme.toggle')
    await page().focused.should.equal('Open')

    await button('Open').self.click()
    await h.choose('Toggle the theme')
    await h.should.be.absent()
    await page().focused.should.equal('Open')
  })

  test('gives the focus back after Enter on a hit of the Search section', async function () {
    const runs = new RunLog()
    const palette = new PaletteMachine({
      search: { provider: books, index: 'books', onSelect: hit => void runs.push(`hit ${hit.id}`) },
      debounce: 0,
    })
    const open = () => palette.open()
    await render(
      <template>
        <Button {{on "click" open}}>Open</Button>
        <CommandPalette @palette={{palette}} /><output data-test-runs>{{runs.text}}</output>
      </template>,
    )
    await button('Open').self.click()
    const h = new PaletteHarness(ember())
    await h.type('emma')
    await h.press('Enter')
    await h.should.be.absent()
    await runsOf().text.should.equal('hit 3')
    await page().focused.should.equal('Open')
  })

  test('gives the focus back to the field after the command of a key ran', async function () {
    const runs = new RunLog()
    class SaveNote extends Command {
      static id = 'note.save'
      static title = 'Save the note'
      static keys = ['Mod+S']
      static inFields = true
      run() {
        runs.push('note.save')
      }
    }
    const palette = new PaletteMachine({ commands: new CommandRegistry([SaveNote]) })
    await render(
      <template>
        <CommandPalette @palette={{palette}} /><output data-test-runs>{{runs.text}}</output>
        <input aria-label="Title" data-test-title />
      </template>,
    )
    const field = ScribeHarness.at(ember(), testId('title'))
    await field.self.focus()
    await field.self.press(isMac() ? 'Meta+s' : 'Control+s')
    await new PaletteHarness(ember()).should.be.absent()
    await runsOf().text.should.equal('note.save')
    await page().focused.should.equal('Title')
  })

  test('leaves the focus on the element that the command gave it to', async function () {
    let target: HTMLElement | null = null
    const keep = modifier((element: HTMLElement) => {
      target = element
    })
    class Jump extends Command {
      static id = 'jump'
      static title = 'Go to the target'
      run() {
        target?.focus()
      }
    }
    const palette = new PaletteMachine({ commands: new CommandRegistry([Jump]) })
    const open = () => palette.open()
    await render(
      <template>
        <Button {{on "click" open}}>Open</Button><Button {{keep}}>Target</Button>
        <CommandPalette @palette={{palette}} />
      </template>,
    )
    await button('Open').self.click()
    const h = new PaletteHarness(ember())
    await h.press('Enter')
    await h.should.be.absent()
    await page().focused.should.equal('Target')
  })

  test('keeps the focus in the input after "Show more"', async function () {
    const palette = new PaletteMachine({ commands: localCommands() })
    await render(<template><CommandPalette @palette={{palette}} /></template>)
    palette.open()
    const h = new PaletteHarness(ember())
    await h.choose('Choose a label color')
    await h.showMore()
    await h.labels.should.eql(['Amber', 'Blue', 'Coral', 'Denim'])
    await page().focused.should.equal('Choose a color')
    await h.press('ArrowDown')
    await h.activeItem.should.equal('Blue')
  })
})

module('Palette | CommandPalette | keys of the dialog', function (hooks) {
  setupRenderingTest(hooks)

  test('leaves a key in a field of a shadow root to the field', async function () {
    const runs = new RunLog()
    const palette = new PaletteMachine({ commands: localCommands(runs) })
    let field: HTMLInputElement | null = null
    const shadowField = modifier((element: HTMLElement) => {
      field = document.createElement('input')
      element.attachShadow({ mode: 'open' }).append(field)
    })
    await render(
      <template>
        <CommandPalette @palette={{palette}} /><output data-test-runs>{{runs.text}}</output>
        <div {{shadowField}}></div>
      </template>,
    )
    const key = isMac() ? { key: 'j', metaKey: true } : { key: 'j', ctrlKey: true }
    await page().pressIn(field, key)
    await new PaletteHarness(ember()).should.be.absent()
    await runsOf().text.should.equal('')
  })

  test('Tab keeps the focus in the palette', async function () {
    const palette = new PaletteMachine({ commands: localCommands() })
    await render(
      <template>
        <Button>Before</Button><CommandPalette @palette={{palette}} /><Button>After</Button>
      </template>,
    )
    palette.open()
    const h = new PaletteHarness(ember())
    await h.press('Tab')
    await page().focused.should.equal('Search commands')
    await h.press('Shift+Tab')
    await page().focused.should.equal('Search commands')

    await h.choose('Choose a label color')
    await h.press('Tab')
    await page().focused.should.equal('Show more')
    await button('Show more').self.press('Tab')
    await page().focused.should.equal('Choose a color')
    await h.press('Shift+Tab')
    await page().focused.should.equal('Show more')
  })

  test('Tab leaves the palette that shows in the page flow', async function () {
    const palette = new PaletteMachine({ commands: localCommands() })
    await render(
      <template>
        <CommandPalette @palette={{palette}} @inline={{true}} /><Button>After</Button>
      </template>,
    )
    palette.open()
    const h = new PaletteHarness(ember())
    await h.press('Tab')
    await page().focused.should.equal('After')
  })

  test('Escape on "Show more" goes one step back', async function () {
    const palette = new PaletteMachine({ commands: localCommands() })
    await render(<template><CommandPalette @palette={{palette}} /></template>)
    palette.open()
    const h = new PaletteHarness(ember())
    await h.choose('Choose a label color')
    await h.state.should.equal('ready')
    await button('Show more').self.press('Escape')
    await h.state.should.equal('commands')
    await page().focused.should.equal('Search commands')
  })

  test('leaves the keys to an input method that composes text', async function () {
    const runs = new RunLog()
    const palette = new PaletteMachine({ commands: localCommands(runs) })
    await render(
      <template>
        <CommandPalette @palette={{palette}} /><output data-test-runs>{{runs.text}}</output>
      </template>,
    )
    palette.open()
    const h = new PaletteHarness(ember())
    await h.activeItem.should.equal('Go to settings')
    await page().compose('ArrowDown')
    await h.activeItem.should.equal('Go to settings')
    await page().compose('Enter')
    await h.state.should.equal('commands')
    await runsOf().text.should.equal('')
    await page().compose('Escape')
    await h.state.should.equal('commands')
    await h.press('Enter')
    await h.should.be.absent()
    await runsOf().text.should.equal('go.settings')
  })
})
