# Server commands

A command server checks the arguments, runs the command, keeps a log and gives undo. The
palette lists server commands with the local commands. The commands client,
`@scribe-ts/commands-client`, speaks the [command protocol](../servers/protocol.md).

## Create the client

```ts
import { createCommandsClient } from '@scribe-ts/commands-client'

export const client = createCommandsClient({
  baseUrl: '/scribe',
  headers: () => ({ 'x-csrf-token': csrfToken() }),
})
```

| Option    | Meaning                                                                         |
| --------- | ------------------------------------------------------------------------------- |
| `baseUrl` | The mount path of the Scribe routes. Required.                                  |
| `fetch`   | A function that takes one `Request`. The default is the global `fetch`.         |
| `headers` | A function that gives extra headers for each request.                           |
| `backoff` | The wait between two polls of a job. The default doubles from 250 ms up to 5 s. |
| `sleep`   | A function that waits. A test gives one that does not wait.                     |

The client has these methods:

| Method                                | What it does                                           |
| ------------------------------------- | ------------------------------------------------------ |
| `catalog({ context })`                | Gives the commands that the user may run.              |
| `options(command, step, { q, size })` | Gives one page of options for a step.                  |
| `more(next)`                          | Gives the next page of options.                        |
| `run(input)`                          | Runs a command. A job answers with the status 202.     |
| `job(id)`                             | Gives a run now.                                       |
| `wait(run, { signal, onProgress })`   | Polls a run until it is `done` or `failed`.            |
| `history(scope, { size })`            | Gives one page of history for a scope, newest first.   |
| `findEntry(scope, { group, seq })`    | Finds the history entry of a group or of a log number. |
| `undo(entry)` and `redo(entry)`       | Undo or redo a history entry.                          |

An error answer throws a `CommandError`. It has `status`, `errors`, `code` and `stale`.

## Give the client to the palette

```ts
import { PaletteMachine, UndoStack } from '@scribe-ts/palette'

const palette = new PaletteMachine({
  commands: localCommands,
  undo: new UndoStack({ client }),
  server: { client, scope: context => `notes:${context['note'] ?? 1}` },
})
```

When the palette opens, it loads the catalog one time. It sends the context keys of the page,
so the server lists only the commands that match. A catalog error shows in the palette.

The palette makes a command from each catalog entry. It is an instance of `ServerCommand`, a
built-in subclass of `Command`, so keys, ranking and the cheatsheet treat it as a local command.
`localCommands` is the `CommandRegistry` of the local commands.

- The steps come from the `steps` of the entry. A `server` step loads its options from the
  server in pages. A `search` step uses the provider in `server.providers` for its index name.
- A required JSON Schema argument with no step also gets a step. It offers the `enum` values,
  or else the typed text.
- Each value stays text, unless the JSON Schema asks for a number or a boolean.

`scope` gives the log scope of a run, as `<kind>:<id>`. A run with no scope does not go on the
undo stack. See [undo and history](undo-and-history.md).

## Jobs

A long command is a job. The server answers 202, and the palette polls the run with
`client.wait`. The palette shows the progress that the server reports, and the error of a
`failed` job. Escape closes the palette and stops the polls, but the job continues on the
server.

## Send the headers with your own writes

Writes from a command to your own endpoints must carry the command headers, so that the server
logs them. While a command runs, `CommandSession` adds `X-Command`, `X-Command-Group`,
`X-Command-Client-Id` and `If-Match` to each write. Reads get no headers.

```ts
import { CommandSession } from '@scribe-ts/commands-client'

export const session = new CommandSession()
export const request = session.wrap(fetch)
```

Give the same session to the palette with the `session` option. In a WarpDrive request manager,
use `session.handler`.

## Test server commands

`FakeCommandServer` of `@scribe-ts/test-support` speaks the protocol in memory and gives the
`fetch` of the client. `conformanceApp()` gives it the notes app of the protocol.

```gts
import { tracked } from '@glimmer/tracking'
import { module, test } from 'qunit'
import { setupRenderingTest } from 'ember-qunit'
import { render, settled } from '@ember/test-helpers'
import { testId } from '@harnessed-ts/core'
import { ember } from '@harnessed-ts/ember'
import { createCommandsClient } from '@scribe-ts/commands-client'
import { CommandPalette, PaletteMachine } from '@scribe-ts/palette'
import {
  FakeCommandServer,
  PaletteHarness,
  ScribeHarness,
  conformanceApp,
} from '@scribe-ts/test-support'

class Outcome {
  @tracked text = ''
}

module('Server commands', function (hooks) {
  setupRenderingTest(hooks)

  test('the palette loads the options of a step from the server', async function () {
    const server = new FakeCommandServer(conformanceApp())
    const client = createCommandsClient({
      baseUrl: 'http://scribe.test/scribe',
      fetch: server.fetch,
      backoff: { first: 10, max: 40 },
    })
    const outcome = new Outcome()
    const palette = new PaletteMachine({
      server: { client, scope: () => 'notes:1' },
      onResult: (command, result) => {
        outcome.text = `${command.id} ${JSON.stringify(result)}`
      },
    })
    await render(
      <template>
        <CommandPalette @palette={{palette}} /><output data-test-outcome>{{outcome.text}}</output>
      </template>,
    )
    palette.open()
    await settled()
    const h = new PaletteHarness(ember())
    await h.labels.should.include('Open a note')
    await h.choose('Open a note')
    await h.labels.should.eql(['Alpha', 'Beta', 'Gamma'])
    await h.preview.fields.should.eql(['body: one'])
    await h.choose('Beta')
    await h.should.be.absent()
    await ScribeHarness.at(ember(), testId('outcome')).text.should.equal(
      'note.open {"href":"/notes/2"}',
    )
  })
})
```

A render test cannot see the `running` state, because `settled()` waits for the run. Test that
state on `PaletteMachine` in a unit test.
