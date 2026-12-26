// The command suite with the log in Postgres (PGlite in process), and the shipped migration.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { commandCases, httpClient } from '../../conformance/src/index.ts'
import { LOG_MIGRATION, postgresStore, type Queryable } from '../src/index.ts'
import { conformanceServer } from './conformance/app.ts'

const db = new PGlite()
const pool: Queryable & { connect(): Promise<Queryable & { release(): void }> } = {
  query: (text, params) => db.query(text, params as unknown[]),
  // PGlite has one connection, so each "client" is the same connection.
  connect: async () => ({
    query: (text, params) => db.query(text, params as unknown[]),
    release() {},
  }),
}

describe('postgresStore', () => {
  const store = postgresStore(pool)
  const app = conformanceServer({
    store,
    reset: async () => {
      await db.exec(
        'TRUNCATE scribe_scopes, scribe_commands, scribe_changes, scribe_entries, scribe_replays',
      )
    },
  })
  const client = httpClient('http://test/scribe', request => app.fetch(request))

  // PGlite loads a WebAssembly Postgres, which can take more than the default 10 s.
  beforeAll(async () => {
    await db.exec(LOG_MIGRATION)
  }, 60_000)
  beforeEach(async () => {
    await client.request('POST', '/test/reset')
  })

  it('ships the migration as a SQL file', () => {
    const file = readFileSync(
      join(import.meta.dirname, '../migrations/0001_scribe_log.sql'),
      'utf8',
    )
    expect(file).toBe(LOG_MIGRATION)
  })

  it('keeps the sequence numbers gapless in each scope', async () => {
    const tx = await store.open()
    const change = {
      model: 'note',
      objectId: '9',
      op: 'create' as const,
      before: null,
      after: { id: '9', version: 1 },
      versionBefore: null,
      versionAfter: 1,
    }
    const entry = { command: 'x', group: null, actor: null, clientId: null, changes: [change] }
    expect(await tx.append({ ...entry, scope: 'a:1' })).toBe(1)
    expect(await tx.append({ ...entry, scope: 'b:1' })).toBe(1)
    await tx.rollback()
    const next = await store.open()
    expect(await next.append({ ...entry, scope: 'a:1' })).toBe(1)
    await next.commit()
  })

  it('gives the client id of each command of an entry', async () => {
    const clientId = '00000000-0000-4000-8000-000000000010'
    const tx = await store.open()
    const entry = { command: 'x', scope: 'a:1', group: null, actor: { id: 'ada' }, changes: [] }
    await tx.append({ ...entry, clientId })
    await tx.append({ ...entry, clientId: null })
    await tx.commit()
    expect(await store.members('a:1/1')).toMatchObject([{ ...entry, seq: 1, clientId }])
    expect(await store.members('a:1/2')).toMatchObject([{ ...entry, seq: 2, clientId: null }])
  })

  for (const testCase of commandCases()) it(testCase.name, () => testCase.run(client))
})
