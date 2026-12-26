import { describe, expect, it } from 'vitest'
import { Command } from '../src/command.ts'
import { SECTIONS, bySection, mergeSections, sectionOf } from '../src/sections.ts'

describe('sectionOf', () => {
  it('gives the section of the command, else Page for a command with needs, else App', () => {
    class Plain extends Command {
      static id = 'plain'
      static title = 'Plain'
      run() {
        return undefined
      }
    }
    class NoNeeds extends Plain {
      static needs: readonly string[] = []
    }
    class Needs extends Plain {
      static needs = ['note']
    }
    class Tools extends Needs {
      static section = 'tools'
    }
    expect(sectionOf(new Tools())).toBe('tools')
    expect(sectionOf(new Needs())).toBe('page')
    expect(sectionOf(new NoNeeds())).toBe('app')
    expect(sectionOf(new Plain())).toBe('app')
  })
})

describe('mergeSections', () => {
  it('gives the built-in sections by rank when the host gives none', () => {
    expect(mergeSections()).toEqual(SECTIONS)
    expect(mergeSections().map(section => section.id)).toEqual([
      'recent',
      'page',
      'go-to',
      'search',
      'app',
    ])
  })

  it('adds a section of the host at its rank, and lets it replace a built-in section', () => {
    const merged = mergeSections([
      { id: 'tools', title: 'Tools', rank: 15 },
      { id: 'app', title: 'This app', rank: 5 },
    ])
    expect(merged.map(section => section.title)).toEqual([
      'Recent',
      'This app',
      'Page',
      'Tools',
      'Go to',
      'Search',
    ])
  })
})

describe('bySection', () => {
  const items = [
    { name: 'one', section: 'app' },
    { name: 'two', section: 'my tools' },
    { name: 'three', section: 'page' },
    { name: 'four', section: 'app' },
    { name: 'five', section: 'other' },
  ]
  const groups = () => bySection(items, item => item.section, mergeSections())

  it('puts the known sections first, by rank, and keeps the order of the items', () => {
    expect(groups().map(group => [group.title, group.items.map(item => item.name)])).toEqual([
      ['Page', ['three']],
      ['App', ['one', 'four']],
      ['my tools', ['two']],
      ['other', ['five']],
    ])
  })

  it('gives a section that is not known its id as its title, and no group with no item', () => {
    expect(groups().map(group => group.id)).toEqual(['page', 'app', 'my tools', 'other'])
    expect(bySection([], () => 'app', mergeSections())).toEqual([])
  })
})
