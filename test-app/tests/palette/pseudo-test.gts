// Every built-in string of the palette goes through the translator: with the msgid pseudo-locale,
// each one is wrapped in ⟦…⟧. Only the app data (command titles, keys) stays as written.
import { module, test } from 'qunit'
import { setupRenderingTest } from 'ember-qunit'
import { render } from '@ember/test-helpers'
import { testId } from '@harnessed-ts/core'
import { ember } from '@harnessed-ts/ember'
import { pseudo } from 'msgid'
import {
  Cheatsheet,
  CommandPalette,
  HistoryPanel,
  PaletteMachine,
  UndoStack,
} from '@scribe-ts/palette'
import { PaletteHarness, StringsHarness } from '@scribe-ts/test-support'
import { localCommands } from './fixtures.ts'

const TITLES = ['Toggle the theme', 'Go to settings', 'Choose a label color', 'Read a book']

module('Palette | pseudo-locale', function (hooks) {
  setupRenderingTest(hooks)
  hooks.beforeEach(function () {
    this.owner.register('translator:main', pseudo(), { instantiate: false })
  })

  test('the palette wraps each built-in string', async function () {
    const palette = new PaletteMachine({ commands: localCommands() })
    await render(<template><CommandPalette @palette={{palette}} @mac={{true}} /></template>)
    palette.open()
    const strings = StringsHarness.at(ember(), testId('scribe-palette'))
    await strings.untranslated(...TITLES, '⌘', '⇧', 'J', 'S').should.eql([])
    await new PaletteHarness(ember()).type('zzz')
    await strings.untranslated('zzz').should.eql([])
  })

  test('the cheatsheet wraps each built-in string', async function () {
    const palette = new PaletteMachine({ commands: localCommands() })
    await render(<template><Cheatsheet @palette={{palette}} @mac={{true}} /></template>)
    const strings = StringsHarness.at(ember(), testId('scribe-cheatsheet'))
    await strings.untranslated(...TITLES, '⌘', '⇧', 'J', 'S').should.eql([])
    const none = new PaletteMachine({})
    await render(<template><Cheatsheet @palette={{none}} /></template>)
    await strings.untranslated().should.eql([])
  })

  test('the history panel wraps each built-in string', async function () {
    const undo = new UndoStack()
    await render(<template><HistoryPanel @undo={{undo}} /></template>)
    const strings = StringsHarness.at(ember(), testId('scribe-history'))
    await strings.untranslated().should.eql([])
    undo.push({
      title: 'Pin the note',
      group: '00000000-0000-4000-8000-0000000000c1',
      local: { undo: () => undefined, redo: () => undefined },
    })
    await undo.undo()
    await strings.untranslated('Pin the note').should.eql([])
  })
})
