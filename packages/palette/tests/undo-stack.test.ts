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

  it('keeps the local part and the server part of one push', async () => {
    const stack = new UndoStack({ client })
    const log: string[] = []
    await client.run({
      command: 'note.rename',
      arguments: { title: 'A2' },
      context: { note: '1' },
      group: G1,
    })
    stack.push({
      title: 'Rename',
      group: G1,
      local: { undo: () => void log.push(`local undo with the title ${title('1')}`) },
      server: { scope: 'notes:1', group: G1, seq: 1 },
    })
    expect(stack.entries).toHaveLength(1)
    await stack.undo()
    // The parts are undone newest first: the server part came after the local part.
    expect(log).toEqual(['local undo with the title Alpha'])
    expect(stack.refusal).toBeNull()
  })

  it('makes no entry for a push with no part', () => {
    const stack = new UndoStack()
    stack.push({ title: 'Nothing', group: G1 })
    expect(stack.entries).toEqual([])
  })

  it('does not undo one entry two times when two calls come at the same time', async () => {
    const stack = new UndoStack()
    const log: string[] = []
    stack.push({ title: 'A', group: G1, local: { undo: async () => void log.push('a') } })
    stack.push({ title: 'B', group: G2, local: { undo: async () => void log.push('b') } })
    const results = await Promise.all([stack.undo(), stack.undo()])
    expect(log).toEqual(['b'])
    expect(results).toEqual([true, false])
    expect(stack.busy).toBe(false)
    expect(stack.refusal).toBeNull()
    await stack.undo()
    expect(log).toEqual(['b', 'a'])
  })

  it('does not redo one entry two times when two calls come at the same time', async () => {
    const stack = new UndoStack()
    const log: string[] = []
    const part = { undo: () => undefined, redo: async () => void log.push('redo') }
    stack.push({ title: 'A', group: G1, local: part })
    await stack.undo()
    const results = await Promise.all([stack.redo(), stack.redo()])
    expect(log).toEqual(['redo'])
    expect(results).toEqual([true, false])
  })
})
