#!/usr/bin/env node
//
// Keep only the built files whose version the registry does not have.
//
//   node scripts/release-kit/unpublished.mjs pypi dist/pypi        # sdists and wheels
//   node scripts/release-kit/unpublished.mjs rubygems dist/gems    # gems
//
// Part of the Ember Workbench release kit (see README.md next to this file). The build jobs of
// release.yml run it. The versions of the Python packages and the gems are not tied to the v*
// tag, so a release can have nothing new for PyPI or RubyGems.org. This script deletes each
// file of a version that is on the registry, and writes `publish=true` to $GITHUB_OUTPUT only
// when a file is left. With nothing new, the publish job does not run, so it does not ask the
// registry for a token.
//
// A file that belongs to no name in release-kit.json stops the run: it would publish a name
// that has no trusted publisher.
import { appendFileSync, readdirSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  findRoot,
  parseGemFile,
  parsePythonFile,
  pypiHas,
  readConfig,
  rubygemsHas,
} from './registry.mjs'

const REGISTRIES = {
  pypi: { label: 'PyPI', parse: parsePythonFile, has: pypiHas },
  rubygems: { label: 'RubyGems.org', parse: parseGemFile, has: rubygemsHas },
}

/**
 * Sorts the files of `dir` into new ones and published ones. Returns
 * { keep: [file], drop: [file], unknown: [file], lines: [string] }.
 */
export async function plan({ registry, files, names, fetch }) {
  const { label, parse, has } = REGISTRIES[registry]
  const result = { keep: [], drop: [], unknown: [], lines: [] }
  const known = new Map()
  for (const file of files.sort()) {
    if (registry === 'rubygems' && !file.endsWith('.gem')) continue
    const parsed = parse(file, names)
    if (!parsed) {
      result.unknown.push(file)
      result.lines.push(`  ✗ ${file}: no name in release-kit.json`)
      continue
    }
    const id = `${parsed.name}@${parsed.version}`
    if (!known.has(id)) known.set(id, await has(parsed.name, parsed.version, fetch))
    if (known.get(id)) {
      result.drop.push(file)
      result.lines.push(`  = ${file}: ${label} has ${id}`)
    } else {
      result.keep.push(file)
      result.lines.push(`  + ${file}: new`)
    }
  }
  return result
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [registry, dir] = process.argv.slice(2)
  if (!(registry in REGISTRIES) || !dir) {
    console.error('usage: unpublished.mjs <pypi | rubygems> <folder of built files>')
    process.exit(2)
  }
  const root = findRoot(process.cwd())
  if (!root) {
    console.error('unpublished: no release-kit.json in this folder or above it')
    process.exit(2)
  }
  const names = readConfig(root)[registry].map(entry => entry.name)
  const result = await plan({ registry, files: readdirSync(dir), names, fetch })
  for (const line of result.lines) console.log(line)
  if (result.unknown.length) process.exit(1)
  for (const file of result.drop) rmSync(join(dir, file))
  const publish = result.keep.length > 0
  console.log(publish ? `${result.keep.length} new file(s) to publish` : 'nothing new to publish')
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `publish=${publish}\n`)
}
