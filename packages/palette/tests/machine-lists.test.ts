// The lists of the palette while a load is not complete: the catalog, the hits of the Search
// section and the options of a step. A load must not change what the user chose.
import { beforeEach, describe, expect, it } from 'vitest'
import { waitFor } from '@switchyard-ts/core'
import { createCommandsClient, type CommandsClient } from '@scribe-ts/commands-client'
import type { SearchProvider } from '@scribe-ts/core'
import type { CommandResource } from '@scribe-ts/protocol'
import { FakeCommandServer, FakeSearchProvider, conformanceApp } from '@scribe-ts/test-support'
import { Command, CommandRegistry, type OptionLoader } from '../src/command.ts'
import { PaletteMachine, PaletteState } from '../src/machine.ts'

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
const search = { provider: books, index: 'books', onSelect: () => undefined }

const at = (m: PaletteMachine, state: PaletteState) =>
  waitFor(m, x => x.matches(state), { timeout: 2000 })
/** Polls a condition: the async loads change fields without a transition. */
async function until(check: () => boolean) {
  for (let tries = 0; tries < 200 && !check(); tries++) await new Promise(r => setTimeout(r, 10))
  expect(check()).toBe(true)
}
const labels = (m: PaletteMachine) => m.items.map(item => item.label)

/** A promise that the test settles. */
function held<T>() {
  let resolve: (value: T) => void = () => undefined
  let reject: (error: Error) => void = () => undefined
  const promise = new Promise<T>((yes, no) => ((resolve = yes), (reject = no)))
  return { promise, resolve, reject }
}

/** Two letters on each page. A test can make the next pages fail. */
function letters(failures: { more: number } = { more: 0 }): OptionLoader {
  return async (q, { cursor }) => {
    if (cursor && failures.more-- > 0) throw new Error('No network')
    const all = ['Ant', 'Bee', 'Cat', 'Dog'].filter(l => l.toLowerCase().includes(q.toLowerCase()))
    const start = Number(cursor ?? 0)
    return {
      options: all.slice(start, start + 2).map(label => ({ label, value: label.toLowerCase() })),
      next: start + 2 < all.length ? String(start + 2) : null,
    }
  }
}

class GoSettings extends Command {
  static id = 'go.settings'
  static title = 'Go to settings'
  static section = 'go-to'
  run() {
    return undefined
  }
}
class ThemeToggle extends Command {
  static id = 'theme.toggle'
  static title = 'Toggle the theme'
  run() {
    return undefined
  }
}
function local(options: OptionLoader = letters()) {
  class PickPet extends Command {
    static id = 'pet.pick'
    static title = 'Pick a pet'
    static steps = [
      { name: 'pet', title: 'Choose a pet', options },
      { name: 'book', title: 'Choose a book', options: { search: books, index: 'books' } },
    ]
    run() {
      return undefined
    }
  }
  return new CommandRegistry([GoSettings, ThemeToggle, PickPet])
}

describe('the catalog of the server', () => {
  let client: CommandsClient
  beforeEach(() => {
    const server = new FakeCommandServer(conformanceApp())
    client = createCommandsClient({ baseUrl: 'http://test/scribe', fetch: server.fetch })
  })

  it('keeps the catalog when the user types before it arrives', async () => {
    const m = new PaletteMachine({ server: { client } })
    m.open({ values: { note: '1' }, surfaces: [] })
    // The key press ends the actor that started the load.
    m.type('re')
    await until(() => labels(m).includes('Rename the note'))
    expect(m.loadingCatalog).toBe(false)
  })

  it('keeps the catalog when the user starts a command before it arrives', async () => {
    const m = new PaletteMachine({ commands: local(), server: { client } })
    m.open()
    m.choose(m.items.find(item => item.label === 'Pick a pet')!)
    await at(m, PaletteState.Ready)
    m.escape()
    await until(() => labels(m).includes('Go to the home page'))
  })

  it('does not use the catalog of an open that is not the last open', async () => {
    const first = held<CommandResource[]>()
    const answers = [first.promise, Promise.resolve([])]
    const slow = { ...client, catalog: () => answers.shift() ?? Promise.resolve([]) }
    const real = await client.catalog()
    const m = new PaletteMachine({ server: { client: slow } })
    m.open()
    m.close()
    m.open()
    await until(() => !m.loadingCatalog)
    first.resolve(real)
    // The machine waits for the same promise, and it continues before the test.
    await first.promise
    expect(labels(m)).toEqual([])
    expect(m.loadingCatalog).toBe(false)
  })

  it('shows the error of the catalog in the command list', async () => {
    const broken = { ...client, catalog: () => Promise.reject(new Error('No catalog')) }
    const m = new PaletteMachine({ commands: local(), server: { client: broken } })
    m.open()
    await until(() => m.error !== null)
    expect(m.error).toBe('No catalog')
    expect(m.loadingCatalog).toBe(false)
  })

  it('keeps the active item when the catalog arrives', async () => {
    const m = new PaletteMachine({ commands: local(), server: { client } })
    m.open()
    m.move(1)
    expect(m.activeItem?.label).toBe('Toggle the theme')
    // The catalog adds "Go to the home page" before the App section.
    await until(() => labels(m).includes('Go to the home page'))
    expect(m.activeItem?.label).toBe('Toggle the theme')
  })
})

