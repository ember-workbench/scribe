import { module, test } from 'qunit'
import { setupRenderingTest } from 'ember-qunit'
import { render } from '@ember/test-helpers'
import { ember } from '@harnessed-ts/ember'
import {
  Cheatsheet,
  CommandPalette,
  HistoryPanel,
  PaletteMachine,
  UndoStack,
  messages,
} from '@scribe-ts/palette'
import { CheatsheetHarness, HistoryPanelHarness, PaletteHarness } from '@scribe-ts/test-support'
import { localCommands, notesServer } from './fixtures.ts'
import { translatorOf } from '../helpers/translator.ts'

const G1 = '00000000-0000-4000-8000-0000000000b1'

module('Palette | messages', function (hooks) {
  setupRenderingTest(hooks)

  test('the palette shows the text of the translator', async function () {
    this.owner.register(
      'translator:main',
      translatorOf({
        [messages.noResults.id]: 'Aucun résultat',
        [messages.sectionGoTo.id]: 'Aller à',
      }),
      { instantiate: false },
    )
    const palette = new PaletteMachine({ commands: localCommands() })
    await render(<template><CommandPalette @palette={{palette}} /></template>)
    palette.open()
    const h = new PaletteHarness(ember())
    await h.sections.should.eql(['Aller à', 'App'])
    await h.type('zzz')
    await h.empty.should.equal('Aucun résultat')
  })

  test('the cheatsheet shows the text of the translator', async function () {
    this.owner.register(
      'translator:main',
      translatorOf({ [messages.sectionApp.id]: 'Application' }),
      { instantiate: false },
    )
    const palette = new PaletteMachine({ commands: localCommands() })
    await render(<template><Cheatsheet @palette={{palette}} @mac={{false}} /></template>)
    await new CheatsheetHarness(ember()).sections.should.eql(['Go to', 'Application'])
  })

  test('the history panel shows the refusal of the translator', async function () {
    this.owner.register(
      'translator:main',
      translatorOf({
        [messages.refusalStaleActor.id]:
          'Impossible d’annuler « {title} » : {actor} a changé un objet.',
      }),
      { instantiate: false },
    )
    const { client } = notesServer()
    const undo = new UndoStack({ client })
    await client.run({
      command: 'note.rename',
      arguments: { title: 'A2' },
      context: { note: '1' },
      group: G1,
    })
    undo.push({
      title: 'Rename the note',
      group: G1,
      server: { scope: 'notes:1', group: G1, seq: 1 },
    })
    await client.run({ command: 'note.rename', arguments: { title: 'A3' }, context: { note: '1' } })
    await render(<template><HistoryPanel @undo={{undo}} /></template>)
    const h = new HistoryPanelHarness(ember())
    await h.undo()
    await h.refusal.should.equal(
      'Impossible d’annuler « Rename the note » : ada a changé un objet. Dismiss',
    )
  })
})
