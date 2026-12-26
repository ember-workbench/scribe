// The site and the guide show the shared Ember Workbench footer. Its source is
// workbench-footer.json. `node scripts/workbench-footer/footer.mjs` writes it.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('..', import.meta.url))

test('the Workbench footer is current on each page', async () => {
  const { check } = await import('./workbench-footer/footer.mjs')
  assert.deepEqual(check(ROOT), [])
})
