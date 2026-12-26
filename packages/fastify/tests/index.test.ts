import Fastify from 'fastify'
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
import { start } from './conformance/host.ts'

hostSuite('Fastify', () => start())

describe('scribeWrites (Fastify)', () => {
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
    const app = Fastify()
    await app.register(async scope => {
      await scope.register(scribeWrites, { server })
      scope.patch<{ Body: { title: string } }>('/notes/:id', async (request, reply) => {
        const before = rows.get('1') as Row
        const version = Number(request.headers['if-match'] ?? before.version)
        if (version !== before.version) throw new StaleError('note', '1', before.version)
        const after = { ...before, title: request.body.title, version: before.version + 1 }
        rows.set('1', after)
        record('note', before, after)
        return reply.code(request.body.title === 'bad' ? 422 : 200).send(after)
      })
    })
    const patch = (title: string, headers: Record<string, string> = {}) =>
      app.inject({
        method: 'PATCH',
        url: '/notes/1',
        headers: { 'x-command': 'note.rename; scope=notes:1', ...headers },
        payload: { title },
      })
    const ok = await patch('Alpha 2')
    expect(ok.statusCode).toBe(200)
    expect(ok.headers['x-command-seq']).toBe('1')
    const bad = await patch('bad')
    expect(bad.statusCode).toBe(422)
    expect(rows.get('1')?.['title']).toBe('Alpha 2')
    const stale = await patch('Alpha 3', { 'if-match': '1' })
    expect(stale.statusCode).toBe(409)
    expect(stale.json()).toMatchObject({
      errors: [{ code: 'stale', meta: { actor: { id: 'ada' }, seq: 1, version: 2 } }],
    })
    const other = await patch('Alpha 3', { 'if-match': '1', 'x-user': 'bob' })
    expect(other.json()).toMatchObject({
      errors: [{ code: 'stale', meta: { actor: null, seq: null, version: 2 } }],
    })
    await app.close()
  })
})
