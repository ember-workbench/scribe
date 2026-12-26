#!/usr/bin/env node
//
// Publish every npm package of the repo that is not already on the registry.
//
//   node scripts/release-kit/publish.mjs             # publish what is missing (build first)
//   node scripts/release-kit/publish.mjs --dry-run   # pack and validate, publish nothing
//
// Part of the Ember Workbench release kit (see README.md next to this file). Only the npm job
// of release.yml runs it, on a pushed v* tag. The packages are the folders that
// release-kit.json names in "npm.packages".
//
// This replaces `changeset publish`, which cannot publish a pnpm workspace
// correctly. Changesets picks its publish tool from the workspace it finds:
//
//   if (packageManager === "pnpm") return pnpm_exports;
//
// -- and pnpm publish supports neither OIDC trusted publishing
// (https://github.com/pnpm/pnpm/issues/9812) nor provenance. Changesets never
// passes --provenance either; it relies on npm reading NPM_CONFIG_PROVENANCE,
// which pnpm ignores, so a release would ship unsigned, and an OIDC release
// would not ship at all.
//
// Neither tool can do the whole job alone, so each does the half it is good at:
//
//   pnpm pack     resolves "workspace:^" to a real version range. npm has no
//                 idea what the workspace protocol is and would publish the
//                 literal string, breaking every install.
//   npm publish   speaks OIDC and generates provenance.
//
// Everything else changesets does -- versioning, changelogs, the fixed group --
// is untouched. Only the publish step moves.
//
// Packages publish in dependency order. Before the first publish, a preflight
// refuses the whole run if any package would depend on a workspace version that
// is neither on the registry nor part of this publish. During the run, a
// package whose workspace dependency failed (or was itself skipped) is skipped
// and reported, never published, and the run exits non-zero. The decisions
// live in ./publish-plan.mjs, which is unit-tested.
//
// When release-kit.json has "npm.legalFiles", each tarball must have those files (a port of
// other work ships its licence and notices); a tarball without them is refused.
//
// Credentials. In CI, npm tries OIDC first: a package that names this repository and
// release.yml as its trusted publisher publishes through OIDC. When the exchange fails (no trust
// setting yet), npm uses NODE_AUTH_TOKEN, which release.yml sets from the NPM_TOKEN secret, if
// the repo has one (ember-workbench/release-kit/token.mjs writes it). On a laptop, npm uses your
// login, or the token file that token.mjs writes (NPM_CONFIG_USERCONFIG).
//
// Staging. When npm answers E_STAGE_REQUIRED (a stage-only token, or a trust setting that only
// allows a stage), the script stages the same tarball with `npm stage publish`. A staged version
// is not live: approve it on npmjs.com (Staged Packages, one 2FA for a batch) or with
// `npm stage approve <id>`. A staged version is not in the packument, so approve or reject it
// before you run the release again.
//
// Prints "New tag: name@version" per publish, the line changesets/action looks
// for when it creates GitHub releases.
import { execFileSync, spawnSync } from 'node:child_process'
import { appendFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { preflight, publishAll, stageRequired, succeeded } from './publish-plan.mjs'
import { findRoot, npmVersions, npmWorkspace, publicPackages, readConfig } from './registry.mjs'

const DRY_RUN = process.argv.includes('--dry-run')

const root = findRoot(process.cwd())
if (!root) {
  process.stderr.write('publish: no release-kit.json in this folder or above it\n')
  process.exit(2)
}
const config = readConfig(root)

// Provenance needs a CI provider with an OIDC token. Asking for it on a laptop
// fails with a bare EUSAGE, so only request it where it can work -- and say so
// when it is skipped, rather than quietly shipping something unsigned.
const inCI = process.env.GITHUB_ACTIONS === 'true'

const log = msg => process.stdout.write(`${msg}\n`)

// Every workspace package, private ones included: a public package that
// depended on a private one would publish a dependency nobody can install, and
// the preflight below has to be able to see that.
const workspacePackages = npmWorkspace(config, { root })
const workspace = new Map(workspacePackages.map(({ manifest }) => [manifest.name, manifest]))
const packages = publicPackages(workspacePackages)

log(`Publishing from ${config.npm.packagesDir}/ (${packages.length} public packages)`)
log(inCI ? '  provenance: enabled (CI)' : '  ! not running in CI: provenance will be skipped')
if (DRY_RUN) log('  dry run: packing and validating, publishing nothing')

// Ask the registry about every package once, up front: the preflight needs
// the whole picture before the first publish, not one package at a time.
const registry = new Map()
for (const name of workspace.keys()) registry.set(name, await npmVersions(name, fetch))

// Refuse to start a release that cannot finish. A dependency that is neither
// on the registry nor about to be published would leave its dependents
// pointing at a version that does not exist, and npm never lets a version
// number be reused to fix that.
const problems = preflight({ packages, workspace, registry })
if (problems.length) {
  log('\nNot publishing anything:')
  for (const problem of problems) log(`  ✗ ${problem}`)
  process.exit(1)
}

const staging = mkdtempSync(join(tmpdir(), `${config.slug}-publish-`))
const staged = []

const publish = pkg => {
  const { name, version } = pkg.manifest

  // pnpm writes the tarball and reports its path on the last line.
  const packed = execFileSync('pnpm', ['pack', '--pack-destination', staging], {
    cwd: join(root, pkg.dir),
    encoding: 'utf8',
  })
    .trim()
    .split('\n')
    .pop()
    .trim()

  // Guard the rewrite rather than trust it: publishing a literal
  // "workspace:^" would break every install, and it is invisible until
  // someone tries to install the result.
  const manifest = JSON.parse(
    execFileSync('tar', ['-xzOf', packed, 'package/package.json'], { encoding: 'utf8' }),
  )
  const unresolved = Object.entries({
    ...manifest.dependencies,
    ...manifest.peerDependencies,
    ...manifest.optionalDependencies,
  }).filter(([, range]) => String(range).startsWith('workspace:'))

  if (unresolved.length) {
    throw new Error(
      `workspace protocol survived packing: ${unresolved.map(([n, r]) => `${n}@${r}`).join(', ')}`,
    )
  }

  if (config.npm.legalFiles.length) {
    const contents = execFileSync('tar', ['-tzf', packed], { encoding: 'utf8' }).split('\n')
    const missing = config.npm.legalFiles.filter(file => !contents.includes(`package/${file}`))
    if (missing.length) throw new Error(`the tarball has no ${missing.join(' or ')}`)
  }

  const args = ['publish', packed, '--access', 'public']
  if (inCI) args.push('--provenance')
  if (DRY_RUN) args.push('--dry-run')

  // npm refuses to publish a prerelease without an explicit tag, rather
  // than guess that 0.3.0-next.0 should not become "latest". Changesets
  // pre mode produces exactly these versions, so name the tag after the
  // prerelease identifier: 0.3.0-next.0 publishes under "next".
  const prerelease = version.includes('-') ? version.split('-')[1].split('.')[0] : null
  if (prerelease) args.push('--tag', prerelease)

  // stderr is read for E_STAGE_REQUIRED, then shown as it is.
  const npm = argv => {
    const run = spawnSync('npm', argv, { stdio: ['inherit', 'inherit', 'pipe'], encoding: 'utf8' })
    process.stderr.write(run.stderr ?? '')
    if (run.error) throw run.error
    return run
  }
  let run = npm(args)
  if (run.status !== 0 && stageRequired(run.stderr ?? '')) {
    log(`  npm allows only a stage for ${name}: staging it`)
    run = npm(['stage', ...args])
    if (run.status !== 0) throw new Error(`npm stage publish exited with ${run.status}`)
    staged.push(`${name}@${version}`)
    log(`  ◐ ${name}@${version} staged: approve it on npmjs.com`)
    return
  }
  if (run.status !== 0) throw new Error(`npm publish exited with ${run.status}`)

  if (DRY_RUN) {
    log(`  → would publish ${name}@${version}`)
  } else {
    log(`  ✓ ${name}@${version}`)
    // The line changesets/action parses to open a GitHub release.
    log(`New tag: ${name}@${version}`)
  }
}

// One package failing does not strand the ones that do not depend on it, and a
// re-run picks up whatever is still missing. Anything that does depend on it
// -- directly or through another package -- is skipped, never published
// against a dependency that is not there.
let results
try {
  results = await publishAll({ packages, workspace, registry, publish, log })
} finally {
  rmSync(staging, { recursive: true, force: true })
}

const verb = DRY_RUN ? 'would publish' : 'published'
log(
  `\n${results.published.length - staged.length} ${verb}, ${staged.length} staged, ${results.already.length} already up to date, ` +
    `${results.failed.length} failed, ${results.skipped.length} skipped`,
)
if (results.failed.length) log(`failed: ${results.failed.join(', ')}`)
if (staged.length) {
  const text = [
    `${staged.length} staged, not live: ${staged.join(', ')}`,
    'Approve them on npmjs.com (Staged Packages, one 2FA for a batch), or run `npm stage list` and `npm stage approve <id>`.',
  ]
  log(`\n${text.join('\n')}`)
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### npm\n\n${text.join('\n\n')}\n`)
}
if (results.skipped.length) log(`skipped (a dependency failed): ${results.skipped.join(', ')}`)

if (!succeeded(results)) process.exit(1)
