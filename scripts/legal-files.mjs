#!/usr/bin/env node
//
// Copies the LICENSE of the repository into a package. The tarball then has the Scribe
// licence.
//
//   node ../../scripts/legal-files.mjs .   # from a package: the command its `prepack` runs
//
// The root file is the only copy in git. Each package lists it in `files`, and its
// `prepack` copies it in before the build. scripts/release-kit/publish.mjs refuses a tarball that
// does not have it (`npm.legalFiles` in release-kit.json).
import { copyFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

/** The files every published package carries from the root. */
export const LEGAL_FILES = ['LICENSE']

/** Copies the root's legal files into `packageDir`, replacing any copies already there. */
export function copyLegalFiles(packageDir, root = ROOT) {
  for (const file of LEGAL_FILES) copyFileSync(join(root, file), join(packageDir, file))
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const target = process.argv[2]
  if (!target) {
    process.stderr.write('usage: node scripts/legal-files.mjs <package directory>\n')
    process.exit(2)
  }
  copyLegalFiles(resolve(target))
}
