# Undo and history

The palette keeps one undo stack for local and server undos, newest first. The history panel
shows the stack and the reason for each refused undo.

## The undo stack

Create one `UndoStack` and give it to the palette with the `undo` option. For server commands,
give the stack the commands client.

```ts
import { PaletteMachine, UndoStack } from '@scribe-ts/palette'

export const undo = new UndoStack({ client })

export const palette = new PaletteMachine({
  commands: localCommands,
  undo,
  server: { client, scope: () => 'notes:1' },
})
```

After a run, the palette adds entries to the stack:

- A local command with an `undo` method adds a local part. `undo` gets the return value of
  `run` and the context. Redo calls `run` again.
- An `undoable` server command adds a server part when the run has a scope and a log number.
- Parts of the same user action have the same `group` and make one entry.

To add an entry yourself, call `undo.push({ title, group, local, server })`.

## Undo and redo

```ts
await undo.undo() // the newest entry that is not undone
await undo.redo() // the oldest undone entry above the done ones
```

Both methods give `true` when the undo or redo happened, else `false`. The stack has `entries`,
`canUndo`, `canRedo`, `busy` and `refusal`. A new action drops the undone entries, so the user
cannot redo them after that.

For a server part, the client finds the history entry of the group with `client.findEntry`,
then calls `client.undo` or `client.redo`. The server reverts all
commands of the group, newest change first. A user always reads the own entries, so this needs no
setting on the server.

## Refusals

When the server refuses an undo, the stack keeps the entry and sets `refusal`. A refusal has a
`reason`:

| Reason         | Meaning                                                                |
| -------------- | ---------------------------------------------------------------------- |
| `stale`        | A record changed after the entry. The server answered 409 `stale`.     |
| `not-writable` | The server cannot do it now. For example, the entry is already undone. |
| `failed`       | A local undo threw an error, or the client failed.                     |

The server can refuse an undo with 403, for example when the group has a command that the user may
not undo. Then the reason is `failed`, and the `message` is the text of the server.

A `stale` refusal also has the `actor` that changed the record and the `version`. The `actor` is
null when the user may not [read that write](../servers/protocol.md#the-history-of-a-scope). Call
`undo.dismiss()` to clear the refusal.

## The history panel

```gts
import { HistoryPanel } from '@scribe-ts/palette'

<template><HistoryPanel @undo={{undo}} /></template>
```

The panel shows the entries, newest first, with Undo and Redo buttons, and marks undone
entries. For a refusal, it shows an alert with the `refusalText` text and a Dismiss button. With
no entries, it says that there is no history.

## Test the history panel

`HistoryPanelHarness` has `entries`, `undo`, `redo`, `canUndo`, `refusal` and `dismiss`. This
test uses a local part and a server part that the fake server logs.

```gts
import { module, test } from 'qunit'
import { setupRenderingTest } from 'ember-qunit'
import { render } from '@ember/test-helpers'
import { ember } from '@harnessed-ts/ember'
import { createCommandsClient } from '@scribe-ts/commands-client'
import { HistoryPanel, UndoStack } from '@scribe-ts/palette'
import { FakeCommandServer, HistoryPanelHarness, conformanceApp } from '@scribe-ts/test-support'

const G1 = '00000000-0000-4000-8000-0000000000a1'
const G2 = '00000000-0000-4000-8000-0000000000a2'

module('History panel', function (hooks) {
  setupRenderingTest(hooks)

  test('undoes and redoes the entries in one order', async function () {
    const server = new FakeCommandServer(conformanceApp())
    const client = createCommandsClient({
      baseUrl: 'http://scribe.test/scribe',
      fetch: server.fetch,
    })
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
    await h.canUndo.should.equal(false)
    await h.redo()
    await h.entries.should.eql(['Rename the note (undone)', 'Pin the note'])
  })

  test('shows why a stale undo is refused', async function () {
    const server = new FakeCommandServer(conformanceApp())
    const client = createCommandsClient({
      baseUrl: 'http://scribe.test/scribe',
      fetch: server.fetch,
    })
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
    await h.refusal.should.match(/^Cannot undo "Rename the note"\. ada changed a record after it\./)
    await h.entries.should.eql(['Rename the note'])
    await h.dismiss()
    await h.refusal.should.equal(null)
  })
})
```

## What the server does

The server keeps one log row for each command, and one change row for each record that the
command wrote. A change row has the values before and after, and the versions. An undo checks
that each record is still at its logged version. If not, the server refuses the undo with 409
`stale`. See the page of your [server](../servers/protocol.md).
