import type { FakeServerConfig } from './types'

const TITLE = { type: 'string', minLength: 1, maxLength: 80 }
const START = [
  { id: '1', title: 'Alpha', body: 'one' },
  { id: '2', title: 'Beta', body: 'two' },
  { id: '3', title: 'Gamma', body: 'three' },
]

/**
 * An answer of a policy hook that is not a boolean. The type of a hook is a boolean, but an app with
 * no type check can give any value.
 */
const untyped = (answer: unknown) => answer as boolean

/**
 * The conformance app of docs/protocol.md, on the fake server. Each real server ships the same
 * app, and the command suite runs against all of them.
 */
export function conformanceApp(): FakeServerConfig {
  return {
    testRoutes: true,
    // The token minting of docs/protocol.md. The suite runner adds the search index `books`.
    tokens: {
      keys: {
        typesense: 'conformance-typesense-key',
        meilisearch: { key: 'conformance-meili-key', uid: '00000000-0000-4000-8000-000000000001' },
        algolia: 'conformance-algolia-key',
      },
      indexes: ['books'],
      filter: user => ({ field: 'owner', op: 'eq', value: user }),
      allowed: (user, provider) =>
        user === 'bob' && provider === 'meilisearch'
          ? untyped(undefined)
          : !(user === 'bob' && provider === 'algolia'),
    },
    scopeOf: () => 'notes:1',
    readsAllHistory: (user, scope) =>
      user === 'ada' || scope === 'team:1' || (scope === 'text:1' && untyped('yes')),
    seed(store) {
      for (const row of START) store.put('note', { ...row, version: 1 })
    },
    commands: [
      {
        id: 'nav.home',
        title: 'Go to the home page',
        section: 'go-to',
        run: () => ({ result: { href: '/' } }),
      },
      {
        id: 'note.create',
        title: 'Create a note',
        arguments: { type: 'object', properties: { title: TITLE }, required: ['title'] },
        undoable: true,
        run: ({ args, store }) => {
          const id = store.nextId('note')
          store.create('note', { id, title: args['title'], body: '' })
          return { result: { id } }
        },
      },
      {
        id: 'note.rename',
        title: 'Rename the note',
        needs: ['note'],
        arguments: { type: 'object', properties: { title: TITLE }, required: ['title'] },
        undoable: true,
        run: ({ args, context, store, ifMatch }) => {
          store.update('note', context['note'] as string, { title: args['title'] }, ifMatch)
        },
      },
      {
        id: 'note.delete',
        title: 'Delete the note',
        needs: ['note'],
        undoable: true,
        allowed: (user, context) =>
          user === 'bob' && context['note'] === '1'
            ? untyped(undefined)
            : !(user === 'bob' && context['note'] === '3'),
        run: ({ context, store, ifMatch }) => {
          store.delete('note', context['note'] as string, ifMatch)
        },
      },
      {
        id: 'note.open',
        title: 'Open a note',
        arguments: { type: 'object', properties: { note: { type: 'string' } }, required: ['note'] },
        steps: [{ name: 'note', title: 'Choose a note', source: 'server', preview: true }],
        options: (_step, q, store) =>
          store
            .all('note')
            .filter(row => String(row['title']).toLowerCase().includes(q.toLowerCase()))
            .map(row => ({
              label: String(row['title']),
              value: row.id,
              kind: 'Note',
              preview: { body: row['body'] },
            })),
        run: ({ args }) => ({ result: { href: `/notes/${String(args['note'])}` } }),
      },
      {
        id: 'note.export',
        title: 'Export the notes',
        run: ({ store }) => ({
          job: [
            { status: 'running', progress: 0.5 },
            { status: 'done', progress: 1, result: { count: store.all('note').length } },
          ],
        }),
      },
      {
        id: 'admin.purge',
        title: 'Delete all notes',
        undoable: true,
        allowed: user => user === 'ada',
        run: ({ store }) => {
          for (const row of store.all('note')) store.delete('note', row.id)
        },
      },
      {
        id: 'policy.none',
        title: 'Run a command whose hook gives nothing',
        allowed: () => untyped(undefined),
      },
    ],
  }
}
