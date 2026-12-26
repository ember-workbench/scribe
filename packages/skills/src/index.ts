// Copies the shipped skills into a repo's .claude/.
import { cpSync, readdirSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

// `assets/skills` goes to `.claude/skills`.
const assets = join(dirname(fileURLToPath(import.meta.url)), '..', 'assets')

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(e =>
    e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)],
  )
}

/**
 * Writes the skills into `<repo>/.claude/skills/`, and replaces older copies. Returns the paths.
 */
export function install(repo: string, { dryRun = false }: { dryRun?: boolean } = {}): string[] {
  const target = join(repo, '.claude')
  const written = files(assets).map(f => join(target, relative(assets, f)))
  if (!dryRun) cpSync(assets, target, { recursive: true })
  return written
}
