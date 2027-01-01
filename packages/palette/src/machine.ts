import { tracked } from '@glimmer/tracking'
import { Machine, State, invoke, transition } from '@switchyard-ts/core'
import type { Hit, SearchProvider } from '@scribe-ts/core'
import type { CommandSession } from '@scribe-ts/commands-client'
import {
  available,
  type Command,
  type CommandClass,
  type CommandContext,
  type CommandInstance,
  type CommandRegistry,
  type Option,
  type OptionPage,
  type OptionRequest,
  type RunApi,
  type SearchOptions,
  type Step,
} from './command.ts'
import type { Recents } from './recents.ts'
import { messages } from './messages.ts'
import { rank } from './scorer.ts'
import { serverCommand, type ServerConfig } from './server-commands.ts'
import type { ServerPart, UndoStack } from './undo-stack.ts'

/** The states of the palette (ADR 0007). */
export class PaletteState extends State {
  declare private readonly brand: never
  static Closed = PaletteState.of('closed')
  /** The command list. */
  static Commands = PaletteState.of('commands')
  /** The first page of options of a step loads. */
  static Loading = PaletteState.of('loading')
  /** The options of a step show. */
  static Ready = PaletteState.of('ready')
  /** The next page of options loads. */
  static LoadingMore = PaletteState.of('loading-more')
  /** A command runs. Only Escape works. */
  static Running = PaletteState.of('running')
}

/** A section of the command list. A lower rank comes first. */
export interface Section {
  id: string
  title: string
  rank: number
}

/** The built-in sections, in rank order. */
export const SECTIONS: readonly Section[] = [
  { id: 'recent', title: messages.sectionRecent.message, rank: 0 },
  { id: 'page', title: messages.sectionPage.message, rank: 10 },
  { id: 'go-to', title: messages.sectionGoTo.message, rank: 20 },
  { id: 'search', title: messages.sectionSearch.message, rank: 30 },
  { id: 'app', title: messages.sectionApp.message, rank: 40 },
]

/** The Search section: hits of a search provider for the typed text. */
export interface SearchSection {
  provider: SearchProvider
  index: string
  /** The text of a hit. The default reads `title` or `name`. */
  label?: (hit: Hit) => string
  /** Called with the chosen hit. The palette closes. */
  onSelect: (hit: Hit) => void
  perPage?: number
}

export interface PaletteConfig {
  /** The local command classes (ADR 0018). The palette makes one instance of each. */
  commands?: CommandRegistry
  /** More sections, or other titles and ranks for the built-in sections (same id). */
  sections?: readonly Section[]
  recents?: Recents
  undo?: UndoStack
  /** The command server: its catalog adds commands to the palette. */
  server?: ServerConfig
  search?: SearchSection
  /**
   * The command session of the host. While a command runs, its writes carry the command
   * headers (ADR 0010).
   */
  session?: CommandSession
  /** The log scope of a run (`<kind>:<id>`). The default is `server.scope`. */
  scope?: (context: Record<string, string>) => string | null
  /** Called after each run with the return value of the command. */
  onResult?: (command: CommandInstance, result: unknown) => void
  /** The wait in milliseconds after a key press before a search. The default is 150. */
  debounce?: number
}

export interface PaletteItem {
  key: string
  label: string
  section: string
  description?: string
  kind?: string
  keys?: readonly string[]
  command?: CommandInstance
  option?: Option
  hit?: Hit
}

export interface PaletteSection {
  id: string
  title: string
  items: PaletteItem[]
}

const NO_CONTEXT: CommandContext = { values: {}, surfaces: [] }
const STEPS = [PaletteState.Loading, PaletteState.Ready, PaletteState.LoadingMore]

const wait = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms)
    signal.addEventListener('abort', () => (clearTimeout(timer), reject(signal.reason)), {
      once: true,
    })
  })

const message = (caught: unknown) => (caught instanceof Error ? caught.message : String(caught))

