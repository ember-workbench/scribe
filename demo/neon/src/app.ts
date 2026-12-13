// The Scribe demo backend for the marketing page (ADR 0014). It is a Neon Function: the default
// export is a Hono app, and Neon gives `DATABASE_URL`.
//
// - Neon Functions: https://neon.com/docs/compute/functions/overview
// - Hono CORS middleware: https://hono.dev/docs/middleware/builtin/cors
//
// Each visitor of the page has a shelf of books. The page makes a random visitor number and
// sends it as the context key `visitor` and as the `X-Demo-Visitor` header. The history scope
// is `visitor:<number>`, so each visitor sees only their own undo list. The number is not a
// secret: this is a public demo, and a shelf holds only public book titles.
import { Hono } from 'hono'
import { cors } from 'hono/cors'
import type pg from 'pg'
import { scribe } from '../../../packages/hono/src/index.ts'
import {
  createServer,
  defineCommand,
  postgresSearch,
  postgresStore,
  record,
  type Row,
} from '../../../packages/server/src/index.ts'
import { anonymousToken, publicJwks } from './token.ts'

/** The pages that may call the demo. */
export const ORIGINS = [
  'https://joegaudet.com',
  // GitHub Pages also serves the page on http, with no redirect.
  'http://joegaudet.com',
  'http://localhost:4200',
  'http://localhost:5173',
]
/** The most books on one shelf. */
export const SHELF_LIMIT = 25
/** The most writes of one visitor in one minute. */
export const WRITES_PER_MINUTE = 30

interface ShelfItem extends Row {
  visitor: string
  book_id: string
  title: string
  note: string
}

export const BOOK_SCHEMA = {
  searchable: ['title', 'author', 'summary'],
  facets: ['genre', 'author'],
  sortable: ['downloads', 'born'],
  vector: 'embedding',
} as const

const VISITOR = /^\d{1,12}$/

/** The `aud` claim of the Data API tokens. The Data API checks it. */
export const DATA_API_AUDIENCE = 'scribe-demo'

