// Copied from the guide page docs-app/app/templates/palette/keys-and-cheatsheet.md so that the sample runs. Keep the two the same.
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
        <div {{commandContext note="1"}}></div>
        <Cheatsheet @palette={{palette}} @mac={{false}} />
      </template>,
    )
    const h = new CheatsheetHarness(ember())
    await h.sections.should.eql(['Page', 'Go to'])
    await h.shortcuts.should.eql(['Pin the note: Ctrl P', 'Go to settings: Ctrl Shift S'])
  })
})
