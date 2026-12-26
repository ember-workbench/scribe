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
import { logged } from '../src/index.ts'
import { routes } from './conformance/host.ts'

hostSuite('Next.js route handlers', async () => {
  const handlers = routes()
  return {
    url: 'http://next/scribe',
    fetch: request => {
      const handler = handlers[request.method as keyof typeof handlers]
      return handler ? handler(request) : Promise.resolve(new Response(null, { status: 405 }))
    },
  }
})

describe('logged (Next.js)', () => {
  it('logs a write of a route handler, rolls back a failed one, and maps StaleError', async () => {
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
    const PATCH = logged(server, async (request: Request) => {
      const { title } = (await request.json()) as { title: string }
      const before = rows.get('1') as Row
      const version = Number(request.headers.get('if-match') ?? before.version)
      if (version !== before.version) throw new StaleError('note', '1', before.version)
      const after = { ...before, title, version: before.version + 1 }
      rows.set('1', after)
      record('note', before, after)
      return Response.json(after, { status: title === 'bad' ? 422 : 200 })
    })
    const patch = (title: string, headers: Record<string, string> = {}) =>
      PATCH(
        new Request('http://next/notes/1', {
          method: 'PATCH',
          headers: { 'x-command': 'note.rename; scope=notes:1', ...headers },
          body: JSON.stringify({ title }),
        }),
      )
    const ok = await patch('Alpha 2')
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
