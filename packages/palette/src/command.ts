import { tracked } from '@glimmer/tracking'
import type { Hit, SearchProvider } from '@scribe-ts/core'

/** The context of the palette: the values of `{{command-context}}` and the active surfaces. */
export interface CommandContext {
  values: Record<string, string>
  /** The surfaces that hold the focus now, inner surface last. */
  surfaces: string[]
}

/** One option of a step. */
export interface Option {
  label: string
  /** The value that the run gets for the step. */
  value: string
  description?: string
  /** A short kind label, for example "Note". */
  kind?: string
  /** The data of the preview pane. */
  preview?: Record<string, unknown>
}

export interface OptionPage {
  options: Option[]
  /** The cursor of the next page, or null on the last page. */
  next: string | null
}

/** A function that gives one page of options for the typed text. */
export type OptionLoader = (
  q: string,
  page: { cursor: string | null; signal: AbortSignal },
) => Promise<OptionPage>

/** The options of a step from a search provider. */
export interface SearchOptions {
  search: SearchProvider
  index: string
  /** Makes an option of a hit. The default reads `title` or `name`. */
  toOption?: (hit: Hit) => Option
  perPage?: number
}

export interface Step {
  /** The argument name. The run gets the chosen value under this key. */
  name: string
  /** The prompt of the step, for example "Choose a note". */
  title: string
  /** The options of the step. Without it, the palette calls the `options` hook of the command. */
  options?: OptionLoader | SearchOptions
  /** True: the palette shows the preview pane of the active option. */
  preview?: boolean
}

/** The settings of a command: the static fields of its class (ADR 0018). */
export interface CommandSpec {
  readonly id: string
  readonly title: string
  /** The section id. The default is `app`, or `page` for a command with needs. */
  readonly section?: string | undefined
  /** Extra words that the scorer matches. */
  readonly aliases?: readonly string[] | undefined
  /** Key bindings, for example `Mod+Shift+K`. `Mod` is ⌘ on macOS and Ctrl elsewhere. */
  readonly keys?: readonly string[] | undefined
  /** The context keys that the command needs. */
  readonly needs?: readonly string[] | undefined
  /** The command answers its keys only while this surface holds the focus. */
  readonly surface?: string | undefined
  /** The keys work in a text field too. */
  readonly inFields?: boolean | undefined
  readonly steps?: readonly Step[] | undefined
}

type NeedsOf<C> = C extends { readonly needs: readonly (infer K extends string)[] } ? K : never
type StepsOf<C> = C extends { readonly steps: readonly { readonly name: infer N extends string }[] }
  ? N
  : never

/**
 * The context values of a command. `Context<typeof PinNote>` has a string for each key of the
 * `needs` of `PinNote`. The other keys can be undefined.
 */
export type Context<C = unknown> = { readonly [K in NeedsOf<C>]: string } & Readonly<
  Record<string, string | undefined>
>

/** The chosen value of each step. `Args<typeof PinNote>` has a string for each step name. */
export type Args<C = unknown> = { readonly [K in StepsOf<C>]: string } & Readonly<
  Record<string, string | undefined>
>

/** What the palette gives to a run. */
export interface RunApi {
  /** The chosen value of each step, by step name. */
  args: Record<string, string>
  context: Record<string, string>
  /** Aborts when the user closes the palette. */
  signal: AbortSignal
  /** Shows the progress of a long run, from 0 to 1. */
  progress(value: number): void
  /** The group of the user action, a UUID. Server commands send it as `X-Command-Group`. */
  group: string
  /** Tells the palette that the server log has the run, so the undo stack can undo it. */
  logged(entry: { scope: string; group: string | null; seq: number | null }): void
}

/** What `run` gets, with types from the command class: `run(api: Run<typeof PinNote>)`. */
export interface Run<C = unknown> extends Omit<RunApi, 'args' | 'context'> {
  args: Args<C>
  context: Context<C>
}

/** What `undo` gets, with types from the command class: `undo(value, api: Undo<typeof PinNote>)`. */
export interface Undo<C = unknown> {
  context: Context<C>
}

/** The page of a step that the `options` hook loads. */
export interface OptionRequest {
  cursor: string | null
  signal: AbortSignal
}

/**
 * The hooks that a command class can add. They are not on `Command`, so a subclass does not
 * need `override` on them. The type of `CommandRegistry.register()` checks them.
 */
