---
'@scribe-ts/cli': minor
---

The new `@scribe-ts/cli` package copies the source of the Scribe search, the palette and the
search providers into your Ember app, as the `add` command of shadcn/ui does:
`npx @scribe-ts/cli add search`. The command is `scribe`. `list` shows the parts. `add` again
updates a copy that you did not change, and `--dry-run`, `--diff` and `--view` show the changes
first.
