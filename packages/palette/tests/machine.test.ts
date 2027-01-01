import { beforeEach, describe, expect, it } from 'vitest'
import { waitFor } from '@switchyard-ts/core'
import { createCommandsClient } from '@scribe-ts/commands-client'
import { FakeCommandServer, FakeSearchProvider, conformanceApp } from '@scribe-ts/test-support'
import { CommandSession } from '@scribe-ts/commands-client'
import {
  Command,
  CommandRegistry,
  type OptionLoader,
  type OptionPage,
  type Run,
} from '../src/command.ts'
import { PaletteMachine, PaletteState } from '../src/machine.ts'
import { Recents } from '../src/recents.ts'
import { UndoStack } from '../src/undo-stack.ts'

const books = new FakeSearchProvider({
  books: {
    schema: { searchable: ['title'] },
    docs: [
      { id: '1', title: 'Dune' },
      { id: '2', title: 'Dracula' },
      { id: '3', title: 'Emma' },
    ] as never[],
  },
})

const at = (m: PaletteMachine, state: PaletteState) =>
  waitFor(m, x => x.matches(state), { timeout: 2000 })
/** Polls a condition: the async loads change fields without a transition. */
async function until(check: () => boolean) {
  for (let tries = 0; tries < 200 && !check(); tries++) await new Promise(r => setTimeout(r, 10))
  expect(check()).toBe(true)
}
const titles = (m: PaletteMachine) =>
  Object.fromEntries(m.sections.map(s => [s.title, s.items.map(i => i.label)]))

type Values = Readonly<Record<string, string | undefined>>
let ran: { id: string; args: Values; context: Values }[]
let undone: string[]
const letters: OptionLoader = async (q, { cursor }) => {
  const all = ['Ant', 'Bee', 'Cat', 'Dog'].filter(l => l.toLowerCase().includes(q.toLowerCase()))
  const start = Number(cursor ?? 0)
  return {
    options: all
      .slice(start, start + 2)
      .map(label => ({ label, value: label.toLowerCase(), preview: { name: label } })),
    next: start + 2 < all.length ? String(start + 2) : null,
  }
}

/** The local commands. Each run adds its id, arguments and context to `ran`. */
class ThemeToggle extends Command {
  static id = 'theme.toggle'
  static title = 'Toggle the theme'
  static keys = ['Mod+J']
  run({ args, context }: Run) {
    ran.push({ id: 'theme.toggle', args, context })
  }
  undo() {
    undone.push('theme.toggle')
  }
}

class GoSettings extends Command {
  static id = 'go.settings'
  static title = 'Go to settings'
  static section = 'go-to'
  run({ args, context }: Run) {
    ran.push({ id: 'go.settings', args, context })
  }
}

class PinNote extends Command {
  static id = 'note.pin'
  static title = 'Pin the note'
  static needs = ['note'] as const
  run({ args, context }: Run<typeof PinNote>) {
    ran.push({ id: 'note.pin', args, context })
  }
}

class PickPet extends Command {
  static id = 'pet.pick'
  static title = 'Pick a pet'
  static steps = [
    { name: 'pet', title: 'Choose a pet', options: letters, preview: true },
    { name: 'book', title: 'Choose a book', options: { search: books, index: 'books' } },
  ]
  run({ args, context }: Run) {
    ran.push({ id: 'pet.pick', args, context })
  }
}

class Broken extends Command {
  static id = 'broken'
  static title = 'Break things'
  run(): never {
    throw new Error('It broke')
  }
}

const local = () => new CommandRegistry([ThemeToggle, GoSettings, PinNote, PickPet, Broken])

beforeEach(() => {
  ran = []
  undone = []
})

