import { beforeEach, describe, expect, it } from 'vitest'
import { createCommandsClient } from '@scribe-ts/commands-client'
import { FakeCommandServer, conformanceApp } from '@scribe-ts/test-support'
import { UndoStack } from '../src/undo-stack.ts'

let server: FakeCommandServer
let client: ReturnType<typeof createCommandsClient>
const G1 = '00000000-0000-4000-8000-000000000001'
const G2 = '00000000-0000-4000-8000-000000000002'

beforeEach(() => {
  server = new FakeCommandServer(conformanceApp())
  client = createCommandsClient({ baseUrl: 'http://test/scribe', fetch: server.fetch })
})

const title = (id: string) => server.store.get('note', id)?.['title']

describe('UndoStack', () => {
  it('undoes local and server entries in one order, newest first', async () => {
    const stack = new UndoStack({ client })
    const log: string[] = []
    stack.push({ title: 'Local', group: G1, local: { undo: () => void log.push('undo local') } })
    await client.run({
      command: 'note.rename',
      arguments: { title: 'A2' },
      context: { note: '1' },
      group: G2,
    })
    stack.push({ title: 'Rename', group: G2, server: { scope: 'notes:1', group: G2, seq: 1 } })

    expect(stack.entries.map(e => e.title)).toEqual(['Rename', 'Local'])
    await stack.undo()
    expect(title('1')).toBe('Alpha')
    await stack.undo()
    expect(log).toEqual(['undo local'])
    expect(stack.canUndo).toBe(false)
  })

  it('redoes the last undone entry', async () => {
    const stack = new UndoStack({ client })
    await client.run({
      command: 'note.rename',
      arguments: { title: 'A2' },
      context: { note: '1' },
      group: G1,
    })
    stack.push({ title: 'Rename', group: G1, server: { scope: 'notes:1', group: G1, seq: 1 } })
    await stack.undo()
    expect(stack.canRedo).toBe(true)
    await stack.redo()
    expect(title('1')).toBe('A2')
  })

  it('keeps the parts of one group in one entry, and undoes them newest first', async () => {
    const stack = new UndoStack({ client })
    const log: string[] = []
    stack.push({ title: 'First', group: G1, local: { undo: () => void log.push('first') } })
    stack.push({ title: 'Second', group: G1, local: { undo: () => void log.push('second') } })
    expect(stack.entries).toHaveLength(1)
    await stack.undo()
    expect(log).toEqual(['second', 'first'])
  })

  it('shows a stale refusal when a record changed after the entry', async () => {
    const stack = new UndoStack({ client })
    await client.run({
      command: 'note.rename',
      arguments: { title: 'A2' },
      context: { note: '1' },
      group: G1,
    })
    stack.push({ title: 'Rename', group: G1, server: { scope: 'notes:1', group: G1, seq: 1 } })
    await client.run({
      command: 'note.rename',
      arguments: { title: 'A3' },
      context: { note: '1' },
      group: G2,
    })
    await stack.undo()
    expect(stack.refusal).toMatchObject({ reason: 'stale', title: 'Rename', actor: 'ada' })
    expect(title('1')).toBe('A3')
    expect(stack.entries[0]?.undone).toBe(false)
    stack.dismiss()
    expect(stack.refusal).toBeNull()
  })

  it('shows a not-writable refusal when the server entry is already undone', async () => {
    const stack = new UndoStack({ client })
    await client.run({
      command: 'note.rename',
      arguments: { title: 'A2' },
      context: { note: '1' },
      group: G1,
    })
    stack.push({ title: 'Rename', group: G1, server: { scope: 'notes:1', group: G1, seq: 1 } })
    await client.undo(G1)
    await stack.undo()
    expect(stack.refusal).toMatchObject({ reason: 'not-writable' })
  })

  it('shows a failed refusal when a local undo throws', async () => {
    const stack = new UndoStack({ client })
    stack.push({
      title: 'Local',
      group: G1,
      local: {
        undo: () => {
          throw new Error('gone')
        },
      },
    })
    await stack.undo()
    expect(stack.refusal).toMatchObject({ reason: 'failed', message: 'gone' })
  })

  it('drops the redo entries when a new entry comes', async () => {
    const stack = new UndoStack({ client })
    stack.push({ title: 'A', group: G1, local: { undo: () => undefined } })
    await stack.undo()
    stack.push({ title: 'B', group: G2, local: { undo: () => undefined } })
    expect(stack.entries.map(e => e.title)).toEqual(['B'])
  })
})

describe('UndoStack for a user that reads only the own history', () => {
  /** The routes that the client called, without the query. */
  const calls: string[] = []
  let user = 'bob'
  const as = (name: string) =>
    createCommandsClient({
      baseUrl: 'http://test/scribe',
      headers: () => ({ 'x-test-user': name === 'me' ? user : name }),
      fetch: request => {
        if (name === 'me') calls.push(new URL(request.url).pathname)
        return server.fetch(request)
      },
    })
  const rename = (name: string, note: string, group: string) =>
    as(name).run({
      command: 'note.rename',
      arguments: { title: `${name} ${note}` },
      context: { note },
      group,
    })

  /** The stack of Bob, with one rename of the note 1. */
  async function stackOfBob() {
    user = 'bob'
    await rename('bob', '1', G1)
    const stack = new UndoStack({ client: as('me') })
    stack.push({ title: 'Rename', group: G1, server: { scope: 'notes:1', group: G1, seq: 1 } })
    calls.length = 0
    return stack
  }

  it('undoes and redoes the own entry below entries of another user', async () => {
    const stack = await stackOfBob()
    await rename('ada', '2', G2)
    expect(await stack.undo()).toBe(true)
    expect(title('1')).toBe('Alpha')
    expect(await stack.redo()).toBe(true)
    expect(title('1')).toBe('bob 1')
    expect(stack.refusal).toBeNull()
  })

  it('shows a refusal after one try when the entry has a change of another user', async () => {
    const stack = await stackOfBob()
    await rename('ada', '2', G1)
    expect(await stack.undo()).toBe(false)
    expect(stack.refusal).toMatchObject({ reason: 'failed', message: 'Not allowed' })
    expect(calls).toEqual(['/scribe/history-entries', '/scribe/undos'])
    expect(stack).toMatchObject({ busy: false, canUndo: true })
  })

  it('shows a refusal after one try when the user does not have the entry', async () => {
    const stack = await stackOfBob()
    user = 'carol'
    expect(await stack.undo()).toBe(false)
    expect(stack.refusal).toMatchObject({
      reason: 'failed',
      message: 'The history entry does not exist',
    })
    expect(calls).toEqual(['/scribe/history-entries'])
    expect(stack.busy).toBe(false)
  })

  it('shows a stale refusal with no name when the server gives none', async () => {
    const stack = await stackOfBob()
    await rename('ada', '1', G2)
    await stack.undo()
    expect(stack.refusal).toMatchObject({ reason: 'stale', actor: null, version: 3 })
  })
})
