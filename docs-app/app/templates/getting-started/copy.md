# Copy the source

Install Scribe from npm, or copy its source into your app and own it.

Most apps install the packages (see [Installation](installation.md)) and get each fix with an
update. To change the markup or the behavior of the search, the palette or a provider, copy its
source into your app, as the `add` command of shadcn/ui does. The `@scribe-ts/cli` package does
this. Its command is `scribe`.

## Add a part

**Not on npm yet.** The `@scribe-ts/cli` package comes with the next release of Scribe. Until then, `npx` cannot
find it.

```bash
npx @scribe-ts/cli add search
```

```text
Created app/scribe/search/index.ts
Created app/scribe/search/components/search.gts
Created app/scribe/search/search-resource.ts
Created app/scribe/search/search-state.ts
Created app/scribe/search/components/search-empty.gts
Created app/scribe/search/i18n.ts
Created app/scribe/search/message.ts
Created app/scribe/search/messages.ts
Created app/scribe/search/components/search-error.gts
Created app/scribe/search/components/search-facets.gts
Created app/scribe/search/components/search-highlight.gts
Created app/scribe/search/components/search-hit.gts
Created app/scribe/search/components/search-input.gts
Created app/scribe/search/components/search-pagination.gts
Created app/scribe/search/page-items.ts
Created app/scribe/search/components/search-results.gts
Created app/scribe/search/query-params.ts
Created app/scribe/search/push-hits.ts

Installing @ember/test-waiters@^4.1.2 @scribe-ts/core@^1.1.0 @switchyard-ts/core@>=0.5.0 <0.9.0 @switchyard-ts/ember@>=0.5.0 <0.9.0 with pnpm…
```

The command copies all the source of `@scribe-ts/ember`: `<Search>`, its parts, the search
resource, `searchQueryParams` and `pushHits`. The copies keep the folder layout of the package,
so their imports of each other work with no change.

Then the command installs the npm packages that the copies import and that your app does not
have. It uses the package manager of your lockfile. Name one part or more, or use `--all`.
`npx @scribe-ts/cli list` shows the names.

## The parts

Each part is all the source of one package, so a copy can replace the package.

| Part            | Package                    | Folder                                |
| --------------- | -------------------------- | ------------------------------------- |
| `search`        | `@scribe-ts/ember`         | `app/scribe/search/`                  |
| `palette`       | `@scribe-ts/palette`       | `app/scribe/palette/`                 |
| `typesense`     | `@scribe-ts/typesense`     | `app/scribe/providers/typesense/`     |
| `meilisearch`   | `@scribe-ts/meilisearch`   | `app/scribe/providers/meilisearch/`   |
| `algolia`       | `@scribe-ts/algolia`       | `app/scribe/providers/algolia/`       |
| `elasticsearch` | `@scribe-ts/elasticsearch` | `app/scribe/providers/elasticsearch/` |
| `postgres`      | `@scribe-ts/postgres`      | `app/scribe/providers/postgres/`      |
| `postgrest`     | `@scribe-ts/postgrest`     | `app/scribe/providers/postgrest/`     |
| `local`         | `@scribe-ts/local`         | `app/scribe/providers/local/`         |
| `pinecone`      | `@scribe-ts/pinecone`      | `app/scribe/providers/pinecone/`      |

The `palette` part has the palette, the cheatsheet, the history panel, `commandContext`, the
machine, the undo stack and `palette.css`. It does not have the standalone palette for static
sites.

## Import from your copy

Change the imports of your app from the package to the copy:

```ts
import { Search } from 'my-app/scribe/search'
import { CommandPalette, PaletteMachine, commandContext } from 'my-app/scribe/palette'
import { typesense } from 'my-app/scribe/providers/typesense'
```

Import all the palette names from one source. A copy of the palette has its own machine and its
own context registry. `<CommandPalette>` from the copy does not see the values that
`commandContext` from npm gives.

The copies are TypeScript (`.gts` and `.ts`), as the source of Scribe is. Your app needs
TypeScript and `@babel/plugin-transform-typescript` in its Babel config. The CLI tells you when
your `package.json` does not have `typescript`.

## What stays on npm

A copy is your layer. Its dependencies stay in packages:

- **The contracts.** `@scribe-ts/core` (the `SearchProvider` interface and the query model),
  `@scribe-ts/protocol` and `@scribe-ts/commands-client`. The providers, the palette and the
  servers agree through them, so the CLI does not copy them.
