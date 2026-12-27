import type { CommandOptionAttributes, CommandStep, JsonSchema } from '@scribe-ts/protocol'
import { isBadHook } from './hooks'
import type { Actor, Row } from './types'

/** The settings of a command: the static fields of its class (ADR 0018). */
export interface CommandSpec {
  /** A dotted id, for example `note.rename`. */
  readonly id: string
  readonly title: string
  readonly section?: string | undefined
  readonly aliases?: readonly string[] | undefined
  readonly keys?: readonly string[] | undefined
  /** The context keys that the command needs. */
  readonly needs?: readonly string[] | undefined
  /**
   * The JSON Schema of the arguments: the `arguments` attribute of the catalog. The default is
   * an object with no properties. (A static field named `arguments` collides with
   * `Function.arguments`.)
   */
  readonly schema?: JsonSchema | undefined
  readonly steps?: readonly CommandStep[] | undefined
  /** True when a run writes through `record()`, so the user can undo it. */
  readonly undoable?: boolean | undefined
}

type NeedsOf<C> = C extends { readonly needs: readonly (infer K extends string)[] } ? K : never

/**
 * The context values of a run. `Context<typeof RenameNote>` has a string for each key of the
 * `needs` of `RenameNote`. The other keys can be undefined.
 */
export type Context<C = unknown> = { readonly [K in NeedsOf<C>]: string } & Readonly<
  Record<string, string | undefined>
>

/** What a command gets when it runs: `run(context: RunContext<typeof RenameNote>)`. */
export interface RunContext<C = unknown> {
  args: Record<string, unknown>
  context: Context<C>
  user: Actor | null
  /** The version of `If-Match`, or null for no check. */
  ifMatch: number | null
  /** The database client of the open transaction (`StoreTransaction.client`). */
  client: unknown
  /** Throws a `StaleError` when `If-Match` is given and `row` is at another version. */
  checkVersion(model: string, row: Row): void
}

/** What the `options` hook of a command gets. */
export interface OptionsInput {
  step: string
  /** The typed text. */
  q: string
  user: Actor | null
}

/**
 * A long command (ADR 0013): an async generator. Each `yield` gives the progress, from 0 to 1.
 * The return value is the result of the run.
 */
export type Job<C = unknown> = (context: RunContext<C>) => AsyncGenerator<number, unknown, void>

/**
 * The methods that a command class can have. They are not on `Command`, so a subclass does
 * not need `override` on them. The type of `CommandRegistry.register()` checks them. A class
 * has `run` or `job`, not both.
 */
export interface CommandHooks {
  /** The policy hook (ADR 0012). With no hook, every user may run it. An empty answer refuses. */
  allowed?(user: Actor | null, context: Context): boolean | Promise<boolean>
  /** All options of a step for the typed text. The server cuts them into pages. */
  options?(input: OptionsInput): CommandOptionAttributes[] | Promise<CommandOptionAttributes[]>
  /** A fast command. The return value is the result of the run. */
  run?(context: RunContext): unknown
  /** A long command. The run answers 202, and the client polls it. */
  job?(context: RunContext): AsyncGenerator<number, unknown, void>
}

/**
 * A command of the Node server (ADR 0018). The static fields of a subclass give its catalog
 * entry (`CommandSpec`), and `run` or `job` does its work. The server makes a new instance for
 * each call.
 *
 *   class RenameNote extends Command {
 *     static id = 'note.rename'
 *     static title = 'Rename the note'
 *     static needs = ['note'] as const
 *     static schema = { type: 'object', properties: { title: { type: 'string' } } }
 *     static undoable = true
 *     async run({ args, context, checkVersion }: RunContext<typeof RenameNote>) { … }
 *   }
 */
export abstract class Command {
  /** The settings of the command. They are the static fields of its class. */
  get spec(): CommandSpec {
    return this.constructor as unknown as CommandSpec
  }

  get id(): string {
    return this.spec.id
  }

  get title(): string {
    return this.spec.title
  }
}

/** An instance of a command class, with the methods of its class. */
export type CommandInstance = Command & CommandHooks

