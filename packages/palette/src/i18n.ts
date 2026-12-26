import { getOwner } from '@ember/owner'
import { format, type Message, type Translator } from './message.ts'
import { sectionMessages } from './messages.ts'

/**
 * A built-in string in the language of the app: the text of its `translator:main` (the msgid
 * contract), or the English text when the app has no translator. The context is a component.
 */
export function translate(
  context: object,
  message: Message,
  values?: Record<string, unknown>,
): string {
  const translator = getOwner(context)?.lookup('translator:main') as Translator | undefined
  return translator?.t(message, values) ?? format(message, values)
}

/** The title of a section: translated for a built-in section, as given for the others. */
export function sectionTitle(context: object, section: { id: string; title: string }): string {
  const message = sectionMessages[section.id]
  return message?.message === section.title ? translate(context, message) : section.title
}
