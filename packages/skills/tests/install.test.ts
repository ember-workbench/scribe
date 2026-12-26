import { existsSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { install } from '../src/index.js'

const SKILLS = ['scribe']
const GUIDE = 'https://ember-workbench.dev/scribe/'

const assets = fileURLToPath(new URL('../assets', import.meta.url))
const files = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap(e =>
    e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)],
  )

describe('install', () => {
  it('writes the skills into .claude, and reports what it wrote', () => {
    const repo = mkdtempSync(join(tmpdir(), 'scribe-skills-'))
    const written = install(repo).map(f => relative(repo, f))
    expect(written.sort()).toEqual(SKILLS.map(s => `.claude/skills/${s}/SKILL.md`).sort())
    for (const s of SKILLS)
      expect(readFileSync(join(repo, `.claude/skills/${s}/SKILL.md`), 'utf8')).toMatch(
        new RegExp(`^---\\nname: ${s}\\ndescription: `),
      )
  })

  it('--dry-run writes nothing', () => {
    const repo = mkdtempSync(join(tmpdir(), 'scribe-skills-'))
    expect(install(repo, { dryRun: true })).toHaveLength(SKILLS.length)
    expect(existsSync(join(repo, '.claude'))).toBe(false)
  })
})

describe('the shipped text', () => {
  it('links each skill to the guide on ember-workbench.dev', () => {
    for (const file of files(assets)) expect(readFileSync(file, 'utf8'), file).toContain(GUIDE)
  })
})
