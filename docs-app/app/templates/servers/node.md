# Node

`@scribe-ts/server` is the command server for Node. It uses no web framework. It uses the
[command protocol](protocol.md) on the Web `Request` and `Response`. A host adapter connects it
to Express, Fastify, Hono or Next.js.

## Create the server

```ts
import {
  Command,
  CommandRegistry,
  createServer,
  memoryStore,
  record,
  type RunContext,
} from '@scribe-ts/server'

class RenameNote extends Command {
  static id = 'note.rename'
  static title = 'Rename the note'
  static needs = ['note'] as const
  static schema = {
    type: 'object',
    properties: { title: { type: 'string', minLength: 1, maxLength: 80 } },
    required: ['title'],
  }
  static undoable = true

  async run({ args, context, checkVersion }: RunContext<typeof RenameNote>) {
    const before = await notes.find(context.note)
    checkVersion('note', before)
    const after = await notes.update(before, { title: args['title'] })
    record('note', before, after)
  }
}

export const server = createServer({
  store: memoryStore(),
  user: request => currentUser(request),
  reverters: { note: { find, put, remove } },
  commands: new CommandRegistry([RenameNote]),
})
```

This `Command` and this `CommandRegistry` come from `@scribe-ts/server`, not from
`@scribe-ts/palette`. The registry refuses a bad id, a second class with the same id, a class
with no title, and a class with both `run` and `job` or with neither.