export interface CommandHooks {
  /** Reverts the run. It gets the return value of `run()`. */
  undo?(value: unknown, api: Undo): unknown
  /** The policy of the host. False hides the command. */
  allowed?(context: Context): boolean
  /** The options of a step that has no `options` of its own. */
  options?(step: string, q: string, page: OptionRequest): Promise<OptionPage>
}

/**
 * A command of the palette (ADR 0018). The static fields of a subclass give its settings
 * (`CommandSpec`), and `run` does its work. A subclass can add the hooks of `CommandHooks`.
 * The palette makes one instance of each class, and gives it the owner of the app, so
 * `@service` works.
 *
 *   class PinNote extends Command {
 *     static id = 'note.pin'
 *     static title = 'Pin the note'
 *     static needs = ['note'] as const
 *     @service declare notes: NotesService
 *     run({ context }: Run<typeof PinNote>) {
 *       return this.notes.pin(context.note)
 *     }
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

  get section(): string | undefined {
    return this.spec.section
  }

  get aliases(): readonly string[] | undefined {
    return this.spec.aliases
  }

  get keys(): readonly string[] | undefined {
    return this.spec.keys
  }

  get needs(): readonly string[] | undefined {
    return this.spec.needs
  }

  get surface(): string | undefined {
    return this.spec.surface
  }

  get inFields(): boolean | undefined {
    return this.spec.inFields
  }

  get steps(): readonly Step[] | undefined {
    return this.spec.steps
  }

  /** Runs the command. The return value goes to `undo()` and to `onResult` of the palette. */
  abstract run(api: Run): unknown
}

/** An instance of a command class, with the hooks of its class. */
export type CommandInstance = Command & CommandHooks

/** A command class: the settings of `CommandSpec` as static fields, and a constructor with no arguments. */
export type CommandClass = CommandSpec & (new () => CommandInstance)

/** The id of a palette command: a letter, then letters, digits, dots, hyphens and underscores. */
const ID = /^[a-z][\w.-]*$/i

const nameOf = (command: CommandClass) => command.name || 'a command class'

/** Refuses a class that the palette cannot use. */
function check(command: CommandClass, known: ReadonlyMap<string, CommandClass>): void {
  checkId(command, known)
  if (typeof command.title !== 'string' || command.title === '')
    throw new TypeError(`CommandRegistry: "${command.id}" has no title.`)
  checkSteps(command)
}

/** Refuses a bad id, and an id that another class has. */
function checkId(command: CommandClass, known: ReadonlyMap<string, CommandClass>): void {
  if (typeof command.id !== 'string' || !ID.test(command.id))
    throw new TypeError(`CommandRegistry: ${nameOf(command)} has a bad id "${String(command.id)}".`)
  const other = known.get(command.id)
  if (other)
    throw new TypeError(
      `CommandRegistry: ${nameOf(command)} and ${nameOf(other)} have the same id "${command.id}".`,
    )
}

/** Refuses a step with no options, when the command has no `options` hook. */
function checkSteps(command: CommandClass): void {
  const hooks = (command as unknown as { prototype: CommandHooks }).prototype
  if (typeof hooks.options === 'function') return
  const bare = command.steps?.find(step => !step.options)
  if (bare)
    throw new TypeError(
      `CommandRegistry: the step "${bare.name}" of "${command.id}" has no options, and the command has no options hook.`,
    )
}

/**
 * The command classes of an app (ADR 0018). It refuses a bad id, a second class with the same
 * id, a class with no title, and a step that has no options. The palette sees a class that the
 * host registers later.
 */
export class CommandRegistry implements Iterable<CommandClass> {
  @tracked private classes: ReadonlyMap<string, CommandClass> = new Map()

  constructor(classes: Iterable<CommandClass> = []) {
    this.register(...classes)
  }

  /** Adds the classes. Gives the registry back, so calls can chain. */
  register(...classes: CommandClass[]): this {
    const next = new Map(this.classes)
    for (const command of classes) {
      check(command, next)
      next.set(command.id, command)
    }
    this.classes = next
    return this
  }

  get(id: string): CommandClass | undefined {
    return this.classes.get(id)
  }

  has(id: string): boolean {
    return this.classes.has(id)
  }

  get size(): number {
    return this.classes.size
  }

  [Symbol.iterator](): Iterator<CommandClass> {
    return this.classes.values()
  }
}

/** True when the context has each key that the command needs, and the host allows it. */
export function available(command: CommandInstance, context: CommandContext): boolean {
  if ((command.needs ?? []).some(key => !(key in context.values))) return false
  return command.allowed?.(context.values) ?? true
}
