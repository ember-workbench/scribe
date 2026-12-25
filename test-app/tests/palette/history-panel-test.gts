import { module, test } from 'qunit'
import { setupRenderingTest } from 'ember-qunit'
import { render, rerender, settled } from '@ember/test-helpers'
import { role } from '@harnessed-ts/core'
import { ember } from '@harnessed-ts/ember'
import { HistoryPanel, UndoStack } from '@scribe-ts/palette'
import { HistoryPanelHarness, ScribeHarness } from '@scribe-ts/test-support'
import { held, notesServer } from './fixtures.ts'

const G1 = '00000000-0000-4000-8000-0000000000a1'
const G2 = '00000000-0000-4000-8000-0000000000a2'

/** A button of the panel: true when a person can use it. */
class ButtonHarness extends ScribeHarness {
  async enabled(): Promise<boolean> {
    return this.self.isEnabled()
  }
}
const undoButton = () => ButtonHarness.at(ember(), role('button', { name: 'Undo' }))
const redoButton = () => ButtonHarness.at(ember(), role('button', { name: 'Redo' }))

module('Palette | HistoryPanel', function (hooks) {
  setupRenderingTest(hooks)

  test('shows the entries newest first, and undoes and redoes them in one order', async function () {
    const { client } = notesServer()
    const undo = new UndoStack({ client })
    undo.push({
      title: 'Pin the note',
      group: G1,
      local: { undo: () => undefined, redo: () => undefined },
    })
    await client.run({
      command: 'note.rename',
      arguments: { title: 'A2' },
      context: { note: '1' },
      group: G2,
    })
    undo.push({
      title: 'Rename the note',
      group: G2,
      server: { scope: 'notes:1', group: G2, seq: 1 },
    })
    await render(<template><HistoryPanel @undo={{undo}} /></template>)
    const h = new HistoryPanelHarness(ember())
    await h.entries.should.eql(['Rename the note', 'Pin the note'])
    await h.undo()
    await h.entries.should.eql(['Rename the note (undone)', 'Pin the note'])
    await h.undo()
    await h.entries.should.eql(['Rename the note (undone)', 'Pin the note (undone)'])
    await h.canUndo.should.equal(false)
    await h.redo()
    await h.entries.should.eql(['Rename the note (undone)', 'Pin the note'])
  })

  test('shows the stale refusal when a record changed after the entry', async function () {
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
      'Cannot undo "Rename the note". ada changed a record after it. Undo their change first. Dismiss',
    )
    await h.entries.should.eql(['Rename the note'])
    await h.dismiss()
    await h.refusal.should.equal(null)
  })

  test('shows the not-writable refusal', async function () {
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
    await client.undo(G1)
    await render(<template><HistoryPanel @undo={{undo}} /></template>)
    const h = new HistoryPanelHarness(ember())
    await h.undo()
    await h.refusal.should.match(/^Cannot undo "Rename the note" now\./)
  })

  test('says when the history is empty', async function () {
    const undo = new UndoStack()
    await render(<template><HistoryPanel @undo={{undo}} /></template>)
    const h = new HistoryPanelHarness(ember())
    await h.text.should.include('No history')
    await undoButton().enabled.should.equal(false)
    await redoButton().enabled.should.equal(false)
  })

  test('permits Undo and Redo only for an entry, and not while an undo runs', async function () {
    const gate = held()
    const undo = new UndoStack()
    undo.push({ title: 'Pin the note', group: G1, local: { undo: () => gate.promise } })
    undo.push({ title: 'Toggle the theme', group: G2, local: { undo: () => undefined } })
    await render(<template><HistoryPanel @undo={{undo}} /></template>)
    await undoButton().enabled.should.equal(true)
    await redoButton().enabled.should.equal(false)
    await new HistoryPanelHarness(ember()).undo()
    await undoButton().enabled.should.equal(true)
    await redoButton().enabled.should.equal(true)

    // The undo of "Pin the note" waits for the test.
    const running = undo.undo()
    await rerender()
    try {
      await undoButton().enabled.should.equal(false)
      await redoButton().enabled.should.equal(false)
    } finally {
      gate.resolve()
    }
    await running
    await settled()
    await undoButton().enabled.should.equal(false)
    await redoButton().enabled.should.equal(true)
  })
})
