// The site shows the shared Ember Workbench "Works on" rack at the top of #servers: a gem for each
// host of the server packages. Its source is workbench-works-on.json.
// `node scripts/workbench-works-on/works-on.mjs` writes it, and `--registries` updates the versions.
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('..', import.meta.url))

test('the Works on rack is current, and each entry names a package folder of the repo', async () => {
  assert.ok(
    existsSync(new URL('../workbench-works-on.json', import.meta.url)),
    'workbench-works-on.json is missing',
  )
  const { check } = await import('./workbench-works-on/works-on.mjs')
  assert.deepEqual(check(ROOT), [])
})

test('the rack has each server and each search adapter of the repo', () => {
  const config = JSON.parse(
    readFileSync(new URL('../workbench-works-on.json', import.meta.url), 'utf8'),
  )
  const paths = config.shelves.flatMap(shelf => shelf.entries.map(entry => entry.path)).sort()
  assert.deepEqual(paths, [
    'packages/algolia',
    'packages/elasticsearch',
    'packages/express',
    'packages/fastify',
    'packages/hono',
    'packages/local',
    'packages/meilisearch',
    'packages/next',
    'packages/pinecone',
    'packages/postgres',
    'packages/postgrest',
    'packages/typesense',
    'php/scribe-laravel',
    'python/scribe-django',
    'python/scribe-fastapi',
    'ruby/scribe-rails',
  ])
})
