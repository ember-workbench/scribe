// The registry of this repo: copy.config.json gives the search UI, the palette and each search
// provider of Scribe, and a copy of each one has every file that it imports.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildRegistry } from '../lib/build-registry.mjs'
import { run } from '../lib/copy.mjs'

const pkg = join(dirname(fileURLToPath(import.meta.url)), '..')
const outDir = mkdtempSync(join(tmpdir(), 'scribe-registry-'))
const manifest = buildRegistry({ configFile: join(pkg, 'copy.config.json'), outDir })
const version = JSON.parse(readFileSync(join(pkg, 'package.json'), 'utf8')).version

const PROVIDERS = [
  'algolia',
  'elasticsearch',
  'local',
  'meilisearch',
  'pinecone',
  'postgres',
  'postgrest',
  'typesense',
]

/** Runs the CLI in `cwd` with no terminal. Resolves to the exit code, the output and the installs. */
async function cli(argv, cwd) {
  const out = []
  const installs = []
  const code = await run(argv, {
    cwd,
    registryDir: outDir,
    isTTY: false,
    stdout: text => out.push(text),
    stderr: text => out.push(text),
    install: (pm, specs) => installs.push({ pm, specs }),
  })
  return { code, out: out.join(''), installs }
}

/** A new app folder with a package.json. */
function app(packageJson = { name: 'my-app' }) {
  const cwd = mkdtempSync(join(tmpdir(), 'scribe-app-'))
  writeFileSync(join(cwd, 'package.json'), JSON.stringify(packageJson))
  return cwd
}

test('the registry has the search, the palette and each search provider', () => {
  assert.deepEqual(Object.keys(manifest.items).sort(), ['palette', 'search', ...PROVIDERS].sort())
  assert.equal(manifest.command, 'scribe')
  assert.equal(manifest.config, 'scribe.json')
  assert.equal(manifest.path, 'app/scribe')
  assert.equal(manifest.version, version)
})

test('each file of each item is in the registry', () => {
  for (const [name, item] of Object.entries(manifest.items)) {
    for (const file of item.files)
      assert.ok(existsSync(join(outDir, 'files', file)), `${name}: ${file}`)
    for (const other of item.registryDependencies)
      assert.ok(manifest.items[other], `${name}: ${other}`)
    for (const dependency of item.dependencies) {
      assert.ok(manifest.dependencies[dependency], `${name}: ${dependency}`)
    }
  }
})

test('the registry has no server, conformance, test-support or standalone code', () => {
  const packages = new Set(Object.values(manifest.items).map(item => item.package))
  for (const name of ['server', 'express', 'fastify', 'hono', 'next', 'conformance']) {
    assert.ok(!packages.has(`@scribe-ts/${name}`), name)
  }
  assert.ok(!packages.has('@scribe-ts/test-support'))
  const files = Object.values(manifest.items).flatMap(item => item.files)
  assert.ok(!files.includes('palette/standalone.gts'))
  assert.ok(!files.includes('palette/build-index.ts'))
})

test('the search copy has its parts and the Switchyard adapter for Ember', () => {
  const { files, dependencies } = manifest.items.search
  for (const file of ['index.ts', 'components/search.gts', 'components/search-input.gts']) {
    assert.ok(files.includes(`search/${file}`), file)
  }
  assert.ok(files.includes('search/search-resource.ts'))
  assert.ok(files.includes('search/query-params.ts'))
  assert.ok(dependencies.includes('@switchyard-ts/ember'))
  assert.ok(dependencies.includes('@ember-joinery/ember'))
})

test('the palette copy has its components, its modifier, its machine and its CSS', () => {
  const { files, dependencies } = manifest.items.palette
  for (const file of [
    'index.ts',
    'components/command-palette.gts',
    'components/cheatsheet.gts',
    'components/history-panel.gts',
    'modifiers/command-context.ts',
    'machine.ts',
    'context.ts',
    'palette.css',
  ]) {
    assert.ok(files.includes(`palette/${file}`), file)
  }
  assert.ok(dependencies.includes('@scribe-ts/commands-client'))
  assert.equal(manifest.dependencies['@scribe-ts/commands-client'], `^${version}`)
})

test('each provider is one folder under providers/ and installs @scribe-ts/core', () => {
  for (const name of PROVIDERS) {
    const item = manifest.items[name]
    assert.equal(item.package, `@scribe-ts/${name}`)
    assert.ok(item.files.includes(`providers/${name}/index.ts`), name)
    assert.ok(item.dependencies.includes('@scribe-ts/core'), name)
  }
  assert.ok(manifest.items.local.files.includes('providers/local/engines.ts'))
  assert.ok(manifest.items.postgrest.files.includes('providers/postgrest/migration.ts'))
  assert.equal(manifest.dependencies['@scribe-ts/core'], `^${version}`)
})

test('list shows each item', async () => {
  const { code, out } = await cli(['list'], app())
  assert.equal(code, 0)
  assert.deepEqual(out.trim().split('\n').sort(), ['palette', 'search', ...PROVIDERS].sort())
})

test('add search copies the search into app/scribe and installs its packages', async () => {
  const cwd = app()
  const { code, out, installs } = await cli(['add', 'search'], cwd)
  assert.equal(code, 0)
  for (const file of manifest.items.search.files) {
    assert.equal(
      readFileSync(join(cwd, 'app/scribe', file), 'utf8'),
      readFileSync(join(outDir, 'files', file), 'utf8'),
      file,
    )
  }
  assert.match(out, /Created app\/scribe\/search\/components\/search\.gts/)
  assert.ok(existsSync(join(cwd, 'scribe.json')))
  assert.equal(installs[0].pm, 'npm')
  assert.ok(installs[0].specs.includes(`@scribe-ts/core@^${version}`))
  assert.ok(installs[0].specs.some(spec => spec.startsWith('@switchyard-ts/ember@')))
  assert.match(out, /tokens\.css/)
})

test('add typesense copies one provider and installs only @scribe-ts/core', async () => {
  const cwd = app({ name: 'my-app', dependencies: { '@ember-joinery/ember': '^1.0.1' } })
  const { code, out, installs } = await cli(['add', 'typesense'], cwd)
  assert.equal(code, 0)
  assert.ok(existsSync(join(cwd, 'app/scribe/providers/typesense/index.ts')))
  assert.deepEqual(installs[0].specs, [`@scribe-ts/core@^${version}`])
  assert.doesNotMatch(out, /tokens\.css/)
})
