import { module, test } from 'qunit'
import { setupRenderingTest } from 'ember-qunit'
import { render } from '@ember/test-helpers'
import { ember } from '@harnessed-ts/ember'
import {
  Cheatsheet,
  Command,
  CommandRegistry,
  PaletteMachine,
  commandContext,
  type Section,
} from '@scribe-ts/palette'
import { CheatsheetHarness } from '@scribe-ts/test-support'
import { localCommands } from './fixtures.ts'

class Measure extends Command {
  static id = 'tools.measure'
  static title = 'Measure'
  static section = 'tools'
  static keys = ['Mod+U']
  run() {
    return undefined
  }
}

module('Palette | Cheatsheet', function (hooks) {
  setupRenderingTest(hooks)

  test('shows the keys of the commands of the page, by section', async function () {
    const palette = new PaletteMachine({ commands: localCommands() })
    await render(<template><Cheatsheet @palette={{palette}} @mac={{false}} /></template>)
    const h = new CheatsheetHarness(ember())
    await h.sections.should.eql(['Go to', 'App'])
    await h.shortcuts.should.eql(['Go to settings: Ctrl Shift S', 'Toggle the theme: Ctrl J'])
  })

  test('adds the commands that the context of the page allows', async function () {
    const palette = new PaletteMachine({ commands: localCommands() })
    await render(
      <template>
        <div {{commandContext note="1"}}></div>
        <Cheatsheet @palette={{palette}} @mac={{true}} />
      </template>,
    )
    const h = new CheatsheetHarness(ember())
    await h.sections.should.eql(['Page', 'Go to', 'App'])
    await h.shortcuts.should.include('Pin the note: ⌘ P')
  })

  test('shows a command of a section that is not known, after the known sections', async function () {
    const commands = new CommandRegistry([Measure, ...localCommands()])
    const palette = new PaletteMachine({ commands })
    await render(<template><Cheatsheet @palette={{palette}} @mac={{false}} /></template>)
    const h = new CheatsheetHarness(ember())
    await h.sections.should.eql(['Go to', 'App', 'tools'])
    await h.shortcuts.should.include('Measure: Ctrl U')
  })

  test('takes the sections of @sections, by rank', async function () {
    const commands = new CommandRegistry([...localCommands(), Measure])
    const palette = new PaletteMachine({ commands })
    const sections: Section[] = [
      { id: 'tools', title: 'Tools', rank: 5 },
      { id: 'app', title: 'This app', rank: 50 },
    ]
    await render(
      <template>
        <Cheatsheet @palette={{palette}} @sections={{sections}} @mac={{false}} />
      </template>,
    )
    const h = new CheatsheetHarness(ember())
    await h.sections.should.eql(['Tools', 'Go to', 'This app'])
  })

  test('says when the page has no shortcut, and leaves out a surface command', async function () {
    class Bold extends Command {
      static id = 'text.bold'
      static title = 'Bold'
      static keys = ['Mod+B']
      static surface = 'editor'
      run() {
        return undefined
      }
    }
    const palette = new PaletteMachine({ commands: new CommandRegistry([Bold]) })
    await render(<template><Cheatsheet @palette={{palette}} /></template>)
    const h = new CheatsheetHarness(ember())
    await h.sections.should.eql([])
    await h.text.should.equal('No shortcuts on this page')
  })
})
