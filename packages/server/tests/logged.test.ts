import { describe, expect, it } from 'vitest'
import { CommandRegistry, createServer, memoryStore, record, type Row } from '../src/index.ts'

const GROUP = '00000000-0000-4000-8000-000000000009'
const CLIENT = '00000000-0000-4000-8000-000000000010'

function host() {
  const rows = new Map<string, Row>([['1', { id: '1', title: 'Alpha', version: 1 }]])
  const server = createServer({
    commands: new CommandRegistry(),
    store: memoryStore(),
    user: () => ({ id: 'ada' }),
    reverters: {
      note: {
        find: id => rows.get(id) ?? null,
        put: row => void rows.set(row.id, row),
        remove: id => void rows.delete(id),
      },
    },
  })
  /** A route of the host: it renames note 1 and records the write. */
  const rename = (title: string, status = 200) => {
    const before = rows.get('1') as Row
    const after = { ...before, title, version: before.version + 1 }
    rows.set('1', after)
    record('note', before, after)
    return new Response(JSON.stringify(after), { status })
  }
  const request = (headers: Record<string, string>) =>
    new Request('http://host/notes/1', { method: 'PATCH', headers })
  return { server, rows, rename, request }
}

describe('record()', () => {
  it('does nothing with no open command', () => {
    expect(() => record('note', null, { id: '1', version: 1 })).not.toThrow()
  })
})

describe('the write wrapper (logged)', () => {
  it('logs a host write and sets X-Command-Seq', async () => {
    const { server, request, rename } = host()
    const response = await server.logged(
      request({ 'x-command': 'note.rename; scope=notes:1', 'x-command-group': GROUP }),
      () => rename('Alpha 2'),
    )
    expect(response.status).toBe(200)
    expect(response.headers.get('x-command-seq')).toBe('1')
    const history = await server.fetch(
      new Request('http://host/scribe/history-entries?filter[scope]=notes:1'),
    )
    const body = (await history.json()) as {
      data: { id: string; attributes: { changes: unknown[] } }[]
    }
    expect(body.data[0]?.id).toBe(GROUP)
    expect(body.data[0]?.attributes.changes).toEqual([
      expect.objectContaining({
        op: 'update',
        before: { title: 'Alpha' },
        after: { title: 'Alpha 2' },
      }),
    ])
  })

  it('logs nothing without X-Command', async () => {
    const { server, request, rename } = host()
    const response = await server.logged(request({}), () => rename('Alpha 2'))
    expect(response.headers.get('x-command-seq')).toBeNull()
  })

  it('rolls back the write of a failed answer through the reverter', async () => {
    const { server, request, rename, rows } = host()
    const response = await server.logged(request({ 'x-command': 'note.rename' }), () =>
      rename('Alpha 2', 422),
    )
    expect(response.status).toBe(422)
    expect(rows.get('1')).toEqual({ id: '1', title: 'Alpha', version: 1 })
  })

  it('answers a retry with the first answer and does not write again', async () => {
    const { server, request, rename, rows } = host()
    const headers = { 'x-command': 'note.rename; scope=notes:1', 'x-command-client-id': CLIENT }
    await server.logged(request(headers), () => rename('Alpha 2'))
    const retry = await server.logged(request(headers), () => rename('Alpha 3'))
    expect(retry.status).toBe(200)
    expect(retry.headers.get('x-command-seq')).toBe('1')
    expect(((await retry.json()) as Row)['title']).toBe('Alpha 2')
    expect(rows.get('1')?.['title']).toBe('Alpha 2')
  })

  it('refuses a malformed header with 400', async () => {
    const { server, request, rename } = host()
    const response = await server.logged(request({ 'if-match': '"2' }), () => rename('X'))
    expect(response.status).toBe(400)
  })
})
