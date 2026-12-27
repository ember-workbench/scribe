// The conformance app of docs/protocol.md on `@scribe-ts/server`. It is a test app: the package
// does not export it, and `X-Test-User` and `POST /test/reset` exist only here.
import {
  Command,
  CommandRegistry,
  createServer,
  memoryStore,
  record,
  type Actor,
  type CommandStore,
  type Context,
  type JobMode,
  type OptionsInput,
  type Row,
  type RunContext,
  type ScribeServerConfig,
  type SearchIndexConfig,
} from '../../src/index.ts'

interface Note extends Row {
  title: string
  body: string
}

const TITLE = { type: 'string', minLength: 1, maxLength: 80 }
const START = [
  { id: '1', title: 'Alpha', body: 'one' },
  { id: '2', title: 'Beta', body: 'two' },
  { id: '3', title: 'Gamma', body: 'three' },
]

/** The notes of the app. The `create` function of the registry gives them to each command. */
class Notes {
  readonly rows = new Map<string, Note>()

  seed() {
    this.rows.clear()
    for (const row of START) this.rows.set(row.id, { ...row, version: 1 })
  }

  all() {
    return [...this.rows.values()].sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }))
  }

  find(id: string) {
    const note = this.rows.get(id)
    if (!note) throw new Error(`No note ${id}`)
    return note
  }

  save(before: Note | null, after: Note) {
    this.rows.set(after.id, after)
    record('note', before, after)
  }

  remove(note: Note) {
    this.rows.delete(note.id)
    record('note', note, null)
  }
}

/**
 * An answer of a policy hook that is not a boolean. The type of a hook is a boolean, but an app with
 * no type check can give any value.
 */
const untyped = (answer: unknown) => answer as boolean

/** The policy hook of the index `books`. For Bob, it gives nothing. */
export const maySearch = (user: Actor | null) => (user?.id === 'bob' ? untyped(undefined) : true)

/** A command that uses the notes of the app. */
abstract class NoteCommand extends Command {
  declare notes: Notes
}

class NavHome extends Command {
  static id = 'nav.home'
  static title = 'Go to the home page'
  static section = 'go-to'
  run() {
    return { href: '/' }
  }
}

class CreateNote extends NoteCommand {
  static id = 'note.create'
  static title = 'Create a note'
  static schema = { type: 'object', properties: { title: TITLE }, required: ['title'] }
  static undoable = true
  run({ args }: RunContext) {
    const ids = [...this.notes.rows.keys()].map(Number)
    const id = String(ids.length === 0 ? 1 : Math.max(...ids) + 1)
    this.notes.save(null, { id, title: String(args['title']), body: '', version: 1 })
    return { id }
  }
}

class RenameNote extends NoteCommand {
  static id = 'note.rename'
  static title = 'Rename the note'
  static needs = ['note'] as const
  static schema = { type: 'object', properties: { title: TITLE }, required: ['title'] }
  static undoable = true
  run({ args, context, checkVersion }: RunContext<typeof RenameNote>) {
    const note = this.notes.find(context.note)
    checkVersion('note', note)
    this.notes.save(note, { ...note, title: String(args['title']), version: note.version + 1 })
  }
}

class DeleteNote extends NoteCommand {
  static id = 'note.delete'
  static title = 'Delete the note'
  static needs = ['note'] as const
  static undoable = true
  allowed(user: Actor | null, context: Context) {
    if (user?.id === 'bob' && context['note'] === '1') return untyped(undefined)
    return !(user?.id === 'bob' && context['note'] === '3')
  }
  run({ context, checkVersion }: RunContext<typeof DeleteNote>) {
    const note = this.notes.find(context.note)
    checkVersion('note', note)
    this.notes.remove(note)
  }
}

class OpenNote extends NoteCommand {
  static id = 'note.open'
  static title = 'Open a note'
  static schema = {
    type: 'object',
    properties: { note: { type: 'string' } },
    required: ['note'],
  }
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
    return { href: `/notes/${String(args['note'])}` }
  }
}

class ExportNotes extends NoteCommand {
  static id = 'note.export'
  static title = 'Export the notes'
  async *job() {
    yield 0.5
    return { count: this.notes.rows.size }
  }
}

class PurgeNotes extends NoteCommand {
  static id = 'admin.purge'
  static title = 'Delete all notes'
  static undoable = true
  allowed(user: Actor | null) {
    return user?.id === 'ada'
  }
  run() {
    for (const note of this.notes.all()) this.notes.remove(note)
  }
}

class NoAnswer extends Command {
  static id = 'policy.none'
  static title = 'Run a command whose hook gives nothing'
  allowed() {
    return untyped(undefined)
  }
  run() {}
}

export interface ConformanceOptions {
  /** The log store. The default is `memoryStore()`. */
  store?: CommandStore
  /** Empties the log store on `POST /test/reset`. The default empties the memory store. */
  reset?(): Promise<void>
  jobs?: JobMode
  search?: Record<string, SearchIndexConfig>
}

/** The conformance app. `fetch` serves the Scribe routes below `/scribe` and `POST /test/reset`. */
export function conformanceServer(options: ConformanceOptions = {}) {
  const notes = new Notes()
  const memory = memoryStore()
  const store = options.store ?? memory
  const resetLog = options.reset ?? (async () => memory.clear())
  notes.seed()

  const config: ScribeServerConfig = {
    mount: '/scribe',
    store,
    jobs: options.jobs ?? 'poll',
    user: request => ({ id: request.headers.get('x-test-user') || 'ada' }),
    scope: () => 'notes:1',
    readsAllHistory: (user, scope) =>
      user?.id === 'ada' || scope === 'team:1' || (scope === 'text:1' && untyped('yes')),
    reverters: {
      note: {
        find: id => notes.rows.get(id) ?? null,
        put: row => void notes.rows.set(row.id, row as Note),
        remove: id => void notes.rows.delete(id),
      },
    },
    ...(options.search ? { search: options.search } : {}),
    tokens: {
      keys: {
        typesense: 'conformance-typesense-key',
        meilisearch: { key: 'conformance-meili-key', uid: '00000000-0000-4000-8000-000000000001' },
        algolia: 'conformance-algolia-key',
      },
      indexes: ['books'],
      filter: user => ({ field: 'owner', op: 'eq', value: user?.id ?? '' }),
      allowed: (user, provider) =>
        user?.id === 'bob' && provider === 'meilisearch'
          ? untyped(undefined)
          : !(user?.id === 'bob' && provider === 'algolia'),
    },
    commands: new CommandRegistry(
      [NavHome, CreateNote, RenameNote, DeleteNote, OpenNote, ExportNotes, PurgeNotes, NoAnswer],
      { create: command => Object.assign(new command(), { notes }) },
    ),
  }
  const server = createServer(config)

  return {
    server,
    async fetch(request: Request): Promise<Response> {
      const url = new URL(request.url)
      if (request.method === 'POST' && url.pathname === '/scribe/test/reset') {
        notes.seed()
        await resetLog()
        return new Response(null, { status: 204 })
      }
      return server.fetch(request)
    },
  }
}
