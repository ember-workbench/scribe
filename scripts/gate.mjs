#!/usr/bin/env node
// `pnpm gate`: every check that CI runs, in the order that CI runs them. CI (ci.yml) runs this
// script and nothing else, so the local gate and CI are the same. docs/gate.md explains it.
//
//   volta run --node 24.11.1 pnpm gate      # all the steps
//   pnpm gate --from lint                   # from one step to the end
//
// Each step must pass. The script stops at the first step that fails and prints a summary.
import { spawnSync } from 'node:child_process'

export const STEPS = [
  ['format', 'pnpm format:check'],
  ['build', 'pnpm build'],
  ['lint', 'pnpm lint'],
  ['typecheck', 'pnpm typecheck'],
  ['unit', 'pnpm test'],
  ['ember', 'pnpm test:ember'],
  ['guide', 'pnpm test:guide'],
  ['ruby', 'pnpm test:ruby'],
  ['python', 'pnpm test:python'],
  ['php', 'pnpm test:php'],
  ['conformance', 'pnpm conformance'],
]

/** The steps from the step `from` to the end. All the steps without it. */
export function stepsFrom(from) {
  if (from === undefined) return STEPS
  const index = STEPS.findIndex(([name]) => name === from)
  if (index === -1)
    throw new Error(`gate: no step ${from}; the steps are ${STEPS.map(([n]) => n).join(', ')}`)
  return STEPS.slice(index)
}

/** ESLint and the Ember builds need Node 24 (AGENTS.md). */
export const NODE_MAJOR = 24

function main() {
  const major = Number(process.versions.node.split('.')[0])
  if (major < NODE_MAJOR) {
    console.error(
      `gate: Node ${process.versions.node}; use Node ${NODE_MAJOR}: volta run --node 24.11.1 pnpm gate`,
    )
    process.exit(1)
  }
  const fromArg = process.argv.indexOf('--from')
  const steps = stepsFrom(fromArg === -1 ? undefined : process.argv[fromArg + 1])
  const results = []
  for (const [name, command] of steps) {
    console.log(`\n== gate: ${name} (${command})`)
    const started = Date.now()
    const { status } = spawnSync(command, { shell: true, stdio: 'inherit' })
    results.push({ name, ok: status === 0, seconds: Math.round((Date.now() - started) / 1000) })
    if (status !== 0) break
  }
  console.log('\n== gate summary')
  for (const { name, ok, seconds } of results)
    console.log(`${ok ? 'pass' : 'FAIL'}  ${name} (${seconds}s)`)
  const failed = results.some(result => !result.ok)
  if (!failed) console.log('gate: all steps pass')
  process.exit(failed ? 1 : 0)
}

if (import.meta.url === `file://${process.argv[1]}`) main()
