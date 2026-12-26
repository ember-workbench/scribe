import { module, test } from 'qunit'

/**
 * The guide shows two ways in: `pnpm add` and `npx @scribe-ts/cli add`, the CLI that copies the
 * source into an app (getting-started/copy.md). These tests hold the guide to the manifest of the
 * CLI (packages/cli/registry, written by `pnpm build`): each copy command names parts that the
 * CLI has, a page that installs a package that the CLI copies also has its copy command, and the
 * copy page names each part.
 */
const pages = import.meta.glob<string>('../../app/templates/**/*.md', {
  query: '?raw',
  import: 'default',
  eager: true,
})
const manifests = Object.values(
  import.meta.glob<{ items: Record<string, { package: string }> }>(
    '../../../packages/cli/registry/manifest.json',
    { import: 'default', eager: true },
  ),
)
const items = manifests[0]?.items ?? {}

/** The part names of each copy command on a page. */
const copyCommands = (source: string): string[][] =>
  [...source.matchAll(/npx @scribe-ts\/cli(?:@[\w.]+)? add ([^\n`]+)/g)].map(match =>
    // Flags, file names (`--diff search.gts`), placeholders (`[parts...]`) and the words of a
    // shell comment are not names.
    match[1]!
      .replace(/#.*/, '')
      .split(/\s+/)
      .filter(arg => /^[a-z][a-z-]*$/.test(arg)),
  )

/** The packages that the `pnpm add` commands of a page install. */
const installs = (source: string): string[] =>
  (source.match(/pnpm add [^\n]*/g) ?? []).flatMap(
    command => command.match(/@scribe-ts\/[a-z-]+/g) ?? [],
  )

module('Unit | copy commands', function () {
  test('the manifest of the CLI is built', function (assert) {
    assert.strictEqual(manifests.length, 1, 'run `pnpm build` to write packages/cli/registry')
  })

  test('each copy command names parts that the CLI has', function (assert) {
    let checked = 0
    for (const [path, source] of Object.entries(pages)) {
      for (const names of copyCommands(source)) {
        for (const name of names) {
          checked++
          assert.true(name in items, `${path}: ${name}`)
        }
      }
    }
    assert.true(checked > 0, `checked ${checked} names`)
  })

  test('a page that installs a package that the CLI copies has its copy command', function (assert) {
    let checked = 0
    for (const [path, source] of Object.entries(pages)) {
      const copied = new Set(copyCommands(source).flat())
      for (const pkg of installs(source)) {
        for (const [name, item] of Object.entries(items)) {
          if (item.package !== pkg) continue
          checked++
          assert.true(copied.has(name), `${path} installs ${pkg}, but has no copy of ${name}`)
        }
      }
    }
    assert.true(checked > 0, `checked ${checked} installs`)
  })

  test('the copy page names each part', function (assert) {
    const page = Object.entries(pages).find(([path]) =>
      path.endsWith('/getting-started/copy.md'),
    )?.[1]
    assert.ok(page, 'getting-started/copy.md exists')
    for (const name of Object.keys(items)) {
      assert.true(page?.includes(`\`${name}\``), `copy.md names ${name}`)
    }
  })
})
