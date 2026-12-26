---
name: scribe
description: Add search and a command palette to an Ember app with Scribe (@scribe-ts/*): providers, the Search component, palette commands, command servers and harness tests. Use when a page or a guide needs search, a command palette, key bindings or server commands.
---

# Scribe

Scribe gives one `<Search>` component for many search engines, and a command palette with
steps, a preview, a cheatsheet, key bindings, undo and history.

Guide: https://ember-workbench.dev/scribe/guide/

## Rules

- A guide or an app with search or a command palette uses Scribe. Do not write a new one.
- Keep each search key on the server. Give the browser a proxy URL or a scoped key.
- Test with the harnesses of `@scribe-ts/test-support` and the `should` matchers of
  `@harnessed-ts/should`. Do not query the DOM, and do not use `assert.*` or `expect(...)`.

## Provider and index

```ts
import { defineIndex, defineScribe } from '@scribe-ts/core'
import { local } from '@scribe-ts/local'

export const books = defineIndex<Book>()({
  name: 'books',
  searchable: ['title', 'author'],
  facets: ['genre'],
})

export const scribe = defineScribe({
  books: local({ engine: 'orama', indexes: { books: { schema: books, docs: BOOKS } } }),
})
```

Other providers: `@scribe-ts/typesense`, `meilisearch`, `algolia`, `postgres`,
`elasticsearch`, `pinecone`. Each one exports a factory with the same name, for example
`typesense({ baseUrl, apiKey })`. Check the feature table on the providers page before you use
facets, sort, filters or vectors.

## Search

```gts
import { Search } from '@scribe-ts/ember'

<template>
  <Search @provider={{scribe.books}} @index={{books}} as |s|>
    <s.Input placeholder='Search books' />
    <s.Empty />
    <s.Results as |hit|>
      <s.Hit><s.Highlight @hit={{hit}} @field='title' /></s.Hit>
    </s.Results>
  </Search>
</template>
```

## Palette commands

```ts
import { service } from '@ember/service'
import {
  Command,
  CommandPalette,
  CommandRegistry,
  PaletteMachine,
  commandContext,
  type Run,
  type Undo,
} from '@scribe-ts/palette'

export class PinNote extends Command {
  static id = 'note.pin'
  static title = 'Pin the note'
  static keys = ['Mod+P']
  static needs = ['note'] as const

  @service declare notes: NotesService

  run({ context }: Run<typeof PinNote>) {
    return this.notes.pin(context.note)
  }

  undo(_result: unknown, { context }: Undo<typeof PinNote>) {
    return this.notes.unpin(context.note)
  }
}

const palette = new PaletteMachine({
  commands: new CommandRegistry([PinNote]),
  search: { provider: scribe.books, index: 'books', onSelect: hit => open(hit.id) },
})
```

```gts
<template>
  <CommandPalette @palette={{palette}} />
  <article {{commandContext note=@note.id}}>…</article>
</template>
```

- `needs` hides a command until the page gives each key with the `commandContext` modifier.
  Context values are strings.
- `steps` asks for arguments. `run` gets `args`, `context`, `signal` and `progress`.
- `Mod+K` opens the palette. `Mod` is Command on macOS and Control on other systems.

## Command servers

`@scribe-ts/server` has its own `Command` class (with `static schema` as JSON Schema and
`static undoable`), its own `CommandRegistry`, and `createServer`. Mount it with `@scribe-ts/express`, `fastify`, `hono` or
`next`. There are also servers for Rails, Django, FastAPI and Laravel. See the servers pages of
the guide.

## Tests

```gts
import { ember } from '@harnessed-ts/ember'
import { FakeSearchProvider, PaletteHarness, SearchHarness } from '@scribe-ts/test-support'

const provider = new FakeSearchProvider({ books: { schema: books, docs: BOOKS } })
// render <Search @provider={{provider}} …>, then:
const search = new SearchHarness(ember())
await search.input.type('Earthsea')
await search.results.hitCount.should.equal(1)
await search.results.texts.should.eql(['A Wizard of Earthsea'])
```

`PaletteHarness` has `type(text)`, `press(key)`, `labels()`, `choose(label)` and more. The
palette is not in the DOM while it is closed: `await palette.should.be.absent()`.
`FakeCommandServer` stands in for a command server.
