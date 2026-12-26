# @scribe-ts/cli

Copy the source of the [Scribe](https://ember-workbench.dev/scribe/) search, palette and
providers into your Ember app, and update it: the `add` command of shadcn/ui, for Ember. The
command is `scribe`.

```bash
npx @scribe-ts/cli add search
```

This command writes the source of `@scribe-ts/ember` into `app/scribe/search/`: `<Search>`, its
parts, the search resource and the helpers. Then it installs the npm packages that the copies
import, for example `@scribe-ts/core` and `@switchyard-ts/ember`. You own the copies. Change them
as necessary.

## The parts

`npx @scribe-ts/cli list` shows the names.

| Part                                                                                                 | What it is                                                                                     |
| ---------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `search`                                                                                             | All of `@scribe-ts/ember`, in `app/scribe/search/`.                                            |
| `palette`                                                                                            | The palette, the cheatsheet, the history panel and `commandContext`, in `app/scribe/palette/`. |
| `typesense`, `meilisearch`, `algolia`, `elasticsearch`, `postgres`, `postgrest`, `local`, `pinecone` | The search providers, in `app/scribe/providers/<name>/`.                                       |

Each part is the full source of one package, so a copy is a drop-in for the package. Change the
import in your app:

```ts
// Before
import { Search } from '@scribe-ts/ember'
import { CommandPalette, PaletteMachine, commandContext } from '@scribe-ts/palette'
import { typesense } from '@scribe-ts/typesense'

// After
import { Search } from 'my-app/scribe/search'
import { CommandPalette, PaletteMachine, commandContext } from 'my-app/scribe/palette'
import { typesense } from 'my-app/scribe/providers/typesense'
```

Import all the palette names from one source. A copy of the palette has its own machine and
its own context registry: `<CommandPalette>` from the copy does not see the values of
`commandContext` from npm.

These packages are not parts: `@scribe-ts/core`, `@scribe-ts/protocol` and
`@scribe-ts/commands-client`. They are the contracts between the providers, the palette and the
servers. The copies install them from npm. The servers (`server`, `express`, `fastify`, `hono`,
`next`), `conformance`, `test-support`, `skills` and the standalone palette for static sites are
not parts. They do not go in an Ember app.

The copies are TypeScript (`.gts` and `.ts`). Your app needs TypeScript and
`@babel/plugin-transform-typescript`. The search and the palette use the components and the CSS
of Joinery: import `@ember-joinery/ember/tokens.css` and `@ember-joinery/ember/joinery.css`. The
copy of the palette imports its own `palette.css`. The harnesses of `@scribe-ts/test-support`
find your copies.

## Commands

```bash
scribe add [parts...] [options]
scribe list
```

| Option          | Short | What it does                                                                      |
| --------------- | ----- | --------------------------------------------------------------------------------- |
| `--yes`         | `-y`  | Do not ask. Files that you changed stay as they are.                              |
| `--overwrite`   | `-o`  | Overwrite the files that exist                                                    |
| `--cwd <cwd>`   | `-c`  | The folder of your app (default: the current folder)                              |
| `--all`         | `-a`  | Add all the parts                                                                 |
| `--path <path>` | `-p`  | The folder of the copies (default: the path in `scribe.json`, or `app/scribe`)    |
| `--silent`      | `-s`  | Show no output                                                                    |
| `--dry-run`     |       | Show the changes, and write nothing                                               |
| `--diff [path]` |       | Show the diffs: the first five changed files, or the named file. Writes nothing   |
| `--view [path]` |       | Show the files of this version: the first five, or the named file. Writes nothing |

The first `add` writes `scribe.json`: the path of the copies, and a hash of each file that it
wrote. Later commands read it. Commit it with the copies.

`scribe --version` shows the version. `--help` shows the usage.

## Update the copies

Run `add` again with the version that you want. A copy that you did not change gets the new
version. The CLI never overwrites a copy that you changed without a question:

```bash
npx @scribe-ts/cli@latest add search --dry-run              # the files that change
npx @scribe-ts/cli@latest add search --diff search.gts      # the change to one file
npx @scribe-ts/cli@latest add search --overwrite            # use the new version
```

The guide page [Copy the source](https://ember-workbench.dev/scribe/guide/getting-started/copy.md)
has the details.