/** The text of a hit or a document: its `title`, its `name`, or its id. */
const labelOf = (hit: Hit) => {
  const doc = hit.document as unknown as Record<string, unknown>
  return String(doc['title'] ?? doc['name'] ?? hit.id)
}

/** The page of options that a step asks for. */
interface PageRequest {
  command: CommandInstance
  step: Step
  q: string
  cursor: string | null
  signal: AbortSignal
}

async function loadPage({ command, step, q, ...page }: PageRequest): Promise<OptionPage> {
  if (typeof step.options === 'function') return step.options(q, page)
  if (step.options) return searchPage(step.options, q, page)
  if (!command.options) throw new Error(`The step "${step.name}" has no options.`)
  return command.options(step.name, q, page)
}

/** A page of options from a search provider. The cursor is the page number. */
async function searchPage(
  { search, index, toOption = hitOption, perPage = 20 }: SearchOptions,
  q: string,
  { cursor, signal }: OptionRequest,
): Promise<OptionPage> {
  const page = Number(cursor ?? 1)
  const result = await search.search(index, { q, page, perPage, signal })
  return {
    options: result.hits.map(toOption),
    next: page * perPage < result.total ? String(page + 1) : null,
  }
}

const hitOption = (hit: Hit): Option => ({
  label: labelOf(hit),
  value: hit.id,
  preview: { ...hit.document },
})

/** The run of a command, while it is in Running. */
interface CurrentRun {
  command: CommandInstance
  api: RunApi
  /** The log entry of the server, when the command reported one. */
  entry: ServerPart | null
}

/**
 * The palette statechart (ADR 0007): Closed, Commands, Loading, Ready, LoadingMore and
 * Running. The plain methods (`type`, `choose`, `enter`, `move`, `more`, `escape`) are what a
 * view calls. They send the events that the current state handles, and ignore the others.
 */
export class PaletteMachine extends Machine<PaletteState> {
  @tracked query = ''
  @tracked context: CommandContext = NO_CONTEXT
  /** The chosen command, while its steps show or it runs. */
  @tracked command: CommandInstance | null = null
  @tracked stepIndex = 0
  @tracked args: Record<string, string> = {}
  @tracked options: Option[] = []
  @tracked next: string | null = null
  @tracked activeIndex = 0
  @tracked hits: Hit[] = []
  @tracked serverCommands: CommandInstance[] = []
  @tracked error: string | null = null
  /** True while the catalog of the server loads. */
  @tracked loadingCatalog = false
  /** The progress of the run, from 0 to 1, or null. */
  @tracked progress: number | null = null
  private catalogLoaded = false
  /** The instance of each local command class. */
  private readonly instances = new Map<CommandClass, CommandInstance>()
  private setUp: ((command: Command) => void) | null = null
  /**
   * Sees each load that is not an actor promise. `<CommandPalette>` sets it to the
   * `waitForPromise` of `@ember/test-waiters`, so `settled()` waits for the loads.
   */
  track: <T>(promise: Promise<T>) => Promise<T> = promise => promise

  readonly config: PaletteConfig

  constructor(config: PaletteConfig) {
    super()
    this.config = config
  }

  // --- what the view reads ----------------------------------------------------------------

  get isOpen(): boolean {
    return !this.matches(PaletteState.Closed)
  }

  get step(): Step | null {
    return this.command?.steps?.[this.stepIndex] ?? null
  }

  get allSections(): Section[] {
    const byId = new Map(SECTIONS.map(section => [section.id, section]))
    for (const section of this.config.sections ?? []) byId.set(section.id, section)
    return [...byId.values()].sort((a, b) => a.rank - b.rank)
  }

  /**
   * Sets up each local command instance, now and later. `<CommandPalette>` and `<Cheatsheet>`
   * call it to give each instance the owner of the app, so `@service` works. The first setup
   * wins.
   */
  adopt(setUp: (command: Command) => void): void {
    if (this.setUp) return
    this.setUp = setUp
    for (const command of this.instances.values()) setUp(command)
  }

