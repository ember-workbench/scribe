import type { Hit } from '@scribe-ts/core'
import type { CommandInstance, OptionPage, Step } from './command.ts'

/** The text of a hit or a document: its `title`, its `name`, or its id. */
export const labelOf = (hit: Hit): string => {
  const doc = hit.document as unknown as Record<string, unknown>
  return String(doc['title'] ?? doc['name'] ?? hit.id)
}

/** The typed text and the place of one page of options. */
export interface PageQuery {
  q: string
  /** The cursor of the page, or null for the first page. */
  cursor: string | null
  signal: AbortSignal
}

/**
 * One page of the options of a step: from its function, from its search provider, or from the
 * `options` hook of the command when the step has no `options`.
 */
export async function loadPage(
  command: CommandInstance,
  step: Step,
  { q, cursor, signal }: PageQuery,
): Promise<OptionPage> {
  if (!step.options) {
    if (!command.options) throw new Error(`The step "${step.name}" has no options.`)
    return command.options(step.name, q, { cursor, signal })
  }
  if (typeof step.options === 'function') return step.options(q, { cursor, signal })
  const { search, index, toOption, perPage = 20 } = step.options
  const page = Number(cursor ?? 1)
  const result = await search.search(index, { q, page, perPage, signal })
  const make =
    toOption ??
    ((hit: Hit) => ({ label: labelOf(hit), value: hit.id, preview: { ...hit.document } }))
  return {
    options: result.hits.map(make),
    next: page * perPage < result.total ? String(page + 1) : null,
  }
}
