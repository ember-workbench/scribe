import { describe, expect, expectTypeOf, it } from 'vitest'
import {
  Command,
  CommandRegistry,
  available,
  type Context,
  type OptionPage,
  type Run,
  type Undo,
} from '../src/command.ts'

class PinNote extends Command {
  static id = 'note.pin'
  static title = 'Pin the note'
  static aliases = ['favorite']
  static keys = ['Mod+P']
  static needs = ['note'] as const
  static steps = [{ name: 'color', title: 'Choose a color' }] as const

  pinned: string[] = []

  run({ args, context }: Run<typeof PinNote>) {
    expectTypeOf(context.note).toEqualTypeOf<string>()
    expectTypeOf(args.color).toEqualTypeOf<string>()
    expectTypeOf(context['other']).toEqualTypeOf<string | undefined>()
    this.pinned.push(`${context.note}:${args.color}`)
    return this.pinned.length
  }

  undo(_count: unknown, { context }: Undo<typeof PinNote>) {
    this.pinned = this.pinned.filter(entry => !entry.startsWith(`${context.note}:`))
  }

  allowed(context: Context<typeof PinNote>) {
    return context.note !== 'locked'
  }

  async options(step: string, q: string): Promise<OptionPage> {
    return { options: [{ label: `${step} ${q}`, value: q }], next: null }
  }
}

/** A parent class with the settings that its subclasses share. */
abstract class NoteCommand extends Command {
  static needs = ['note'] as const
  static section = 'notes'
}

class ArchiveNote extends NoteCommand {
  static id = 'note.archive'
  static title = 'Archive the note'
  run() {
    return 'archived'
  }
}

class Hello extends Command {
  static id = 'hello'
  static title = 'Say hello'
  run() {
    return 'hello'
  }
}

describe('Command', () => {
  it('reads its settings from the static fields of its class', () => {
    const pin = new PinNote()
    expect(pin.spec).toBe(PinNote)
    expect(pin.id).toBe('note.pin')
    expect(pin.title).toBe('Pin the note')
    expect(pin.aliases).toEqual(['favorite'])
    expect(pin.keys).toEqual(['Mod+P'])
    expect(pin.needs).toEqual(['note'])
    expect(pin.steps?.map(step => step.name)).toEqual(['color'])
    expect(new Hello().section).toBeUndefined()
  })

  it('inherits the static fields of a parent class', () => {
    const archive = new ArchiveNote()
    expect(archive.needs).toEqual(['note'])
    expect(archive.section).toBe('notes')
    expect(archive.id).toBe('note.archive')
  })

  it('is available when the context has its needs and its allowed hook agrees', () => {
    const pin = new PinNote()
    expect(available(pin, { values: {}, surfaces: [] })).toBe(false)
    expect(available(pin, { values: { note: '1' }, surfaces: [] })).toBe(true)
    expect(available(pin, { values: { note: 'locked' }, surfaces: [] })).toBe(false)
    expect(available(new Hello(), { values: {}, surfaces: [] })).toBe(true)
  })
})

describe('CommandRegistry', () => {
  it('holds the classes in the order of registration', () => {
    const registry = new CommandRegistry([PinNote, Hello])
    registry.register(ArchiveNote)
    expect([...registry]).toEqual([PinNote, Hello, ArchiveNote])
    expect(registry.size).toBe(3)
    expect(registry.get('hello')).toBe(Hello)
    expect(registry.has('note.archive')).toBe(true)
    expect(registry.get('nope')).toBeUndefined()
  })

  it('refuses a bad id', () => {
    class Bad extends Hello {
      static override id = '9 lives'
    }
    expect(() => new CommandRegistry([Bad])).toThrow('CommandRegistry: Bad has a bad id "9 lives".')
  })

  it('refuses a second class with the same id', () => {
    class Again extends Hello {}
    expect(() => new CommandRegistry([Hello, Again])).toThrow(
      'CommandRegistry: Again and Hello have the same id "hello".',
    )
  })

  it('refuses a class with no title', () => {
    class Untitled extends Hello {
      static override id = 'untitled'
      static override title = ''
    }
    expect(() => new CommandRegistry([Untitled])).toThrow(
      'CommandRegistry: "untitled" has no title.',
    )
  })

  it('refuses a step with no options when the command has no options hook', () => {
    class Pick extends Hello {
      static override id = 'pick'
      static steps = [{ name: 'pet', title: 'Choose a pet' }]
    }
    expect(() => new CommandRegistry([Pick])).toThrow(
      'CommandRegistry: the step "pet" of "pick" has no options, and the command has no options hook.',
    )
    expect(() => new CommandRegistry([PinNote])).not.toThrow()
  })
})