/** A command class: the settings of `CommandSpec` as static fields, and a constructor with no arguments. */
export type CommandClass = CommandSpec & (new () => CommandInstance)

export interface CommandRegistryOptions {
  /**
   * Makes an instance of a class, for each call. Use it to give the commands their
   * dependencies. The default is `new command()`.
   */
  create?(command: CommandClass): CommandInstance
}

/** The id of the protocol (ADR 0009): a letter, then letters, digits, dots and underscores. */
const ID = /^[a-z][A-Za-z0-9_.]{0,199}$/

const nameOf = (command: CommandClass) => command.name || 'a command class'

/**
 * True when a static function takes the place of the method `name`. The check goes from the class up
 * to the class that has the method. A static function next to the method is for the host.
 */
function hasStaticHook(command: CommandClass, name: 'allowed' | 'options'): boolean {
  let type = command as unknown as Record<string, unknown> & { prototype?: object }
  while (type.prototype && !Object.hasOwn(type.prototype, name)) {
    if (Object.hasOwn(type, name) && typeof type[name] === 'function') return true
    type = Object.getPrototypeOf(type) as typeof type
  }
  return false
}

/** Refuses a policy hook or an `options` that the server does not call as the class gives it. */
function checkMethods(command: CommandClass, hooks: CommandHooks): void {
  if (isBadHook(hooks.allowed))
    throw new TypeError(
      `CommandRegistry: "${command.id}" has an \`allowed\` that is not a function.`,
    )
  // The settings of a command are static, but its hooks are methods of the instance.
  for (const name of ['allowed', 'options'] as const)
    if ((hooks[name] == null && name in command) || hasStaticHook(command, name))
      throw new TypeError(
        `CommandRegistry: "${command.id}" has a static \`${name}\`. Make it a method.`,
      )
}

/** Refuses a class that the server cannot serve. */
function check(command: CommandClass, known: ReadonlyMap<string, CommandClass>): void {
  if (typeof command.id !== 'string' || !ID.test(command.id))
    throw new TypeError(`CommandRegistry: ${nameOf(command)} has a bad id "${String(command.id)}".`)
  const other = known.get(command.id)
  if (other)
    throw new TypeError(
      `CommandRegistry: ${nameOf(command)} and ${nameOf(other)} have the same id "${command.id}".`,
    )
  if (typeof command.title !== 'string' || command.title === '')
    throw new TypeError(`CommandRegistry: "${command.id}" has no title.`)
  const hooks = (command as unknown as { prototype: CommandHooks }).prototype
  const run = typeof hooks.run === 'function'
  const job = typeof hooks.job === 'function'
  if (run && job) throw new TypeError(`CommandRegistry: "${command.id}" has both run and job.`)
  if (!run && !job) throw new TypeError(`CommandRegistry: "${command.id}" has no run and no job.`)
  checkMethods(command, hooks)
}

/**
 * The command classes of a server (ADR 0018). It refuses an id that the protocol does not
 * allow, a second class with the same id, a class with no title, a class with both `run` and
 * `job` or with neither, an `allowed` that is not a function, and a static `allowed` or `options`
 * in the place of the method, also when a parent class has the method.
 */
export class CommandRegistry implements Iterable<CommandClass> {
  readonly #classes = new Map<string, CommandClass>()
  readonly #create: (command: CommandClass) => CommandInstance

  constructor(classes: Iterable<CommandClass> = [], options: CommandRegistryOptions = {}) {
    this.#create = options.create ?? (command => new command())
    this.register(...classes)
  }

  /** Adds the classes. Gives the registry back, so calls can chain. */
  register(...classes: CommandClass[]): this {
    for (const command of classes) {
      check(command, this.#classes)
      this.#classes.set(command.id, command)
    }
    return this
  }

  get(id: string): CommandClass | undefined {
    return this.#classes.get(id)
  }

  has(id: string): boolean {
    return this.#classes.has(id)
  }

  get size(): number {
    return this.#classes.size
  }

  /** A new instance of the class, from the `create` function. */
  create(command: CommandClass): CommandInstance {
    return this.#create(command)
  }

  [Symbol.iterator](): Iterator<CommandClass> {
    return this.#classes.values()
  }
}