  /** The instance of a local command class. The palette makes it on the first read. */
  instanceOf(command: CommandClass): CommandInstance {
    let instance = this.instances.get(command)
    if (!instance) {
      instance = new command()
      this.instances.set(command, instance)
      this.setUp?.(instance)
    }
    return instance
  }

  /** The local commands and the commands of the server catalog, before the context filter. */
  get allCommands(): CommandInstance[] {
    const local = [...(this.config.commands ?? [])].map(command => this.instanceOf(command))
    return [...local, ...this.serverCommands]
  }

  /** The commands that the context and the host allow. */
  get commands(): CommandInstance[] {
    return this.allCommands.filter(command => available(command, this.context))
  }

  get sections(): PaletteSection[] {
    if (this.matches(PaletteState.Running) || this.matches(PaletteState.Closed)) return []
    const step = this.step
    if (step)
      return [
        {
          id: 'options',
          title: step.title,
          items: this.options.map((option, index) => ({
            key: `option:${index}:${option.value}`,
            label: option.label,
            section: 'options',
            option,
            ...(option.description ? { description: option.description } : {}),
            ...(option.kind ? { kind: option.kind } : {}),
          })),
        },
      ]
    return this.commandSections()
  }

  get items(): PaletteItem[] {
    return this.sections.flatMap(section => section.items)
  }

  get activeItem(): PaletteItem | null {
    return this.items[this.activeIndex] ?? null
  }

  /** The preview data of the active option, when the step has a preview pane. */
  get preview(): Record<string, unknown> | null {
    return this.step?.preview ? (this.activeItem?.option?.preview ?? null) : null
  }

  private commandSections(): PaletteSection[] {
    const recents = this.config.recents?.ids ?? []
    const commands = this.commands
    const sectionOf = (command: CommandInstance) =>
      command.section ?? (command.needs?.length ? 'page' : 'app')
    const item = (command: CommandInstance, section: string): PaletteItem => ({
      key: `command:${command.id}`,
      label: command.title,
      section,
      command,
      ...(command.keys ? { keys: command.keys } : {}),
    })
    let items: PaletteItem[]
    if (this.query === '') {
      const recent = recents.flatMap(id => commands.filter(c => c.id === id))
      items = [
        ...recent.map(c => item(c, 'recent')),
        ...commands.filter(c => !recent.includes(c)).map(c => item(c, sectionOf(c))),
      ]
    } else {
      items = rank(commands, this.query, { recents }).map(c => item(c, sectionOf(c)))
      const label = this.config.search?.label ?? labelOf
      items.push(
        ...this.hits.map(hit => ({
          key: `hit:${hit.id}`,
          label: label(hit),
          section: 'search',
          hit,
        })),
      )
    }
    const known = this.allSections
    const ids = [
      ...known.map(s => s.id),
      ...items.map(i => i.section).filter(id => !known.some(s => s.id === id)),
    ]
    return [...new Set(ids)]
      .map(id => ({
        id,
        title: known.find(s => s.id === id)?.title ?? id,
        items: items.filter(i => i.section === id),
      }))
      .filter(section => section.items.length > 0)
  }

  // --- what the view calls ----------------------------------------------------------------

  type(query: string): void {
    if (this.matches(PaletteState.Commands)) this.search(query)
    else if (STEPS.some(state => this.matches(state))) this.filter(query)
  }

  choose(item: PaletteItem): void {
    if (this.matches(PaletteState.Commands)) this.chooseFromList(item)
    else if (this.matches(PaletteState.Ready) && item.option) this.chooseOption(item.option)
  }

  private chooseFromList({ hit, command }: PaletteItem): void {
    if (hit) {
      this.config.search?.onSelect(hit)
      this.close()
    } else if (command) this.pick(command)
  }

  /** Goes to the next step with the value of the option, or runs the command after the last step. */
  private chooseOption({ value }: Option): void {
    const step = this.step
    if (!step) return
    if (this.stepIndex + 1 < (this.command?.steps?.length ?? 0)) this.advance(step.name, value)
    else this.execute(step.name, value)
  }