| Config option     | Meaning                                                                     |
| ----------------- | --------------------------------------------------------------------------- |
| `commands`        | The `CommandRegistry` of the commands. Required.                            |
| `store`           | The command log. `memoryStore()` or `postgresStore(pool)`. Required.        |
| `user`            | A function of the `Request`. It gives the user (`{ id, name? }`) or `null`. |
| `readsAllHistory` | Who reads the history of a scope. See [Policy hooks](#policy-hooks).        |
| `reverters`       | The reverter of each logged model, for undo and redo.                       |
| `scope`           | The log scope of a write that has no scope in `X-Command`.                  |
| `mount`           | The mount path. The default is `/scribe`.                                   |
| `jobs`            | `background` (the default) or `poll`.                                       |
| `search`          | The indexes of `POST /search-results`.                                      |
| `tokens`          | The configuration of `POST /search-tokens`.                                 |

The static fields of a command are `id`, `title`, `section`, `aliases`, `keys`, `needs`,
`schema`, `steps` and `undoable`. `schema` is the JSON Schema of the arguments, and the catalog
sends it as `arguments`. (A static field with the name `arguments` collides with
`Function.arguments`.) The methods of the instance are `run`, `job`, `allowed` and `options`. The
registry refuses a static `allowed` or `options` in the place of the method. The server checks
the arguments with Ajv before the command runs.

`RunContext<typeof RenameNote>` gives `context.note` the type `string`, because `needs` has
`note`. Write `as const` after `needs`.

## Instances and dependencies

The server makes a new instance of the class for each call: a run, a page of options or a
policy check. The `create` option of the registry makes the instance. Use it to give the
commands their dependencies. A parent class declares them:

```ts
abstract class NoteCommand extends Command {
  declare notes: Notes
}

const commands = new CommandRegistry([RenameNote, OpenNote], {
  create: command => Object.assign(new command(), { notes }),
})
```

The default `create` is `new command()`.

## Steps and options

A step is `{ name, title, source: 'server' | 'search' | 'schema', index?, preview? }`. For the
source `server`, the `options` method gives all options for the typed text. The server cuts them
into pages.

```ts
class OpenNote extends NoteCommand {
  static id = 'note.open'
  static title = 'Open a note'
  static schema = { type: 'object', properties: { note: { type: 'string' } }, required: ['note'] }
  static steps = [
    { name: 'note', title: 'Choose a note', source: 'server' as const, preview: true },
  ]

  options({ q }: OptionsInput) {
    return this.notes
      .all()
      .filter(note => note.title.toLowerCase().includes(q.toLowerCase()))
      .map(note => ({
        label: note.title,
        value: note.id,
        kind: 'Note',
        preview: { body: note.body },
      }))
  }

  run({ args }: RunContext) {
    return { href: `/notes/${args['note']}` }
  }
}
```

## Mount it on a host

Each adapter serves the Scribe routes and has a write wrapper for the routes of your app.

### Express

```ts
import express from 'express'
import { scribe, scribeErrors, scribeWrites } from '@scribe-ts/express'

app.use('/scribe', scribe(server))
app.patch('/notes/:id', express.json(), scribeWrites(server), updateNote)
app.use(scribeErrors(server))
```

`scribeWrites` writes the log row before the answer goes out. So the route must send its answer
with one `res.end()`, as `res.json()` and `res.send()` do. `scribeErrors` changes a `StaleError`
of a route into 409 `stale`.

### Fastify

```ts
import Fastify from 'fastify'
import { scribe, scribeWrites } from '@scribe-ts/fastify'

const app = Fastify()
await app.register(scribe, { server })
await app.register(async scope => {
  await scope.register(scribeWrites, { server })
  scope.patch('/notes/:id', updateNote)
})
```

The `scribe` plugin has the option `mount` (default `/scribe`). `scribeWrites` adds hooks and a
`StaleError` handler to the scope that registers it.

### Hono

```ts
import { Hono } from 'hono'
import { scribe, scribeWrites } from '@scribe-ts/hono'

const app = new Hono()
app.all('/scribe/*', scribe(server))
app.patch('/notes/:id', scribeWrites(server), updateNote)
```

### Next.js

Use the Node.js runtime, because `record()` uses `AsyncLocalStorage`. The adapter does not
depend on `next`.

```ts
// app/scribe/[...path]/route.ts
import { scribeRoutes } from '@scribe-ts/next'
export const { GET, POST } = scribeRoutes(server)

// app/notes/[id]/route.ts
import { logged } from '@scribe-ts/next'
export const PATCH = logged(server, async request => updateNote(request))
```

## The write wrapper and `record()`

The wrapper opens a command from the [protocol headers](protocol.md). Call
`record(model, before, after)` next to each write. `before` is `null` for a create, and `after`
is `null` for a delete. An update keeps only the fields that changed. With no open command, for
example in a job or a console task, `record()` does nothing.

| Answer status  | The wrapper                                  |
| -------------- | -------------------------------------------- |
| 400 or more    | Rolls back the write.                        |
| Another status | Writes the log row and sets `X-Command-Seq`. |

Each logged record has a numeric `version` field. Each write adds one to it. In a command,
`checkVersion(model, row)` throws a `StaleError`, and so 409 `stale`, when `If-Match` names
another version.

For any host that uses the Web `Request` and `Response`, use `server.logged(request, handler)`.
`server.open(request)` gives the parts: `replay`, `run(fn)` and
`finish(status, body, contentType)`. `server.toResponse(error, request)` makes the answer of an
error. With the request, a 409 `stale` answer can name the last writer.

## The log tables and the migration

| Store                 | Use                                                                                                                                                |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `memoryStore()`       | Tests, demos and one-process hosts. Its rollback cannot roll back the writes of your app, so the server reverts the changes through the reverters. |
| `postgresStore(pool)` | Postgres. `pool` is a `pg` pool, or an object with `query()` and `connect()`.                                                                      |

For Postgres, run `LOG_MIGRATION` one time, or copy
`packages/server/migrations/0001_scribe_log.sql` into your migrations.

```ts
import pg from 'pg'
import { LOG_MIGRATION, postgresStore } from '@scribe-ts/server'

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL })
await pool.query(LOG_MIGRATION)
const store = postgresStore(pool)
```

| Table             | Content                                                           |
| ----------------- | ----------------------------------------------------------------- |
| `scribe_scopes`   | The last sequence number of each scope.                           |
| `scribe_commands` | One row for each logged command.                                  |
| `scribe_changes`  | One row for each change, with `before`, `after` and the versions. |
| `scribe_entries`  | The undo state of each history entry.                             |
| `scribe_replays`  | The first answer of a write with a client id, for a retry.        |

## Undo and reverters

Undo and redo write through the reverter of each model. A reverter reads and writes rows with
the code of your app. The server chooses each new version.

```ts
reverters: {
  note: {
    find: id => notes.find(id) ?? null, // the row, or null
    put: row => notes.save(row),        // an insert or an update
    remove: id => notes.delete(id),
  },
}
```

A command can be undone when it has `static undoable = true` and writes through `record()`.

## Jobs

A command with a `job` method is a long command. A job is an async generator. Each `yield`
gives the progress, from 0 to 1. The return value is the result.

```ts
class ExportNotes extends NoteCommand {
  static id = 'note.export'
  static title = 'Export the notes'

  async *job() {
    yield 0.5
    return { count: await this.notes.count() }
  }
}
```

The runs are in the memory of the process.

| `jobs`       | The job                                                                                                                     |
| ------------ | --------------------------------------------------------------------------------------------------------------------------- |
| `background` | Starts at once in the process.                                                                                              |
| `poll`       | Does one step for each `GET` of the run. Use it where work after the answer can stop, for example in a serverless function. |

## Policy hooks

The server has no authentication. The `user` function of the config gives the user. The
command method `allowed(user, context)` is the [policy hook](protocol.md#policy-hooks). The server
also checks it on undo and redo. It can give a promise. An empty answer refuses, also `undefined` from
a hook with no `return`.

```ts
class PurgeNotes extends NoteCommand {
  static id = 'admin.purge'
  static title = 'Delete all notes'

  allowed(user: Actor | null) {
    return user?.id === 'ada'
  }

  run() {
    return this.notes.clear()
  }
}
```

The option `readsAllHistory(user, scope)` decides who reads
[the history of a scope](protocol.md#the-history-of-a-scope). Without it, and when it does not give
`true`, a user reads only the own entries. It can give a promise.

```ts
createServer({
  commands,
  store,
  user,
  readsAllHistory: (user, scope) => projects.isManager(user?.id, scope),
})
```

## The search endpoint

The `search` option serves `POST /search-results`. Each key is the name of an index.

```ts
import { postgresSearch } from '@scribe-ts/server'

const schema = { searchable: ['title', 'author'], facets: ['genre'], sortable: ['year'] }

createServer({
  // …
  search: {
    books: {
      provider: postgresSearch({
        pool,
        indexes: {
          books: {
            table: 'books',
            strategy: 'fts',
            schema: { ...schema, filterable: ['owner'] },
          },
        },
      }),
      schema,
      allowed: user => user !== null,
      filter: user => ({ field: 'owner', op: 'eq', value: user?.id ?? '' }),
    },
  },
})
```

| Field      | Meaning                                                                                  |
| ---------- | ---------------------------------------------------------------------------------------- |
| `provider` | Any `SearchProvider`. See [Postgres search](../search/postgres.md) for `postgresSearch`. |
| `schema`   | The fields that the client can use. The server refuses a query on another field.         |
| `allowed`  | Optional. An empty answer, such as `false`, gives 403.                                   |
| `filter`   | Optional. A policy filter that the server joins to the query with `and`.                 |

A policy filter can use a column that is not in the client `schema`, if the Postgres index
lists it in `filterable`.

## Scoped search tokens

The `tokens` option serves `POST /search-tokens`. The
[protocol page](protocol.md) gives the options.

```ts
createServer({
  // …
  tokens: {
    keys: {
      typesense: process.env.TYPESENSE_SEARCH_KEY,
      meilisearch: { key: process.env.MEILI_SEARCH_KEY, uid: process.env.MEILI_KEY_UID },
      algolia: process.env.ALGOLIA_SEARCH_KEY,
    },
    indexes: ['books'],
    filter: user => ({ field: 'owner', op: 'eq', value: user?.id ?? '' }),
    allowed: user => user !== null,
    ttl: 3600,
  },
})
```

## Indexers

An indexer sends the records of your app to a search engine. `defineIndexer` takes an engine, a
`map` function that makes the document of a record, and a `batchSize` (default 100).

```ts
import { Command, defineIndexer, typesenseEngine } from '@scribe-ts/server'

const books = defineIndexer({
  engine: typesenseEngine({
    url: process.env.TYPESENSE_URL,
    apiKey: process.env.TYPESENSE_ADMIN_KEY,
    collection: 'books',
  }),
  map: book => ({ id: book.id, title: book.title, author: book.author }),
})

await books.upsert([book])
await books.delete([book.id])

class ReindexBooks extends Command {
  static id = 'books.reindex'
  static title = 'Reindex the books'

  job() {
    return books.reindex({ count: () => db.books.count(), batches: size => db.books.batches(size) })
  }
}
```

- The engines are `typesenseEngine`, `meilisearchEngine`, `algoliaEngine`,
  `elasticsearchEngine` (also for OpenSearch) and `pineconeEngine`.
- `pineconeEngine` takes the `embed` and `text` functions of your app. Scribe has no model.
- The engines use `fetch` and an admin key. Use them only on the server.
- `reindex(source)` yields the progress from 0 to 1, so it can be the `job` of a command. The
  source has `count()` and `batches(size)`, an async iterable of arrays of records.
- For Postgres, `tsvectorColumnSql` is the indexer. See [Postgres search](../search/postgres.md).

## Test the server

The conformance suite runs the Node server on each host adapter. See
[conformance](../testing/conformance.md).
