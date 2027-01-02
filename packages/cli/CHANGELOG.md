# @scribe-ts/cli

## 2.0.0

### Minor Changes

- 2c12ff3: The new `@scribe-ts/cli` package copies the source of the Scribe search, the palette and the
  search providers into your Ember app, as the `add` command of shadcn/ui does:
  `npx @scribe-ts/cli add search`. The command is `scribe`. `list` shows the parts. `add` again
  updates a copy that you did not change, and `--dry-run`, `--diff` and `--view` show the changes
  first.

### Patch Changes

- a631442: `add` finds the package manager of a monorepo: it looks for the lockfile, or for `packageManager`
  in `package.json`, from the folder of your app up to the root of your Git repo. Before, it ran
  `npm install` in an app of a pnpm, yarn or bun monorepo.

  It also stops when the folder of `--cwd` does not exist, and when `--path` is empty and the record
  has another path. It names the JSON file that is not valid, and it accepts a folder such as `..foo`.
