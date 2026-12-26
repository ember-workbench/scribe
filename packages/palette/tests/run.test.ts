// The run of a command: what the palette keeps when the run ends late, fails, or runs again.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { waitFor } from '@switchyard-ts/core'
import { Command, CommandRegistry, type OptionLoader, type Run } from '../src/command.ts'
import { PaletteMachine, PaletteState } from '../src/machine.ts'
import { UndoStack } from '../src/undo-stack.ts'

const at = (m: PaletteMachine, state: PaletteState) =>
  waitFor(m, x => x.matches(state), { timeout: 2000 })
/** Lets the promises of a run settle. */
const settle = () => new Promise(resolve => setTimeout(resolve, 0))

const pets: OptionLoader = async () => ({
  options: ['Ant', 'Bee', 'Cat'].map(label => ({ label, value: label.toLowerCase() })),
  next: null,
})
class ThemeToggle extends Command {
  static id = 'theme.toggle'
  static title = 'Toggle the theme'
  run() {
    return undefined
  }
}
class PickPet extends Command {
  static id = 'pet.pick'
  static title = 'Pick a pet'
  static steps = [{ name: 'pet', title: 'Choose a pet', options: pets }]
  run() {
    return undefined
  }
}
const other = [ThemeToggle, PickPet]

/** A command whose run the test ends. `apis` has what each run got. */
function slow() {
  const apis: Run[] = []
  let resolve: (value: unknown) => void = () => undefined
  let reject: (error: Error) => void = () => undefined
  class Slow extends Command {
    static id = 'slow'
    static title = 'Slow'
    static section = 'go-to'
    run(api: Run) {
      apis.push(api)
      return new Promise((yes, no) => ((resolve = yes), (reject = no)))
    }
    undo() {
      return undefined
    }
  }
  return {
    command: Slow,
    apis,
    resolve: (v?: unknown) => resolve(v),
    reject: (e: Error) => reject(e),
  }
}

afterEach(() => vi.unstubAllGlobals())

describe('a run that ends after Escape', () => {
  it('does not change the palette when it fails after the palette opens again', async () => {
    const run = slow()
    const m = new PaletteMachine({ commands: new CommandRegistry([run.command, ...other]) })
    m.open()
    m.enter()
    expect(m.matches(PaletteState.Running)).toBe(true)
    m.escape()
    m.open()
    m.type('pick')
    m.enter()
    await at(m, PaletteState.Ready)
    run.reject(new Error('Too late'))
    await settle()
    expect(m.error).toBeNull()
    expect(m.command?.id).toBe('pet.pick')
    expect(m.items.map(item => item.label)).toEqual(['Ant', 'Bee', 'Cat'])
  })

  it('does not show its progress in the palette', async () => {
    const run = slow()
    const m = new PaletteMachine({ commands: new CommandRegistry([run.command]) })
    m.open()
    m.enter()
    run.apis[0]?.progress(0.25)
    expect(m.progress).toBe(0.25)
    m.escape()
    m.open()
    run.apis[0]?.progress(0.5)
    expect(m.progress).toBeNull()
  })

  it('keeps the recent, the undo entry and the result when it ends', async () => {
    const run = slow()
    const undo = new UndoStack()
    const results: unknown[] = []
    const m = new PaletteMachine({
      commands: new CommandRegistry([run.command]),
      undo,
      onResult: (_command, result) => void results.push(result),
    })
    m.open()
    m.enter()
    m.escape()
    run.resolve('done')
    await settle()
    expect(undo.entries.map(entry => entry.title)).toEqual(['Slow'])
    expect(results).toEqual(['done'])
  })
})

describe('a run that fails', () => {
  it('goes back to the command list, with the first command active', async () => {
    class Broken extends Command {
      static id = 'broken'
      static title = 'Break things'
      static steps = [{ name: 'pet', title: 'Choose a pet', options: pets }]
      run() {
        throw new Error('It broke')
      }
    }
    const m = new PaletteMachine({ commands: new CommandRegistry([...other, Broken]) })
    m.open()
    m.choose(m.items.find(item => item.label === 'Break things')!)
    await at(m, PaletteState.Ready)
    m.move(2)
    m.enter()
    await at(m, PaletteState.Commands)
    expect(m.error).toBe('It broke')
    expect(m.command).toBeNull()
    expect(m.next).toBeNull()
    expect(m.activeItem?.label).toBe('Toggle the theme')
  })

  it('shows the error when the browser gives no random UUID', async () => {
    vi.stubGlobal('crypto', {})
    const m = new PaletteMachine({ commands: new CommandRegistry(other) })
    m.open()
    m.enter()
    await at(m, PaletteState.Commands)
    expect(m.error).toMatch(/randomUUID/)
    expect(m.command).toBeNull()
  })
})

describe('the redo of a local command', () => {
  it('gives the result of the last run to the next undo', async () => {
    let made = 0
    const undone: unknown[] = []
    class CreateNote extends Command {
      static id = 'note.create'
      static title = 'Make a note'
      run() {
        return ++made
      }
      undo(id: unknown) {
        undone.push(id)
      }
    }
    const undo = new UndoStack()
    const m = new PaletteMachine({ commands: new CommandRegistry([CreateNote]), undo })
    m.open()
    m.enter()
    await at(m, PaletteState.Closed)
    await undo.undo()
    await undo.redo()
    await undo.undo()
    expect(undone).toEqual([1, 2])
  })

  it('gets a signal that is not aborted, also after Escape ended the first run', async () => {
    const run = slow()
    const undo = new UndoStack()
    const m = new PaletteMachine({ commands: new CommandRegistry([run.command]), undo })
    m.open()
    m.enter()
    m.escape()
    run.resolve()
    await settle()
    expect(run.apis[0]?.signal.aborted).toBe(true)
    await undo.undo()
    void undo.redo()
    await settle()
    expect(run.apis).toHaveLength(2)
    expect(run.apis[1]?.signal.aborted).toBe(false)
    expect(run.apis[1]?.args).toEqual(run.apis[0]?.args)
    expect(run.apis[1]?.group).toBe(run.apis[0]?.group)
  })

  it('does not show its progress in the palette', async () => {
    const run = slow()
    const undo = new UndoStack()
    const m = new PaletteMachine({ commands: new CommandRegistry([run.command]), undo })
    m.open()
    m.enter()
    run.resolve()
    await at(m, PaletteState.Closed)
    await undo.undo()
    void undo.redo()
    await settle()
    run.apis[1]?.progress(0.5)
    expect(m.progress).toBeNull()
  })
})