- **The state machines.** `@switchyard-ts/core` and `@switchyard-ts/ember`. The copy of the
  search imports `@switchyard-ts/ember`, so that a template sees each new status.
- **The styles.** The search and the palette use Joinery components and tokens. Keep the
  imports of `@ember-joinery/ember/tokens.css` and `@ember-joinery/ember/joinery.css`. The copy
  of the palette imports its own `palette.css`.
- **The tests.** A copy keeps its markup, so the [harnesses](../testing/harnesses.md) of
  `@scribe-ts/test-support` test it with no change:

```gts
import { render } from '@ember/test-helpers'
import { ember } from '@harnessed-ts/ember'
import { FakeSearchProvider, SearchHarness } from '@scribe-ts/test-support'
import { Search } from 'my-app/scribe/search'
import { BOOKS, books } from 'my-app/books'

test('the search box finds a book', async function () {
  const provider = new FakeSearchProvider({ books: { schema: books, docs: BOOKS } })
  await render(
    <template>
      <Search @provider={{provider}} @index={{books}} as |s|>
        <s.Input />
        <s.Results as |hit|><s.Hit><s.Highlight @hit={{hit}} @field='title' /></s.Hit></s.Results>
      </Search>
    </template>,
  )
  const search = new SearchHarness(ember())
  await search.input.type('Earthsea')
  await search.results.texts.should.eql(['A Wizard of Earthsea'])
})
```

## scribe.json

The first `add` writes `scribe.json` in the root of your app. It records the folder of the
copies and a hash of each file that the command wrote. With the hashes, a later `add` knows a
changed copy from a copy that you did not change:

```json
{
  "path": "app/scribe",
  "files": {
    "search/components/search.gts": "3f1c…",
    "search/search-state.ts": "9a0e…"
  }
}
```

Commit it with the copies. A later `add` writes into the same folder. To use a different
folder, give `--path` on the first `add` (`npx @scribe-ts/cli add search --path app/lib/scribe`).
After that, `--path` must agree with `scribe.json`. To move the copies, move the files and
change `path`.

## Update a copy

Your copies do not change when Scribe changes. To update a copy, run `add` again with the new
version. The command updates each copy that you did not change. It does not overwrite a copy
that you changed: it asks first, or it keeps your file and tells you.

```bash
npx @scribe-ts/cli@latest add search --dry-run           # the files that change
npx @scribe-ts/cli@latest add search --diff search.gts   # the change to one file
npx @scribe-ts/cli@latest add search --overwrite         # use the new version
```

`--dry-run` shows each file as `create`, `update`, `overwrite` or `unchanged`, and the npm
packages that the command installs. Without a file name, `--diff` shows the first five changed
files. With `--yes`, or with no terminal (in CI), `add` keeps the files that you changed and
lists them.

## Options

```bash
npx @scribe-ts/cli add [parts...] [options]
```

| Option          | Short | What it does                                                       |
| --------------- | ----- | ------------------------------------------------------------------ |
| `--yes`         | `-y`  | Do not ask. Files that you changed stay as they are.               |
| `--overwrite`   | `-o`  | Overwrite the files that exist.                                    |
| `--cwd <cwd>`   | `-c`  | The folder of your app. The default is the current folder.         |
| `--all`         | `-a`  | Add all the parts.                                                 |
| `--path <path>` | `-p`  | The folder of the copies. The default is `app/scribe`.             |
| `--silent`      | `-s`  | Show no output.                                                    |
| `--dry-run`     |       | Show the changes, and write nothing.                               |
| `--diff [file]` |       | Show the diffs: the first five changed files, or the named file.   |
| `--view [file]` |       | Show the files of this version: the first five, or the named file. |

They are the options of the `add` command of shadcn/ui, with the same names.

## What the CLI does not copy

- **The servers.** `@scribe-ts/server`, the Express, Fastify, Hono and Next.js adapters, and the
  Rails, Python and Laravel packages run on your server, not in your Ember app. Install them
  (see [Installation](installation.md)).
- **The test packages.** `@scribe-ts/test-support` and `@scribe-ts/conformance`. Install them as
  dev dependencies.
- **The standalone palette.** It is a bundle for static sites. Use it from npm or a CDN.