  /**
   * Starts a command: its first step, or its run. It takes an instance or a local command
   * class. The keys of the command call it too.
   */
  pick(command: CommandInstance | CommandClass): void {
    if (!this.matches(PaletteState.Commands)) return
    const instance = typeof command === 'function' ? this.instanceOf(command) : command
    if (instance.steps?.length) this.begin(instance)
    else this.runNow(instance)
  }

  enter(): void {
    const item = this.activeItem
    if (item) this.choose(item)
  }

  move(delta: number): void {
    if (this.matches(PaletteState.Running) || this.matches(PaletteState.Closed)) return
    const count = this.items.length
    if (count > 0) this.activeIndex = (this.activeIndex + delta + count) % count
  }

  more(): void {
    if (this.matches(PaletteState.Ready) && this.next) this.loadNext()
  }

  /** One step back: the previous step, then the commands, then closed. */
  escape(): void {
    if (this.matches(PaletteState.Closed)) return
    if (this.matches(PaletteState.Running)) this.stopWatching()
    else if (this.matches(PaletteState.Commands)) this.close()
    else if (this.stepIndex > 0) this.back()
    else this.leave()
  }

  // --- events ----------------------------------------------------------------------------

  @transition({ from: PaletteState.Closed, to: PaletteState.Commands })
  open(context: CommandContext = NO_CONTEXT) {
    this.context = context
    this.query = ''
    this.command = null
    this.activeIndex = 0
    this.hits = []
    this.error = null
    this.progress = null
    this.catalogLoaded = false
  }

  /** Closes the palette. A running command does not close: only Escape stops it. */
  @transition({ from: [PaletteState.Commands, ...STEPS], to: PaletteState.Closed })
  close() {
    this.command = null
  }

  /** Escape in Running: the palette closes. The run continues, and its polls stop. */
  @transition({ from: PaletteState.Running, to: PaletteState.Closed })
  stopWatching() {
    this.command = null
  }

  @transition({ from: PaletteState.Commands, to: PaletteState.Commands, reenter: true })
  search(query: string) {
    this.query = query
    this.activeIndex = 0
    this.error = null
    if (query === '') this.hits = []
  }

  @transition({ from: STEPS, to: PaletteState.Loading, reenter: true })
  filter(query: string) {
    this.query = query
  }

  @transition({ from: PaletteState.Commands, to: PaletteState.Loading })
  begin(command: CommandInstance) {
    this.command = command
    this.stepIndex = 0
    this.args = {}
    this.query = ''
    this.error = null
  }

  @transition({ from: PaletteState.Ready, to: PaletteState.Loading, reenter: true })
  advance(name: string, value: string) {
    this.args = { ...this.args, [name]: value }
    this.stepIndex++
    this.query = ''
  }

  @transition({ from: STEPS, to: PaletteState.Loading, reenter: true })
  back() {
    this.stepIndex--
    const { [this.step?.name ?? '']: _dropped, ...rest } = this.args
    this.args = rest
    this.query = ''
  }

  @transition({ from: STEPS, to: PaletteState.Commands })
  leave() {
    this.command = null
    this.query = ''
    this.activeIndex = 0
  }

  @transition({ from: PaletteState.Commands, to: PaletteState.Running })
  runNow(command: CommandInstance) {
    this.command = command
    this.args = {}
  }

  @transition({ from: PaletteState.Ready, to: PaletteState.Running })
  execute(name: string, value: string) {
    this.args = { ...this.args, [name]: value }
  }

  @transition({ from: PaletteState.Ready, to: PaletteState.LoadingMore })
  loadNext() {}

  // --- actors ----------------------------------------------------------------------------

  /**
   * In Commands: the catalog of the server (once for each open), and the Search section. The
   * actor is a cleanup function, because the list stays in Commands when the loads end.
   */
  @invoke(PaletteState.Commands)
  watch(signal: AbortSignal) {
    void this.track(this.loadCommands(signal))
    return () => undefined
  }

