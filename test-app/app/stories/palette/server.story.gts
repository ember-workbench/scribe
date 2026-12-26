// The commands of the conformance app on the fake command server, and the Search section on
// the fake search provider. "Export the notes" is a job: the palette shows its progress.
import { CommandPalette, PaletteMachine, UndoStack } from '@scribe-ts/palette'
import { books, notesServer } from 'test-app/tests/palette/fixtures'

const { client } = notesServer()
const palette = new PaletteMachine({
  server: { client, scope: () => 'notes:1' },
  undo: new UndoStack({ client }),
  search: { provider: books, index: 'books', onSelect: () => undefined },
})
palette.start()
palette.open({ values: { note: '1' }, surfaces: [] })

export const story = { name: 'Palette/Server commands' }

export const template = <template>
  <div style="padding: 1rem; background: var(--background); color: var(--foreground)">
    <CommandPalette @palette={{palette}} @inline={{true}} />
  </div>
</template>
