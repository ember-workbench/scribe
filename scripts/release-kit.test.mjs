// The release kit of Ember Workbench: the copy in scripts/release-kit/ and the release.yml that
// it writes from release-kit.json are current, and no other workflow publishes.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { check } from './release-kit/release-kit.mjs'

const ROOT = fileURLToPath(new URL('..', import.meta.url))

test('the release kit is current', () => {
  assert.deepEqual(check(ROOT), [])
})