  private async loadCommands(signal: AbortSignal) {
    const { server, search } = this.config
    if (server && !this.catalogLoaded) await this.loadCatalog(server, signal)
    if (!search || this.query === '') return
    // An abort (the next key press) ends the wait: that search is not necessary now.
    await wait(this.config.debounce ?? 150, signal).catch(() => undefined)
    if (!signal.aborted) await this.loadHits(search, signal)
  }

  private async loadCatalog(server: ServerConfig, signal: AbortSignal) {
    this.catalogLoaded = true
    this.loadingCatalog = true
    try {
      const resources = await server.client.catalog({ context: Object.keys(this.context.values) })
      signal.throwIfAborted()
      this.serverCommands = resources.map(resource => serverCommand(resource, server))
    } catch (caught) {
      if (!signal.aborted) this.error = message(caught)
    } finally {
      this.loadingCatalog = false
    }
  }

  private async loadHits({ provider, index, perPage = 5 }: SearchSection, signal: AbortSignal) {
    try {
      const result = await provider.search(index, { q: this.query, perPage, signal })
      if (!signal.aborted) this.hits = result.hits
    } catch (caught) {
      if (!signal.aborted) this.error = message(caught)
    }
  }

  @invoke(PaletteState.Loading, { onDone: PaletteState.Ready })
  async load(signal: AbortSignal) {
    const { command, step } = this
    this.error = null
    this.activeIndex = 0
    if (!command || !step) return
    try {
      const page = await loadPage({ command, step, q: this.query, cursor: null, signal })
      if (signal.aborted) return
      this.options = page.options
      this.next = page.next
    } catch (caught) {
      if (signal.aborted) return
      this.options = []
      this.next = null
      this.error = message(caught)
    }
  }

  @invoke(PaletteState.LoadingMore, { onDone: PaletteState.Ready })
  async loadMore(signal: AbortSignal) {
    const { command, step } = this
    if (!command || !step || !this.next) return
    try {
      const page = await loadPage({ command, step, q: this.query, cursor: this.next, signal })
      if (signal.aborted) return
      this.options = [...this.options, ...page.options]
      this.next = page.next
    } catch (caught) {
      if (!signal.aborted) this.error = message(caught)
    }
  }

  @invoke(PaletteState.Running, { onDone: PaletteState.Closed, onError: PaletteState.Commands })
  async perform(signal: AbortSignal) {
    const command = this.command
    if (!command) return
    const run = this.startRun(command, signal)
    this.progress = null
    try {
      const result = await this.runInSession(run)
      this.config.recents?.add(command.id)
      this.remember(run, result)
      this.config.onResult?.(command, result)
    } catch (caught) {
      this.error = message(caught)
      this.command = null
      this.query = ''
      throw caught
    }
  }

  private startRun(command: CommandInstance, signal: AbortSignal): CurrentRun {
    const api: RunApi = {
      args: { ...this.args },
      context: { ...this.context.values },
      signal,
      group: crypto.randomUUID(),
      progress: value => (this.progress = value),
      logged: entry => (run.entry = entry),
    }
    const run: CurrentRun = { command, api, entry: null }
    return run
  }

  /** Runs the command, in the command session of the host when there is one. */
  private async runInSession({ command, api }: CurrentRun): Promise<unknown> {
    const { session, server } = this.config
    const scope = (this.config.scope ?? server?.scope)?.(api.context) ?? null
    if (!session) return command.run(api)
    return session.run({ id: command.id, scope, group: api.group }, async () => command.run(api))
  }

  /** Puts a run on the undo stack: its local undo, and its entry in the log of the server. */
  private remember({ command, api, entry }: CurrentRun, result: unknown): void {
    const { undo } = this.config
    if (!undo) return
    const { title } = command
    const { group, context } = api
    if (command.undo)
      undo.push({
        title,
        group,
        local: { undo: () => command.undo?.(result, { context }), redo: () => command.run(api) },
      })
    if (entry) undo.push({ title, group, server: entry })
  }
}