export function createApp(pool: pg.Pool, options: { jwk?: string; origins?: string[] } = {}) {
  const books = postgresSearch({
    pool,
    indexes: {
      // Keyword (Neon BM25) and vector search, mixed with reciprocal rank fusion.
      books: {
        table: 'books',
        strategy: 'hybrid',
        keyword: 'bm25-lakebase',
        tsvector: 'search',
        bm25Index: 'books_search_bm25',
        schema: BOOK_SCHEMA,
      },
      // The same table with plain full-text search, for the provider switch of the page.
      'books-fts': {
        table: 'books',
        strategy: 'fts',
        tsvector: 'search',
        schema: {
          searchable: BOOK_SCHEMA.searchable,
          facets: BOOK_SCHEMA.facets,
          sortable: BOOK_SCHEMA.sortable,
        },
      },
    },
  })

  const shelf = async (visitor: string) =>
    (
      await pool.query<ShelfItem>(
        'SELECT id, visitor, book_id, title, note, version FROM shelf_items WHERE visitor = $1 ORDER BY id',
        [visitor],
      )
    ).rows
  const item = async (db: pg.Pool | pg.PoolClient, id: string) =>
    (
      await db.query<ShelfItem>(
        'SELECT id, visitor, book_id, title, note, version FROM shelf_items WHERE id = $1',
        [id],
      )
    ).rows[0] ?? null
  const own = (row: ShelfItem | null, visitor: string) => {
    if (!row || row.visitor !== visitor) throw new Error('That book is not on your shelf.')
    return row
  }
  const db = (client: unknown) => client as pg.PoolClient

  const server = createServer({
    mount: '/scribe',
    store: postgresStore(pool),
    jobs: 'background',
    user: request => {
      const visitor = request.headers.get('x-demo-visitor') ?? ''
      return VISITOR.test(visitor) ? { id: visitor } : null
    },
    scope: (_command, context) => (context['visitor'] ? `visitor:${context['visitor']}` : null),
    reverters: {
      shelf: {
        find: id => item(pool, id),
        put: async row => {
          const r = row as ShelfItem
          await pool.query(
            `INSERT INTO shelf_items (id, visitor, book_id, title, note, version)
             VALUES ($1, $2, $3, $4, $5, $6)
             ON CONFLICT (id) DO UPDATE SET note = EXCLUDED.note, version = EXCLUDED.version`,
            [r.id, r.visitor, r.book_id, r.title, r.note, r.version],
          )
        },
        remove: async id => void (await pool.query('DELETE FROM shelf_items WHERE id = $1', [id])),
      },
    },
    search: {
      books: { provider: books, schema: BOOK_SCHEMA },
      'books-fts': { provider: books, schema: BOOK_SCHEMA },
    },
    commands: [
      defineCommand({
        id: 'nav.guide',
        title: 'Go to the guide',
        section: 'go-to',
        run: () => ({ href: '/scribe/guide/' }),
      }),
      defineCommand({
        id: 'nav.stories',
        title: 'Go to the stories',
        section: 'go-to',
        run: () => ({ href: '/scribe/stories/' }),
      }),
      defineCommand({
        id: 'nav.github',
        title: 'Go to the GitHub repo',
        section: 'go-to',
        run: () => ({ href: 'https://github.com/ember-workbench/scribe' }),
      }),
      defineCommand({
        id: 'book.open',
        title: 'Read a book on Project Gutenberg',
        aliases: ['read', 'gutenberg'],
        arguments: { type: 'object', properties: { book: { type: 'string' } }, required: ['book'] },
        steps: [
          { name: 'book', title: 'Choose a book', source: 'search', index: 'books', preview: true },
        ],
        run: ({ args }) => ({
          href: `https://www.gutenberg.org/ebooks/${encodeURIComponent(String(args['book']))}`,
        }),
      }),
      defineCommand({
        id: 'shelf.add',
        title: 'Put a book on my shelf',
        aliases: ['add', 'save'],
        keys: ['Mod+Shift+S'],
        needs: ['visitor'],
        undoable: true,
        arguments: {
          type: 'object',
          properties: { book: { type: 'string', minLength: 1, maxLength: 20 } },
          required: ['book'],
        },
        steps: [
          { name: 'book', title: 'Choose a book', source: 'search', index: 'books', preview: true },
        ],
        run: async ({ args, context, client }) => {
          const visitor = String(context['visitor'])
          const { rows } = await db(client).query<{ count: string }>(
            'SELECT count(*) FROM shelf_items WHERE visitor = $1',
            [visitor],
          )
          if (Number(rows[0]?.count ?? 0) >= SHELF_LIMIT)
            throw new Error(`A shelf holds ${SHELF_LIMIT} books.`)
          const book = await db(client).query<{ title: string }>(
            'SELECT title FROM books WHERE id = $1',
            [String(args['book'])],
          )
          const title = book.rows[0]?.title
          if (!title) throw new Error('No such book.')
          const inserted = await db(client).query<ShelfItem>(
            `INSERT INTO shelf_items (visitor, book_id, title, note, version) VALUES ($1, $2, $3, '', 1)
             RETURNING id::text, visitor, book_id, title, note, version`,
            [visitor, String(args['book']), title],
          )
          const after = inserted.rows[0] as ShelfItem
          record('shelf', null, after)
          return { id: after.id, title }
        },
      }),
      defineCommand({
        id: 'shelf.note',
        title: 'Write a note on a book of my shelf',
        needs: ['visitor'],
        undoable: true,
        arguments: {
          type: 'object',
          properties: { item: { type: 'string' }, note: { type: 'string', maxLength: 140 } },
          required: ['item', 'note'],
        },
        steps: [{ name: 'item', title: 'Choose a book of your shelf', source: 'server' }],
        options: async ({ user, q }) =>
          (await shelf(user?.id ?? ''))
            .filter(row => row.title.toLowerCase().includes(q.toLowerCase()))
            .map(row => ({
              label: row.title,
              value: row.id,
              kind: 'Shelf',
              description: row.note,
            })),
        run: async ({ args, context, client, checkVersion }) => {
          const before = own(
            await item(db(client), String(args['item'])),
            String(context['visitor']),
          )
          checkVersion('shelf', before)
          const after = { ...before, note: String(args['note']), version: before.version + 1 }
          await db(client).query('UPDATE shelf_items SET note = $2, version = $3 WHERE id = $1', [
            after.id,
            after.note,
            after.version,
          ])
          record('shelf', before, after)
        },
      }),
      defineCommand({
        id: 'shelf.remove',
        title: 'Take a book off my shelf',
        needs: ['visitor'],
        undoable: true,
        arguments: { type: 'object', properties: { item: { type: 'string' } }, required: ['item'] },
        steps: [{ name: 'item', title: 'Choose a book of your shelf', source: 'server' }],
        options: async ({ user, q }) =>
          (await shelf(user?.id ?? ''))
            .filter(row => row.title.toLowerCase().includes(q.toLowerCase()))
            .map(row => ({ label: row.title, value: row.id, kind: 'Shelf' })),
        run: async ({ args, context, client, checkVersion }) => {
          const before = own(
            await item(db(client), String(args['item'])),
            String(context['visitor']),
          )
          checkVersion('shelf', before)
          await db(client).query('DELETE FROM shelf_items WHERE id = $1', [before.id])
          record('shelf', before, null)
        },
      }),
      defineCommand({
        id: 'shelf.clear',
        title: 'Take all books off my shelf',
        needs: ['visitor'],
        undoable: true,
        run: async ({ context, client }) => {
          const { rows } = await db(client).query<ShelfItem>(
            'DELETE FROM shelf_items WHERE visitor = $1 RETURNING id::text, visitor, book_id, title, note, version',
            [String(context['visitor'])],
          )
          for (const row of rows) record('shelf', row, null)
          return { removed: rows.length }
        },
      }),
      defineCommand({
        id: 'shelf.export',
        title: 'Export my shelf',
        needs: ['visitor'],
        job: async function* ({ context }) {
          const rows = await shelf(String(context['visitor']))
          for (let i = 1; i <= 4; i++) {
            await new Promise(resolve => setTimeout(resolve, 400))
            yield i / 4
          }
          return {
            count: rows.length,
            books: rows.map(row => ({ title: row.title, note: row.note })),
          }
        },
      }),
    ],
  })

  const writes = new Map<string, number[]>()
  const app = new Hono()
  app.use(
    '*',
    cors({
      origin: [...ORIGINS, ...(options.origins ?? [])],
      allowHeaders: [
        'content-type',
        'accept',
        'x-demo-visitor',
        'x-command',
        'x-command-group',
        'x-command-client-id',
        'if-match',
      ],
      exposeHeaders: ['x-command-seq'],
    }),
  )
  // A limit on writes for each visitor. It is in memory, so each instance of the function has
  // its own count. That is enough for a demo.
  app.use('/scribe/*', async (c, next) => {
    if (c.req.method === 'POST' && !c.req.path.endsWith('/search-results')) {
      const key = c.req.header('x-demo-visitor') ?? c.req.header('x-forwarded-for') ?? 'anonymous'
      const now = Date.now()
      const recent = (writes.get(key) ?? []).filter(time => now - time < 60_000)
      if (recent.length >= WRITES_PER_MINUTE)
        return c.json(
          {
            errors: [
              { status: '429', code: 'rate-limited', title: 'Too many writes. Wait one minute.' },
            ],
          },
          429,
        )
      writes.set(key, [...recent, now])
    }
    await next()
  })
  app.all('/scribe/*', scribe(server))
  // The key of the Data API tokens. The Data API reads this JWKS to check them.
  app.get('/.well-known/jwks.json', c =>
    options.jwk ? c.json(publicJwks(options.jwk)) : c.json({ error: 'no key' }, 503),
  )
  app.get('/demo/data-api-token', c =>
    options.jwk
      ? c.json(anonymousToken(options.jwk, { audience: DATA_API_AUDIENCE }))
      : c.json({ error: 'no key' }, 503),
  )
  app.get('/', c => c.json({ name: 'scribe-demo', routes: '/scribe/*' }))
  // The nightly trigger: it empties the shelves and the log. Neon removes each `X-Neon-*`
  // header that a client sends, so this header shows that the call came from the trigger:
  // https://neon.com/docs/compute/functions/triggers/schedule
  app.post('/demo/reset', async c => {
    if (!c.req.header('x-neon-trigger-invocation-id'))
      return c.json({ error: 'not a trigger call' }, 401)
    await pool.query(
      'TRUNCATE shelf_items, scribe_scopes, scribe_commands, scribe_changes, scribe_entries, scribe_replays',
    )
    return c.json({ reset: true })
  })
  return app
}
