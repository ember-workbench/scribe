import { describe, expect, expectTypeOf, it } from 'vitest'
import {
  Command,
  CommandRegistry,
  createServer,
  memoryStore,
  type Actor,
  type CommandClass,
  type OptionsInput,
  type RunContext,
} from '../src/index.ts'

class RenameNote extends Command {
  static id = 'note.rename'
  static title = 'Rename the note'
  static needs = ['note'] as const
  static schema = {
    type: 'object',
    properties: { title: { type: 'string', minLength: 1 } },
    required: ['title'],
  }
  static undoable = true

  run({ args, context }: RunContext<typeof RenameNote>) {
    expectTypeOf(context.note).toEqualTypeOf<string>()
    expectTypeOf(context['other']).toEqualTypeOf<string | undefined>()
    return { note: context.note, title: args['title'] }
  }
}

class ExportNotes extends Command {
  static id = 'note.export'
  static title = 'Export the notes'
  count = 3

  async *job() {
    yield 0.5
    return { count: this.count }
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
    const rename = new RenameNote()
    expect(rename.spec).toBe(RenameNote)
    expect(rename.id).toBe('note.rename')
    expect(rename.title).toBe('Rename the note')
  })
})

describe('CommandRegistry', () => {
  it('holds the classes in the order of registration', () => {
    const registry = new CommandRegistry([RenameNote, ExportNotes]).register(Hello)
    expect([...registry]).toEqual([RenameNote, ExportNotes, Hello])
    expect(registry.size).toBe(3)
    expect(registry.get('hello')).toBe(Hello)
    expect(registry.has('note.export')).toBe(true)
    expect(registry.get('nope')).toBeUndefined()
  })

  it('refuses an id that the protocol does not allow', () => {
    class Bad extends Hello {
      static override id = 'note-rename'
    }
    expect(() => new CommandRegistry([Bad])).toThrow(
      'CommandRegistry: Bad has a bad id "note-rename".',
    )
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

  it('refuses a class with both run and job, and a class with neither', () => {
    class Both extends ExportNotes {
      static override id = 'both'
      run() {
        return null
      }
    }
    class Neither extends Command {
      static id = 'neither'
      static title = 'Neither'
    }
    expect(() => new CommandRegistry([Both])).toThrow(
      'CommandRegistry: "both" has both run and job.',
    )
    expect(() => new CommandRegistry([Neither])).toThrow(
      'CommandRegistry: "neither" has no run and no job.',
    )
  })

  describe('a hook that is static', () => {
    class Wipe extends Command {
      static id = 'note.wipe'
      static title = 'Wipe the notes'
      run() {}
    }
    class Guarded extends Wipe {
      static allowed() {
        return false
      }
    }
    class Child extends Guarded {}
    class Closed extends Wipe {
      static allowed = false
    }
    class Listed extends Wipe {
      static options() {
        return []
      }
    }

    it.each([
      ['a method `allowed`', Guarded, 'allowed'],
      ['an `allowed` of the parent class', Child, 'allowed'],
      ['a field `allowed`', Closed, 'allowed'],
      ['a method `options`', Listed, 'options'],
    ])('stops the registration: %s', (_name, command, hook) => {
      expect(() => new CommandRegistry([command])).toThrow(
        `CommandRegistry: "note.wipe" has a static \`${hook}\`. Make it a method.`,
      )
    })

    it('can stand next to the method', () => {
      class Both extends Guarded {
        allowed() {
          return Guarded.allowed()
        }
      }
      expect(new CommandRegistry([Both]).has('note.wipe')).toBe(true)
      expect(new CommandRegistry([class extends Both {}]).has('note.wipe')).toBe(true)
    })

    describe('under a parent class with the method', () => {
      class SignedIn extends Wipe {
        allowed(user: Actor | null): boolean {
          return user !== null
        }
        options() {
          return []
        }
      }
      class OneUser extends SignedIn {
        static allowed(user: Actor | null) {
          return user?.id === 'ada'
        }
      }
      class OneUserChild extends OneUser {}
      class OwnOptions extends SignedIn {
        static options() {
          return []
        }
      }

      it.each([
        ['a method `allowed`', OneUser, 'allowed'],
        ['an `allowed` between the class and that parent', OneUserChild, 'allowed'],
        ['a method `options`', OwnOptions, 'options'],
      ])('stops the registration: %s', (_name, command, hook) => {
        expect(() => new CommandRegistry([command])).toThrow(
          `CommandRegistry: "note.wipe" has a static \`${hook}\`. Make it a method.`,
        )
      })

      it('can be a value that the method of the parent reads', () => {
        class Users extends Wipe {
          static allowed: readonly string[] = []
          allowed(user: Actor | null) {
            return (this.constructor as typeof Users).allowed.includes(user?.id ?? '')
          }
        }
        class AdaOnly extends Users {
          static override allowed = ['ada']
        }
        const [ada] = [...new CommandRegistry([AdaOnly])].map(command => new command())
        expect(ada?.allowed?.({ id: 'ada' }, {})).toBe(true)
        expect(ada?.allowed?.({ id: 'bob' }, {})).toBe(false)
      })

      it('can stand next to a method of the same class', () => {
        class Own extends OneUser {
          override allowed(user: Actor | null) {
            return OneUser.allowed(user)
          }
        }
        expect(new CommandRegistry([Own]).has('note.wipe')).toBe(true)
      })
    })
  })

  it('makes instances with the create function', () => {
    const made: CommandClass[] = []
    const registry = new CommandRegistry([Hello], {
      create: command => (made.push(command), new command()),
    })
    expect(registry.create(Hello)).toBeInstanceOf(Hello)
    expect(made).toEqual([Hello])
    expect(new CommandRegistry([Hello]).create(Hello)).toBeInstanceOf(Hello)
  })
})

describe('the server and the registry', () => {
  /** A dependency of the commands. The create function gives it to each instance. */
  interface Greeter {
    greet(name: string): string
  }
  abstract class GreeterCommand extends Command {
    declare greeter: Greeter
  }
  class Greet extends GreeterCommand {
    static id = 'greet'
    static title = 'Greet a person'
    static needs = ['person'] as const
    static steps = [{ name: 'word', title: 'Choose a word', source: 'server' as const }]
    options({ q }: OptionsInput) {
      return [{ label: this.greeter.greet(q), value: q }]
    }
    allowed() {
      return this.greeter.greet('x') !== ''
    }
    run({ context }: RunContext<typeof Greet>) {
      return this.greeter.greet(context.person)
    }
  }

  function host(greeter: Greeter = { greet: name => `Hello, ${name}` }) {
    const made: Command[] = []
    const commands = new CommandRegistry([Greet, ExportNotes], {
      create: command => {
        const instance = Object.assign(new command(), { greeter })
        made.push(instance)
        return instance
      },
    })
    const server = createServer({ commands, store: memoryStore(), user: () => ({ id: 'ada' }) })
    const post = (body: unknown) =>
      server.fetch(
        new Request('http://host/scribe/command-runs', {
          method: 'POST',
          headers: { 'content-type': 'application/vnd.api+json' },
          body: JSON.stringify(body),
        }),
      )
    return { server, made, post }
  }

  const run = (command: string, context: Record<string, string> = {}) => ({
    data: { type: 'command-runs', attributes: { command, arguments: {}, context } },
  })

  it('makes a new instance for each run, with the create function', async () => {
    const { made, post } = host()
    const first = await post(run('greet', { person: 'Ada' }))
    const second = await post(run('greet', { person: 'Grace' }))
    expect(first.status).toBe(201)
    const body = (await second.json()) as { data: { attributes: { result: unknown } } }
    expect(body.data.attributes.result).toBe('Hello, Grace')
    const runs = made.filter(instance => instance instanceof Greet)
    expect(new Set(runs).size).toBe(runs.length)
    expect(runs.length).toBeGreaterThanOrEqual(2)
  })

  it('gives the instance to the options and policy hooks', async () => {
    const { server } = host({ greet: name => `Hi ${name}` })
    const response = await server.fetch(
      new Request('http://host/scribe/commands/greet/options?filter[step]=word&filter[q]=Ada'),
    )
    const body = (await response.json()) as { data: { attributes: { label: string } }[] }
    expect(body.data.map(option => option.attributes.label)).toEqual(['Hi Ada'])
    const catalog = await server.fetch(new Request('http://host/scribe/commands'))
    const list = (await catalog.json()) as { data: { id: string }[] }
    expect(list.data.map(command => command.id)).toEqual(['greet', 'note.export'])
  })

  it('runs a job as a method of the instance', async () => {
    const { server, post } = host()
    const started = await post(run('note.export'))
    expect(started.status).toBe(202)
    const { data } = (await started.json()) as { data: { id: string } }
    let result: unknown = null
    for (let tries = 0; tries < 50 && result === null; tries++) {
      const polled = await server.fetch(new Request(`http://host/scribe/command-runs/${data.id}`))
      const body = (await polled.json()) as { data: { attributes: { result: unknown } } }
      result = body.data.attributes.result
      if (result === null) await new Promise(resolve => setTimeout(resolve, 5))
    }
    expect(result).toEqual({ count: 3 })
  })
})
