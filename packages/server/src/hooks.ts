// The policy hooks of the app and their answers (ADR 0012).
import type { Filter } from '@scribe-ts/core'
import type { ScribeServerConfig } from './config'

/** `null` and `undefined` mean that there is no hook. Another value must be a function. */
export const isBadHook = (hook: unknown): boolean => hook != null && typeof hook !== 'function'

function check(owner: string, hooks: object | undefined, names: string[]): void {
  for (const name of names)
    if (isBadHook((hooks as Record<string, unknown> | undefined)?.[name]))
      throw new TypeError(`${owner}: \`${name}\` is not a function.`)
}

/** Refuses a configuration with a hook that is not a function, for example `allowed: false`. */
export function checkHooks(config: ScribeServerConfig): void {
  check('The server', config, ['readsAllHistory'])
  check('The search tokens', config.tokens, ['allowed', 'filter'])
  for (const [name, index] of Object.entries(config.search ?? {}))
    check(`The search index "${name}"`, index, ['allowed', 'filter'])
}

/**
 * True when the answer of an `allowed` hook says yes. An empty answer refuses, also `undefined` from
 * a hook with no `return`. An iterator is the answer of a generator, and it says nothing.
 */
export const saysYes = (answer: unknown): boolean =>
  Boolean(answer) && typeof (answer as { next?: unknown }).next !== 'function'

/** The answer of a `filter` hook. Only `null` means no filter. Another empty answer is a mistake. */
export function policyFilter(owner: string, answer: Filter | null): Filter | null {
  if (typeof answer === 'object') return answer
  throw new TypeError(`${owner}: \`filter\` must give a filter or null.`)
}
