import type { Command } from './command.ts'
import { messages } from './messages.ts'

/** A section of the command list. A lower rank comes first. */
export interface Section {
  id: string
  title: string
  rank: number
}

/** The built-in sections, in rank order. */
export const SECTIONS: readonly Section[] = [
  { id: 'recent', title: messages.sectionRecent.message, rank: 0 },
  { id: 'page', title: messages.sectionPage.message, rank: 10 },
  { id: 'go-to', title: messages.sectionGoTo.message, rank: 20 },
  { id: 'search', title: messages.sectionSearch.message, rank: 30 },
  { id: 'app', title: messages.sectionApp.message, rank: 40 },
]

/** The section id of a command: its `section`, else `page` with needs, else `app`. */
export const sectionOf = (command: Command): string =>
  command.section ?? (command.needs?.length ? 'page' : 'app')

/** The built-in sections and the sections of the host, by rank. The same id: the host wins. */
export function mergeSections(extra: readonly Section[] = []): Section[] {
  const byId = new Map(SECTIONS.map(section => [section.id, section]))
  for (const section of extra) byId.set(section.id, section)
  return [...byId.values()].sort((a, b) => a.rank - b.rank)
}

/**
 * The items in one group for each section: the known sections in their order, then each other
 * section, with its id as its title. A section with no item gives no group.
 */
export function bySection<T>(
  items: readonly T[],
  idOf: (item: T) => string,
  known: readonly Section[],
): { id: string; title: string; items: T[] }[] {
  const titles = new Map(known.map(section => [section.id, section.title]))
  return [...new Set([...titles.keys(), ...items.map(idOf)])]
    .map(id => ({
      id,
      title: titles.get(id) ?? id,
      items: items.filter(item => idOf(item) === id),
    }))
    .filter(group => group.items.length > 0)
}