describe('the palette statechart', () => {
  it('opens on the commands, in ranked sections', () => {
    const m = new PaletteMachine({ commands: local() })
    expect(m.matches(PaletteState.Closed)).toBe(true)
    m.open({ values: { note: '1' }, surfaces: [] })
    expect(m.matches(PaletteState.Commands)).toBe(true)
    expect(titles(m)).toEqual({
      Page: ['Pin the note'],
      'Go to': ['Go to settings'],
      App: ['Toggle the theme', 'Pick a pet', 'Break things'],
    })
  })

  it('takes the sections of the host, by rank', () => {
    class Tool extends Command {
      static id = 'tools.x'
      static title = 'Tool'
      static section = 'tools'
      run() {
        return undefined
      }
    }
    const m = new PaletteMachine({
      commands: local().register(Tool),
      sections: [{ id: 'tools', title: 'Tools', rank: 5 }],
    })
    m.open()
    expect(m.sections.map(s => s.title)).toEqual(['Tools', 'Go to', 'App'])
  })

  it('hides a command whose needs the context does not have', () => {
    const m = new PaletteMachine({ commands: local() })
    m.open()
    expect(titles(m)['Page']).toBeUndefined()
  })

  it('filters and ranks the commands as the user types, and shows the recents first', () => {
    const recents = new Recents()
    recents.add('go.settings')
    const m = new PaletteMachine({ commands: local(), recents })
    m.open()
    expect(titles(m)['Recent']).toEqual(['Go to settings'])
    expect(titles(m)['Go to']).toBeUndefined()
    m.type('togg')
    expect(titles(m)).toEqual({ App: ['Toggle the theme'] })
  })

  it('runs a command with no steps, closes, and keeps the recent and the undo entry', async () => {
    const recents = new Recents()
    const undo = new UndoStack()
    const m = new PaletteMachine({ commands: local(), recents, undo })
    m.open()
    m.type('togg')
    m.choose(m.items[0]!)
    await at(m, PaletteState.Closed)
    expect(ran.map(r => r.id)).toEqual(['theme.toggle'])
    expect(recents.ids).toEqual(['theme.toggle'])
    await undo.undo()
    expect(undone).toEqual(['theme.toggle'])
  })

  it('moves the active item with the arrows and chooses it with Enter', async () => {
    const m = new PaletteMachine({ commands: local() })
    m.open()
    m.move(1)
    expect(m.activeItem?.label).toBe('Toggle the theme')
    m.move(-1)
    m.move(-1)
    expect(m.activeItem?.label).toBe('Break things')
    m.enter()
    await at(m, PaletteState.Commands)
    expect(m.error).toBe('It broke')
  })

  it('walks the steps: pages of options, the next page, then a search step', async () => {
    const m = new PaletteMachine({ commands: local() })
    m.open()
    m.type('pick a pet')
    m.choose(m.items[0]!)
    expect(m.matches(PaletteState.Loading)).toBe(true)
    await at(m, PaletteState.Ready)
    expect(m.step?.title).toBe('Choose a pet')
    expect(m.items.map(i => i.label)).toEqual(['Ant', 'Bee'])
    expect(m.preview).toEqual({ name: 'Ant' })
    m.more()
    expect(m.matches(PaletteState.LoadingMore)).toBe(true)
    await at(m, PaletteState.Ready)
    expect(m.items.map(i => i.label)).toEqual(['Ant', 'Bee', 'Cat', 'Dog'])
    m.type('do')
    await at(m, PaletteState.Ready)
    expect(m.items.map(i => i.label)).toEqual(['Dog'])
    m.choose(m.items[0]!)
    await at(m, PaletteState.Ready)
    expect(m.step?.title).toBe('Choose a book')
    expect(m.query).toBe('')
    m.type('dra')
    await at(m, PaletteState.Ready)
    expect(m.items.map(i => i.label)).toEqual(['Dracula'])
    m.choose(m.items[0]!)
    await at(m, PaletteState.Closed)
    expect(ran[0]?.args).toEqual({ pet: 'dog', book: '2' })
  })

  it('goes back one step on Escape, then to the commands, then closes', async () => {
    const m = new PaletteMachine({ commands: local() })
    m.open()
    m.choose(m.items.find(i => i.label === 'Pick a pet')!)
    await at(m, PaletteState.Ready)
    m.choose(m.items[0]!)
    await at(m, PaletteState.Ready)
    m.escape()
    await at(m, PaletteState.Ready)
    expect(m.step?.name).toBe('pet')
    m.escape()
    expect(m.matches(PaletteState.Commands)).toBe(true)
    m.escape()
    expect(m.matches(PaletteState.Closed)).toBe(true)
  })

  it('accepts only Escape while a command runs', async () => {
    let finish: () => void = () => undefined
    class Slow extends Command {
      static id = 'slow'
      static title = 'Slow'
      run() {
        return new Promise<void>(resolve => (finish = resolve))
      }
    }
    const m = new PaletteMachine({ commands: new CommandRegistry([Slow]) })
    m.open()
    m.choose(m.items[0]!)
    expect(m.matches(PaletteState.Running)).toBe(true)
    m.type('x')
    m.move(1)
    m.close()
    expect(m.query).toBe('')
    expect(m.matches(PaletteState.Running)).toBe(true)
    m.escape()
    expect(m.matches(PaletteState.Closed)).toBe(true)
    finish()
  })

  it('shows search hits in the Search section and gives the chosen hit to the host', async () => {
    const chosen: string[] = []
    const m = new PaletteMachine({
      commands: local(),
      search: { provider: books, index: 'books', onSelect: hit => void chosen.push(hit.id) },
      debounce: 0,
    })
    m.open()
    m.type('dune')
    await until(() => m.sections.some(s => s.title === 'Search'))
    expect(titles(m)['Search']).toEqual(['Dune'])
    m.choose(m.items.find(i => i.label === 'Dune')!)
    expect(chosen).toEqual(['1'])
    expect(m.matches(PaletteState.Closed)).toBe(true)
  })
})

