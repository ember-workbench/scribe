// The two types and the English formatter of the msgid contract
// (https://github.com/joegaudet/msgid/blob/main/packages/msgid/CONTRACT.md). A library does not
// depend on msgid at runtime: it declares the types and formats English itself.

/** A built-in string. */
export interface Message {
  /** Stable key, `scribe.<component>.<name>`: `scribe.palette.noResults`. */
  id: string
  /** English text, and the gettext msgid. Placeholders are `{name}`. */
  message: string
  /** English plural, and the gettext msgid_plural. Chosen by `values.count`. */
  plural?: string
  /** gettext msgctxt, to tell apart equal English strings with different meanings. */
  context?: string
  /** A note for translators (gettext `#.` comment, ICU description). */
  description?: string
}

/**
 * What translates the built-in strings, registered as `translator:main`:
 *
 *   owner.register('translator:main', translator, { instantiate: false })
 */
export interface Translator {
  /** BCP 47 locale. Make it tracked, so a locale change re-renders. */
  readonly locale: string
  /** The translated, interpolated string. Falls back to English itself when it has none. */
  t(message: Message, values?: Record<string, unknown>): string
}

/**
 * A message in English: `plural` when `values.count` is a number (not NaN) that English does not
 * call one, with each `{name}` replaced by `String(values[name])`. An unknown placeholder stays.
 * It matches `format()` of msgid; a unit test compares them.
 */
export function format(message: Message, values: Record<string, unknown> = {}): string {
  const { count } = values
  const text =
    message.plural !== undefined &&
    typeof count === 'number' &&
    !Number.isNaN(count) &&
    new Intl.PluralRules('en').select(count) !== 'one'
      ? message.plural
      : message.message
  return text.replace(/\{(\w+)\}/g, (placeholder, name: string) =>
    Object.hasOwn(values, name) ? String(values[name]) : placeholder,
  )
}
