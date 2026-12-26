# @scribe-ts/commands-client

The client of the Scribe command protocol ([docs/protocol.md](../../docs/protocol.md)): the
catalog, step options in pages, runs and jobs, history, undo and redo.

Part of [Scribe](https://ember-workbench.dev/scribe/). Not released yet.

## The client

```ts
import { createCommandsClient } from '@scribe-ts/commands-client'

const client = createCommandsClient({ baseUrl: '/scribe' })

const commands = await client.catalog({ context: ['note'] })
const page = await client.options('note.open', 'note', { q: 'alp' })
const more = page.next ? await client.more(page.next) : null

const outcome = await client.run({ command: 'note.export', group: crypto.randomUUID() })
// 201: the run is done. 202: the run is a job. Poll it with backoff.
const run = await client.wait(outcome.run, { onProgress: r => console.log(r.attributes.progress) })

const entry = await client.findEntry('notes:1', { seq: outcome.seq })
if (entry) await client.undo(entry.id)
```

An error answer throws a `CommandError`. Its `code` is the code of the first error (for
example `stale`). For a 409 `stale` error, `stale` has the actor, the sequence and the version.

In a test, give the `fetch` of the fake server of `@scribe-ts/test-support`:

```ts
const server = new FakeCommandServer(conformanceApp())
const client = createCommandsClient({ baseUrl: 'http://test/scribe', fetch: server.fetch })
```

## The headers of the host writes

While a command runs, `CommandSession` adds `X-Command`, `X-Command-Group`,
`X-Command-Client-Id` and `If-Match` to each write of the host (ADR 0010). Reads get no header.

```ts
const session = new CommandSession()
const fetch = session.wrap(globalThis.fetch.bind(globalThis))

await session.run({ id: 'note.rename', scope: 'notes:1', ifMatch: 3 }, () =>
  fetch(new Request('/notes/1', { method: 'PATCH', body })),
)
```

`session.handler` has the shape of a WarpDrive request handler. Put it before the fetch
handler in the request manager. WarpDrive is not a dependency.

## Known limits

- The protocol gives no history entry id in a run. `findEntry()` reads the history of the
  scope and finds the entry of the group, or of the sequence number.
- One command runs at a time in a session.
