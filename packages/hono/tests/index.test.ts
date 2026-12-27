import { Hono } from 'hono'
import { describe, expect, it } from 'vitest'
import {
  CommandRegistry,
  StaleError,
  createServer,
  memoryStore,
  record,
  type Row,
} from '@scribe-ts/server'
import { hostSuite } from '../../server/tests/conformance/suite.ts'
import { scribeWrites } from '../src/index.ts'
import { app } from './conformance/host.ts'

hostSuite('Hono', async () => {
  const hono = app()
  return { url: 'http://hono/scribe', fetch: request => Promise.resolve(hono.fetch(request)) }
})

describe('scribeWrites (Hono)', () => {
  it('logs a write of a host route, rolls back a failed one, and maps StaleError', async () => {
    const rows = new Map<string, Row>([['1', { id: '1', title: 'Alpha', version: 1 }]])
    const server = createServer({
      commands: new CommandRegistry(),
      store: memoryStore(),
      user: ({ headers }) => ({ id: headers.get('x-user') ?? 'ada' }),
      reverters: {
        note: {
          find: id => rows.get(id) ?? null,
          put: row => void rows.set(row.id, row),
          remove: id => void rows.delete(id),
        },
      },
    })
    const hono = new Hono()
    hono.patch('/notes/:id', scribeWrites(server), async c => {
      const { title } = await c.req.json<{ title: string }>()
      const before = rows.get('1') as Row
      const version = Number(c.req.header('if-match') ?? before.version)
      if (version !== before.version) throw new StaleError('note', '1', before.version)
      const after = { ...before, title, version: before.version + 1 }
      rows.set('1', after)
      record('note', before, after)
      return c.json(after, title === 'bad' ? 422 : 200)
    })
    const patch = (title: string, headers: Record<string, string> = {}) =>
      hono.request('/notes/1', {
        method: 'PATCH',
        headers: { 'x-command': 'note.rename; scope=notes:1', ...headers },
        body: JSON.stringify({ title }),
      })
    const ok = await patch('Alpha 2')
    expect(ok.status).toBe(200)
    expect(ok.headers.get('x-command-seq')).toBe('1')
    expect((await patch('bad')).status).toBe(422)
    expect(rows.get('1')?.['title']).toBe('Alpha 2')
    const stale = await patch('Alpha 3', { 'if-match': '1' })
    expect(stale.status).toBe(409)
    expect(await stale.json()).toMatchObject({
      errors: [{ code: 'stale', meta: { actor: { id: 'ada' }, seq: 1, version: 2 } }],
    })
    const other = await patch('Alpha 3', { 'if-match': '1', 'x-user': 'bob' })
    expect(await other.json()).toMatchObject({
      errors: [{ code: 'stale', meta: { actor: null, seq: null, version: 2 } }],
    })
  })
})
