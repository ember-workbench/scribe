// The conformance app with the log and the `books` index in Postgres (`SCRIBE_PG_URL`, with
// pgvector). `pnpm conformance` starts it for servers.d/node-postgres.json.
import { createServer } from 'node:http'
import pg from 'pg'
import { BOOKS_SCHEMA } from '../../../conformance/src/index.ts'
import {
  LOG_MIGRATION,
  postgresSearch,
  postgresStore,
  sendWebResponse,
  toWebRequest,
} from '../../src/index.ts'
import { conformanceServer, maySearch } from './app.ts'
import { loadBooks } from './books.ts'

export async function serve(port: number) {
  const pool = new pg.Pool({ connectionString: process.env['SCRIBE_PG_URL'] })
  await pool.query(LOG_MIGRATION)
  await loadBooks(pool, { vector: true })
  const provider = postgresSearch({
    pool,
    indexes: { books: { table: 'books', strategy: 'hybrid', schema: BOOKS_SCHEMA } },
  })
  const app = conformanceServer({
    store: postgresStore(pool),
    reset: async () => {
      await pool.query(
        'TRUNCATE scribe_scopes, scribe_commands, scribe_changes, scribe_entries, scribe_replays',
      )
    },
    search: { books: { provider, schema: BOOKS_SCHEMA, allowed: maySearch } },
  })
  createServer(async (req, res) => {
    await sendWebResponse(res, await app.fetch(await toWebRequest(req, req.url ?? '/')))
  }).listen(port, '127.0.0.1')
}
