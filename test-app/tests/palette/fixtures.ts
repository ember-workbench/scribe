// The data of the palette stories and render tests: local commands, a book index on the fake
// search provider, and the conformance app on the fake command server.
import { tracked } from '@glimmer/tracking'
import { createCommandsClient } from '@scribe-ts/commands-client'
import type { Doc, SearchProvider, SearchQuery, SearchRequest } from '@scribe-ts/core'
import { defineCommand, type OptionLoader, type RunApi } from '@scribe-ts/palette'
import { FakeCommandServer, FakeSearchProvider, conformanceApp } from '@scribe-ts/test-support'

export const books = new FakeSearchProvider({
  books: {
    schema: { searchable: ['title', 'author'] },
    docs: [
      { id: '1', title: 'Dune', author: 'Frank Herbert' },
      { id: '2', title: 'Dracula', author: 'Bram Stoker' },
      { id: '3', title: 'Emma', author: 'Jane Austen' },
      { id: '4', title: 'Middlemarch', author: 'George Eliot' },
    ] as never[],
  },
})

/** A promise that a test settles, so a test of a load or a run uses no timer. */
export function held<T = void>() {
  let resolve: (value: T) => void = () => undefined
  let reject: (error: Error) => void = () => undefined
  const promise = new Promise<T>((yes, no) => ((resolve = yes), (reject = no)))
  return { promise, resolve, reject }
}

/** The book index, with each answer held until the test calls `release()`. */
export class HeldBooks implements SearchProvider {
  readonly name = 'held'
  readonly supports = books.supports
  private readonly gate = held()

  release(): void {
    this.gate.resolve()
  }

  async search<T extends Doc = Doc>(index: string, query: SearchQuery) {
    await this.gate.promise
    return books.search<T>(index, query)
  }

  async multiSearch(requests: SearchRequest[]) {
    await this.gate.promise
    return books.multiSearch(requests)
  }
}

/** A command whose run continues until the test calls `finish()`. `api` is what the run got. */
export function slowCommand() {
  const gate = held()
  const state: { api: RunApi | null } = { api: null }
  const command = defineCommand({
    id: 'slow',
    title: 'Export the notes',
    run: api => {
      state.api = api
      return gate.promise
    },
  })
  return { command, state, finish: () => gate.resolve() }
}

const COLORS = ['Amber', 'Blue', 'Coral', 'Denim', 'Emerald', 'Fuchsia']

/** The colors, two on each page. */
export const colors: OptionLoader = async (q, { cursor }) => {
  const all = COLORS.filter(color => color.toLowerCase().includes(q.toLowerCase()))
  const start = Number(cursor ?? 0)
  return {
    options: all.slice(start, start + 2).map(label => ({
      label,
      value: label.toLowerCase(),
      kind: 'Color',
      preview: { name: label },
    })),
    next: start + 2 < all.length ? String(start + 2) : null,
  }
}

/** What the commands did, newest last. A story or a test shows `text` in the page. */
export class RunLog {
  @tracked entries: string[] = []

  push(entry: string): void {
    this.entries = [...this.entries, entry]
  }

  get text(): string {
    return this.entries.join(', ')
  }
}

/** The local commands. Each run adds its id and arguments to `log`. */
export function localCommands(log: { push(entry: string): unknown } = new RunLog()) {
  const note = (id: string) => (id ? ` ${id}` : '')
  return [
    defineCommand({
      id: 'theme.toggle',
      title: 'Toggle the theme',
      keys: ['Mod+J'],
      run: () => void log.push('theme.toggle'),
      undo: () => void log.push('undo theme.toggle'),
    }),
    defineCommand({
      id: 'go.settings',
      title: 'Go to settings',
      section: 'go-to',
      keys: ['Mod+Shift+S'],
      run: () => void log.push('go.settings'),
    }),
    defineCommand({
      id: 'note.pin',
      title: 'Pin the note',
      keys: ['Mod+P'],
      needs: ['note'],
      run: ({ context }) => void log.push(`note.pin${note(context['note'] ?? '')}`),
    }),
    defineCommand({
      id: 'label.color',
      title: 'Choose a label color',
      aliases: ['paint'],
      steps: [{ name: 'color', title: 'Choose a color', options: colors, preview: true }],
      run: ({ args }) => void log.push(`label.color ${args['color']}`),
    }),
    defineCommand({
      id: 'book.read',
      title: 'Read a book',
      steps: [{ name: 'book', title: 'Choose a book', options: { search: books, index: 'books' } }],
      run: ({ args }) => void log.push(`book.read ${args['book']}`),
    }),
  ]
}

/** The conformance app on the fake command server, and a client for it. */
export function notesServer() {
  const server = new FakeCommandServer(conformanceApp())
  const client = createCommandsClient({
    baseUrl: 'http://scribe.test/scribe',
    fetch: server.fetch,
    backoff: { first: 10, max: 40 },
  })
  return { server, client }
}
