# @scribe-ts/palette

The Scribe command palette for Ember: commands, key bindings, steps, the preview pane, the
cheatsheet, undo and history.

Part of [Scribe](https://ember-workbench.dev/scribe/). The decisions are in ADR 0007, 0008, 0010
and 0030.

## Commands

A command is a class. Its static fields give its settings, and its methods do the work. The
palette gives each instance the owner of the app, so `@service` works.

```ts
import { service } from '@ember/service'
import { Command, CommandRegistry, type Run, type Undo } from '@scribe-ts/palette'

export class PinNote extends Command {
  static id = 'note.pin'
  static title = 'Pin the note'
  static keys = ['Mod+P'] // ⌘P on macOS, Ctrl+P on other platforms
  static needs = ['note'] as const // the command shows only when the context has `note`

  @service declare notes: NotesService

  run({ context }: Run<typeof PinNote>) {
    return this.notes.pin(context.note) // context.note is a string
  }

  undo(_result: unknown, { context }: Undo<typeof PinNote>) {
    return this.notes.unpin(context.note)
  }
}

// It refuses a bad id and a second class with the same id.
export const commands = new CommandRegistry([PinNote])
```

A step asks for an argument. Its options come from a function (in pages), from a search
provider, from the `options` method of the command, or from the command server:

```ts
static steps = [
  { name: 'book', title: 'Choose a book', options: { search: scribe.books, index: 'books' } },
  {
    name: 'color',
    title: 'Choose a color',
    options: async (q, { cursor }) => loadColors(q, cursor),
    preview: true,
  },
] as const
```

## The palette

```gts
import { CommandPalette, PaletteMachine, Recents, UndoStack } from '@scribe-ts/palette'

const undo = new UndoStack({ client })
const palette = new PaletteMachine({
  commands,
  recents: new Recents({ storageKey: 'palette-recents' }),
  undo,
  server: { client, scope: context => `notes:${context.note ?? 1}` },
  search: {
    provider: scribe.books,
    index: 'books',
    onSelect: hit => router.transitionTo('book', hit.id),
  },
})

<template><CommandPalette @palette={{palette}} /></template>
```

`Mod+K` opens the palette. The arrows move the active item, Enter chooses it, and Escape goes
one step back. While a command runs, only Escape works. The palette is a modal dialog: Tab stays
in it. When it closes, the focus goes back to the element that had it.

Give context from the DOM with the modifier:

```gts
<article {{commandContext note=@note.id}}>…</article>
<div {{commandContext surface="editor"}}>…</div>
```

## Cheatsheet and history

```gts
<Cheatsheet @palette={{palette}} />
<HistoryPanel @undo={{undo}} />
```

## Add the palette to a static site

A site with no Ember app (static HTML) gets the same palette from a prebuilt bundle. The bundle
has Ember, the Joinery components and MiniSearch in it. It needs no build tool on the page.

1. Put a target where the search button goes, and load the bundle:

   ```html
   <link
     rel="stylesheet"
     href="https://cdn.jsdelivr.net/npm/@scribe-ts/palette@1/dist/standalone/palette.css"
   />
   <div data-scribe-palette data-index="search-index.json"></div>
   <script
     type="module"
     src="https://cdn.jsdelivr.net/npm/@scribe-ts/palette@1/dist/standalone/palette.js"
   ></script>
   ```

   You can also copy `dist/standalone/palette.js` and `palette.css` into the site. Keep the
   two files in one folder: the bundle loads `palette.css` from its own folder. Use one
   target on each page. `⌘K` (macOS) or `Ctrl+K` (other platforms) also opens the palette.

   The target has two more attributes. `data-label` is the name of the dialog and of its
   input for screen readers (the default is "Search the guide"). `data-placeholder` is the
   text in the empty input (the default is the label and "…").

2. Write the index when the site builds. `buildIndex` takes each page as its URL (relative to
   the index file) and its HTML:

   ```js
   // scripts/search-index.mjs: node scripts/search-index.mjs site
   import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
   import { join } from 'node:path'
   import { buildIndex } from '@scribe-ts/palette/build-index'

   const root = process.argv[2]
   const pages = readdirSync(root, { recursive: true })
     .filter(file => file.endsWith('.html'))
     .map(url => ({ url, html: readFileSync(join(root, url), 'utf8') }))
   writeFileSync(join(root, 'search-index.json'), JSON.stringify(buildIndex(pages)))
   ```

The index is a JSON array. Each page gives one entry, and each `h2` and `h3` gives one more:

```json
[
  { "id": "guide/install.html", "title": "Install", "page": "Install", "text": "Run…" },
  { "id": "guide/install.html#node", "title": "On Node", "page": "Install", "text": "Use…" }
]
```

- `id` is the URL of the hit. The palette reads it relative to the index file, so the site can
  be on any path. A heading without an `id` attribute takes the `id` of the `<section>` that
  holds it, else the URL of its page.
- `title` is the heading text, and `page` is the `h1` of the page (else its `<title>`).
- `text` is the first 300 characters of the text under the heading.
- `buildIndex` reads only `<main>` when the page has one. It does not read `<head>`,
  `<script>`, `<style>` or `<template>`.

A hit opens its URL. The URL must have the protocol of the index file, or `http:` or `https:`:
a `javascript:` URL in the index runs no script. The palette follows the color scheme of the system
(`prefers-color-scheme`). The button and the dialog render in shadow roots, so the CSS of the
page does not change the palette. The `<link>` in the page is necessary for the `@property`
rules of Joinery, because a shadow root ignores them. Outside the palette, the style sheet
sets only the `--tw-*` custom properties of Tailwind, so it does not change the page.

## Translate the strings

Each string that the components show is in `messages` (also at `@scribe-ts/palette/messages`), in the
[msgid](https://github.com/joegaudet/msgid) shape. Register a msgid translator as
`translator:main` to show the strings in the language of the app. Without a translator, the
components show English. An argument such as `@label` has priority over the translator.

```ts
owner.register('translator:main', translator, { instantiate: false })
```

## Tests

The harnesses are in `@scribe-ts/test-support`: `PaletteHarness`, `MenuItemHarness`,
`PreviewPaneHarness`, `CheatsheetHarness` and `HistoryPanelHarness`.

```ts
const palette = new PaletteHarness(ember())
await palette.type('pin')
await palette.labels.should.eql(['Pin the note'])
```

`settled()` waits for a command that runs. So a render test cannot read the Running state
while the run continues. Test it on the `PaletteMachine` in a unit test.