describe('the hits of the Search section', () => {
  it('keeps the active item when the hits arrive', async () => {
    const m = new PaletteMachine({ commands: local(), search, debounce: 0 })
    m.open()
    m.type('e')
    m.move(1)
    expect(m.activeItem?.label).toBe('Toggle the theme')
    // The Search section comes before the App section.
    await until(() => m.sections.some(section => section.id === 'search'))
    expect(m.activeItem?.label).toBe('Toggle the theme')
  })

  it('makes the first item active when the active item is not in the new list', async () => {
    const m = new PaletteMachine({ search, debounce: 0 })
    m.open()
    m.type('d')
    await until(() => m.hits.length === 2)
    // The hits of "d" stay until the hits of "du" arrive.
    m.type('du')
    m.move(1)
    expect(m.activeItem?.label).toBe('Dracula')
    await until(() => m.hits.length === 1)
    expect(m.activeItem?.label).toBe('Dune')
  })

  it('says that it searches until the hits arrive', async () => {
    const m = new PaletteMachine({ search, debounce: 0 })
    m.open()
    expect(m.searching).toBe(false)
    m.type('dune')
    expect(m.searching).toBe(true)
    await until(() => m.hits.length === 1)
    expect(m.searching).toBe(false)
  })

  it('does not search for an empty query, or after the palette leaves the command list', () => {
    const m = new PaletteMachine({ commands: local(), search, debounce: 0 })
    m.open()
    m.type('d')
    m.type('')
    expect(m.searching).toBe(false)
    m.type('d')
    expect(m.searching).toBe(true)
    m.close()
    expect(m.searching).toBe(false)
  })

  it('stops the search state when the search fails', async () => {
    const provider: SearchProvider = {
      name: 'broken',
      supports: [],
      search: () => Promise.reject(new Error('No index')),
      multiSearch: () => Promise.resolve([]),
    }
    const m = new PaletteMachine({ search: { ...search, provider }, debounce: 0 })
    m.open()
    m.type('d')
    await until(() => m.error !== null)
    expect(m.error).toBe('No index')
    expect(m.searching).toBe(false)
  })
})

describe('the options of a step', () => {
  const start = async (m: PaletteMachine) => {
    m.open()
    m.choose(m.items.find(item => item.label === 'Pick a pet')!)
    await at(m, PaletteState.Ready)
  }

  it('shows no option of the step before while the next step loads', async () => {
    const m = new PaletteMachine({ commands: local() })
    await start(m)
    expect(m.next).toBe('2')
    m.choose(m.items[0]!)
    expect(m.matches(PaletteState.Loading)).toBe(true)
    expect(m.step?.title).toBe('Choose a book')
    expect(labels(m)).toEqual([])
    expect(m.next).toBeNull()
  })

  it('shows no option of the next step while the step before loads again', async () => {
    const m = new PaletteMachine({ commands: local() })
    await start(m)
    m.choose(m.items[0]!)
    await at(m, PaletteState.Ready)
    expect(labels(m)).toContain('Dracula')
    m.escape()
    expect(m.step?.title).toBe('Choose a pet')
    expect(labels(m)).toEqual([])
  })

  it('keeps the options while the user filters them', async () => {
    const m = new PaletteMachine({ commands: local() })
    await start(m)
    m.type('a')
    expect(m.matches(PaletteState.Loading)).toBe(true)
    expect(labels(m)).toEqual(['Ant', 'Bee'])
    await at(m, PaletteState.Ready)
    expect(labels(m)).toEqual(['Ant', 'Cat'])
  })

  it('has no next page in the command list after a step with pages', async () => {
    const m = new PaletteMachine({ commands: local() })
    await start(m)
    expect(m.next).toBe('2')
    m.escape()
    expect(m.matches(PaletteState.Commands)).toBe(true)
    expect(m.next).toBeNull()
    await start(m)
    m.close()
    m.open()
    expect(m.next).toBeNull()
  })

  it('removes the error of a next page when the next try is good', async () => {
    const m = new PaletteMachine({ commands: local(letters({ more: 1 })) })
    await start(m)
    m.more()
    await at(m, PaletteState.Ready)
    expect(m.error).toBe('No network')
    expect(labels(m)).toEqual(['Ant', 'Bee'])
    m.more()
    await at(m, PaletteState.Ready)
    expect(m.error).toBeNull()
    expect(labels(m)).toEqual(['Ant', 'Bee', 'Cat', 'Dog'])
  })
})
