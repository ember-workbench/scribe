import { capabilities, setHelperManager } from '@ember/helper'
import type Owner from '@ember/owner'
import { format, type Message, type Translator } from './message.ts'

/**
 * A built-in string in the language of the app: the text of its `translator:main` (the msgid
 * contract), or the English text when the app has no translator.
 */
export function translate(
  owner: Owner,
  message: Message,
  values?: Record<string, unknown>,
): string {
  const translator = owner.lookup('translator:main') as Translator | undefined
  return translator?.t(message, values) ?? format(message, values)
}

interface Args {
  positional: [Message, Record<string, unknown>?]
}

/** `translate` for a template: `{{t messages.emptyTitle}}`. The helper manager has the owner. */
export const t = (() => '') as unknown as (
  message: Message,
  values?: Record<string, unknown>,
) => string

setHelperManager(
  (owner: unknown) => ({
    capabilities: capabilities('3.23', { hasValue: true }),
    createHelper: (_definition: unknown, args: Args) => args,
    getValue: ({ positional: [message, values] }: Args) =>
      translate(owner as Owner, message, values),
  }),
  t,
)