describe('the command instances', () => {
  it('makes one instance of each class, and sets each one up once', () => {
    const setUp: Command[] = []
    const m = new PaletteMachine({ commands: local() })
    m.adopt(command => void setUp.push(command))
    m.open({ values: { note: '1' }, surfaces: [] })
    const first = m.commands
    expect(first.map(c => c.constructor)).toEqual([
      ThemeToggle,
      GoSettings,
      PinNote,
      PickPet,
      Broken,
    ])
    expect(m.commands).toEqual(first)
    expect(m.commands[0]).toBe(first[0])
    expect(setUp).toEqual(first)
  })

  it('sets up the instances that it made before the setup came', () => {
    const setUp: string[] = []
    const m = new PaletteMachine({ commands: local() })
    m.open()
    expect(m.commands.length).toBeGreaterThan(0)
    m.adopt(command => void setUp.push(command.id))
    m.adopt(command => void setUp.push(`again ${command.id}`))
    expect(setUp).toEqual(['theme.toggle', 'go.settings', 'note.pin', 'pet.pick', 'broken'])
  })

  it('shows a command that the host registers after the palette is made', () => {
    class Late extends Command {
      static id = 'late'
      static title = 'Come late'
      run() {
        return undefined
      }
    }
    const registry = local()
    const m = new PaletteMachine({ commands: registry })
    m.open()
    expect(m.items.map(i => i.label)).not.toContain('Come late')
    registry.register(Late)
    expect(m.items.map(i => i.label)).toContain('Come late')
  })

  it('picks a command by its class', async () => {
    const m = new PaletteMachine({ commands: local() })
    m.open()
    m.pick(PickPet)
    await at(m, PaletteState.Ready)
    expect(m.command).toBe(m.instanceOf(PickPet))
    expect(m.step?.title).toBe('Choose a pet')
  })

  it('gives the instance and the result of a run to onResult', async () => {
    class Count extends Command {
      static id = 'book.count'
      static title = 'Count the books'
      run() {
        return { count: 3 }
      }
    }
    const results: [Command, unknown][] = []
    const m = new PaletteMachine({
      commands: new CommandRegistry([Count]),
      onResult: (command, result) => void results.push([command, result]),
    })
    m.open()
    m.type('count')
    m.choose(m.items[0]!)
    await at(m, PaletteState.Closed)
    expect(results).toEqual([[expect.any(Count), { count: 3 }]])
  })

  it('asks the options hook of the command for a step with no options', async () => {
    class Shelve extends Command {
      static id = 'book.shelve'
      static title = 'Shelve a book'
      static steps = [{ name: 'shelf', title: 'Choose a shelf' }] as const
      shelves = ['Top', 'Middle', 'Bottom']
      async options(step: string, q: string): Promise<OptionPage> {
        const options = this.shelves
          .filter(shelf => shelf.toLowerCase().startsWith(q.toLowerCase()))
          .map(shelf => ({ label: `${step}: ${shelf}`, value: shelf.toLowerCase() }))
        return { options, next: null }
      }
      run({ args, context }: Run<typeof Shelve>) {
        ran.push({ id: 'book.shelve', args, context })
      }
    }
    const m = new PaletteMachine({ commands: new CommandRegistry([Shelve]) })
    m.open()
    m.choose(m.items[0]!)
    await at(m, PaletteState.Ready)
    expect(m.items.map(i => i.label)).toEqual(['shelf: Top', 'shelf: Middle', 'shelf: Bottom'])
    m.type('mi')
    await at(m, PaletteState.Ready)
    m.choose(m.items[0]!)
    await at(m, PaletteState.Closed)
    expect(ran[0]?.args).toEqual({ shelf: 'middle' })
  })
})

