import { describe, expect, it } from 'vitest'
import { format as reference } from 'msgid'
import { format, type Message } from '../src/message.ts'
import { messages } from '../src/messages.ts'

/** Values for each placeholder of a message, with this count. */
const valuesOf = (text: string, count: number) =>
  Object.fromEntries(
    [...text.matchAll(/\{(\w+)\}/g)].map(([, name]) => [name, name === 'count' ? count : name]),
  )

describe('format', () => {
  it('matches the format of msgid for each message', () => {
    const all: Message[] = Object.values(messages)
    for (const message of all) {
      for (const count of [0, 1, 2, 5]) {
        const values = { count, ...valuesOf(message.message + (message.plural ?? ''), count) }
        expect(format(message, values)).toBe(reference(message, values))
      }
      expect(format(message)).toBe(reference(message))
    }
  })

  it('does not take a NaN count as a plural count', () => {
    const message = { id: 'test.items', message: '{count} item', plural: '{count} items' }
    expect(format(message, { count: Number.NaN })).toBe('NaN item')
    expect(format(message, { count: 2 })).toBe('2 items')
  })

  it('leaves an unknown placeholder as written', () => {
    expect(format({ id: 'test.hello', message: 'Hello {name}' }, {})).toBe('Hello {name}')
  })
})
