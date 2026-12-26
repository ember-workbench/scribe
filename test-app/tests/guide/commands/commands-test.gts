// Copied from the guide page docs-app/app/templates/palette/commands.md so that the sample runs. Keep the two the same.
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