describe('the command session', () => {
  it('adds the command headers to the host writes of a local run', async () => {
    const session = new CommandSession()
    const seen: Request[] = []
    const write = session.wrap(async request => (seen.push(request), new Response()))
    class SaveNote extends Command {
      static id = 'note.save'
      static title = 'Save the note'
      run() {
        return write(new Request('http://host/notes/1', { method: 'PATCH' }))
      }
    }
    const m = new PaletteMachine({
      commands: new CommandRegistry([SaveNote]),
      session,
      scope: () => 'notes:1',
    })
    m.open()
    m.choose(m.items[0]!)
    await at(m, PaletteState.Closed)
    expect(seen[0]?.headers.get('X-Command')).toBe('note.save; scope=notes:1')
    expect(seen[0]?.headers.get('X-Command-Group')).toMatch(/^[0-9a-f-]{36}$/)
  })
})

describe('server commands', () => {
  let server: FakeCommandServer
  let client: ReturnType<typeof createCommandsClient>
  beforeEach(() => {
    server = new FakeCommandServer(conformanceApp())
    client = createCommandsClient({
      baseUrl: 'http://test/scribe',
      fetch: server.fetch,
      sleep: () => Promise.resolve(),
    })
  })

  const serverPalette = (extra = {}) =>
    new PaletteMachine({ server: { client, scope: () => 'notes:1' }, ...extra })

  it('loads the catalog for the context on open', async () => {
    const m = serverPalette()
    m.open({ values: { note: '1' }, surfaces: [] })
    await until(() => m.items.length > 0)
    const labels = m.items.map(i => i.label)
    expect(labels).toContain('Rename the note')
    expect(titles(m)['Go to']).toEqual(['Go to the home page'])
  })

  it('loads the step options from the server and gives the result to the host', async () => {
    const results: unknown[] = []
    const m = serverPalette({
      onResult: (_c: unknown, result: unknown) => void results.push(result),
    })
    m.open()
    await until(() => m.items.length > 0)
    m.choose(m.items.find(i => i.label === 'Open a note')!)
    await at(m, PaletteState.Ready)
    expect(m.items.map(i => i.label)).toEqual(['Alpha', 'Beta', 'Gamma'])
    expect(m.preview).toEqual({ body: 'one' })
    m.choose(m.items[1]!)
    await at(m, PaletteState.Closed)
    expect(results).toEqual([{ href: '/notes/2' }])
  })

  it('shows the progress of a job', async () => {
    const m = serverPalette()
    m.open()
    await until(() => m.items.length > 0)
    m.choose(m.items.find(i => i.label === 'Export the notes')!)
    await at(m, PaletteState.Closed)
    expect(m.progress).toBe(1)
  })

  it('puts an undoable server run on the undo stack, and undo reverts it', async () => {
    const undo = new UndoStack({ client })
    const m = serverPalette({ undo })
    m.open({ values: { note: '1' }, surfaces: [] })
    await until(() => m.items.length > 0)
    m.choose(m.items.find(i => i.label === 'Delete the note')!)
    await at(m, PaletteState.Closed)
    expect(server.store.get('note', '1')).toBeUndefined()
    expect(undo.entries.map(e => e.title)).toEqual(['Delete the note'])
    await undo.undo()
    expect(server.store.get('note', '1')?.['title']).toBe('Alpha')
  })

  it('asks for a schema argument as typed text', async () => {
    const m = serverPalette()
    m.open({ values: { note: '1' }, surfaces: [] })
    await until(() => m.items.length > 0)
    // `note.rename` needs a title and has no step: the palette makes a step from the schema.
    m.choose(m.items.find(i => i.label === 'Rename the note')!)
    await at(m, PaletteState.Ready)
    expect(m.step?.title).toBe('title')
    m.type('New title')
    await at(m, PaletteState.Ready)
    m.enter()
    await at(m, PaletteState.Closed)
    expect(server.store.get('note', '1')?.['title']).toBe('New title')
  })
})
