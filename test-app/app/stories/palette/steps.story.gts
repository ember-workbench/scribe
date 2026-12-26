// A command with a step: options in pages and the preview pane of the active option.
import { CommandPalette, PaletteMachine } from '@scribe-ts/palette'
import { localCommands } from 'test-app/tests/palette/fixtures'

const commands = localCommands()
const palette = new PaletteMachine({ commands })
palette.start()
palette.open()
const color = commands.get('label.color')
if (color) palette.pick(color)

export const story = { name: 'Palette/Steps and preview' }

export const template = <template>
  <div style="padding: 1rem; background: var(--background); color: var(--foreground)">
    <CommandPalette @palette={{palette}} @inline={{true}} />
  </div>
</template>
