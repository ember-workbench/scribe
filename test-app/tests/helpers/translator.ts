/** A message in the msgid shape, as the Scribe components give it to a translator. */
interface Message {
  id: string
  message: string
  plural?: string
}

/**
 * A test translator: the text in `texts` for a known id, else the English text with each
 * `{name}` filled. Register it as `translator:main`.
 */
export function translatorOf(texts: Record<string, string>) {
  return {
    locale: 'fr',
    t(message: Message, values: Record<string, unknown> = {}): string {
      const text = texts[message.id] ?? message.message
      return text.replace(/\{(\w+)\}/g, (_, name: string) => String(values[name]))
    },
  }
}
