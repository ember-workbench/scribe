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
  type Step,
} from './command.ts'
import { labelOf, loadPage } from './options.ts'
import type { Recents } from './recents.ts'
import { runCommand } from './run.ts'
import { rank } from './scorer.ts'
import { bySection, mergeSections, sectionOf, type Section } from './sections.ts'
import { serverCommand, type ServerConfig } from './server-commands.ts'
import type { UndoStack } from './undo-stack.ts'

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
  /** True while the Search section waits for the hits of the typed text. */
  @tracked searching = false
  /** The progress of the run, from 0 to 1, or null. */
  @tracked progress: number | null = null
  private catalogLoaded = false
  /** The number of opens. A catalog that arrives after the next open is not for that open. */
  private opens = 0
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
    return mergeSections(this.config.sections)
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
    const item = (command: CommandInstance, section = sectionOf(command)): PaletteItem => ({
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
        ...commands.filter(c => !recent.includes(c)).map(c => item(c)),
      ]
    } else {
      const label = this.config.search?.label ?? labelOf
      items = [
        ...rank(commands, this.query, { recents }).map(c => item(c)),
        ...this.hits.map(hit => ({
          key: `hit:${hit.id}`,
          label: label(hit),
          section: 'search',
          hit,
        })),
      ]
    }
    return bySection(items, entry => entry.section, this.allSections)
  }

  /** Changes the list. The active item stays on its item: a load must not move the choice. */
  private keepActive(change: () => void): void {
    const key = this.activeItem?.key
    change()
    this.activeIndex = Math.max(
      this.items.findIndex(item => item.key === key),
      0,
    )
  }

  private clearOptions(): void {
    this.options = []
    this.next = null
  }

  // --- what the view calls ----------------------------------------------------------------

  type(query: string): void {
    if (this.matches(PaletteState.Commands)) this.search(query)
    else if (STEPS.some(state => this.matches(state))) this.filter(query)
  }

  choose(item: PaletteItem): void {
    if (this.matches(PaletteState.Commands)) this.chooseListed(item)
    else if (this.matches(PaletteState.Ready) && item.option) this.chooseOption(item.option)
  }

  /** A command starts. A hit goes to the host, and the palette closes. */
  private chooseListed({ command, hit }: PaletteItem): void {
    if (command) return this.pick(command)
    if (!hit) return
    this.config.search?.onSelect(hit)
    this.close()
  }

  /** The value of the current step: the next step, or the run after the last step. */
  private chooseOption(option: Option): void {
    const step = this.step
    if (!step) return
    const steps = this.command?.steps?.length ?? 0
    if (this.stepIndex + 1 < steps) this.advance(step.name, option.value)
    else this.execute(step.name, option.value)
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
    if (this.matches(PaletteState.Running)) return this.stopWatching()
    if (this.matches(PaletteState.Commands)) return this.close()
    if (this.isOpen) this.stepBack()
  }

  private stepBack(): void {
    if (this.stepIndex > 0) this.back()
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
    this.opens++
    this.clearOptions()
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
    this.clearOptions()
  }

  @transition({ from: PaletteState.Ready, to: PaletteState.Loading, reenter: true })
  advance(name: string, value: string) {
    this.args = { ...this.args, [name]: value }
    this.stepIndex++
    this.query = ''
    this.clearOptions()
  }

  @transition({ from: STEPS, to: PaletteState.Loading, reenter: true })
  back() {
    this.stepIndex--
    const { [this.step?.name ?? '']: _dropped, ...rest } = this.args
    this.args = rest
    this.query = ''
    this.clearOptions()
  }

  @transition({ from: STEPS, to: PaletteState.Commands })
  leave() {
    this.command = null
    this.query = ''
    this.activeIndex = 0
    this.clearOptions()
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
    const { server, search } = this.config
    if (server && !this.catalogLoaded) void this.track(this.loadCatalog(server))
    if (search && this.query !== '') void this.track(this.searchHits(search, signal))
    return () => {
      this.searching = false
    }
  }

  /**
   * The catalog is for the whole time that the palette is open. So a key press, which starts
   * the actor again, does not stop the load. Only the next open makes the answer old.
   */
  private async loadCatalog(server: ServerConfig) {
    const opens = this.opens
    this.catalogLoaded = true
    this.loadingCatalog = true
    try {
      const resources = await server.client.catalog({ context: Object.keys(this.context.values) })
      if (opens !== this.opens) return
      const commands = resources.map(resource => serverCommand(resource, server))
      this.keepActive(() => (this.serverCommands = commands))
    } catch (caught) {
      if (opens === this.opens && this.matches(PaletteState.Commands)) this.error = message(caught)
    } finally {
      if (opens === this.opens) this.loadingCatalog = false
    }
  }

  private async searchHits(search: SearchSection, signal: AbortSignal) {
    this.searching = true
    try {
      // An abort (the next key press) ends the wait: that search is not necessary now.
      await wait(this.config.debounce ?? 150, signal)
      const query = { q: this.query, perPage: search.perPage ?? 5, signal }
      const result = await search.provider.search(search.index, query)
      signal.throwIfAborted()
      this.keepActive(() => (this.hits = result.hits))
    } catch (caught) {
      if (!signal.aborted) this.error = message(caught)
    } finally {
      // After an abort, the next search or the end of the actor sets the value.
      if (!signal.aborted) this.searching = false
    }
  }

  @invoke(PaletteState.Loading, { onDone: PaletteState.Ready })
  async load(signal: AbortSignal) {
    const { command, step } = this
    this.error = null
    this.activeIndex = 0
    if (!command || !step) return
    try {
      const page = await loadPage(command, step, { q: this.query, cursor: null, signal })
      if (signal.aborted) return
      this.options = page.options
      this.next = page.next
    } catch (caught) {
      if (signal.aborted) return
      this.clearOptions()
      this.error = message(caught)
    }
  }

  @invoke(PaletteState.LoadingMore, { onDone: PaletteState.Ready })
  async loadMore(signal: AbortSignal) {
    const { command, step } = this
    if (!command || !step || !this.next) return
    this.error = null
    try {
      const page = await loadPage(command, step, { q: this.query, cursor: this.next, signal })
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
    this.progress = null
    try {
      await runCommand(this.config, {
        command,
        args: { ...this.args },
        context: { ...this.context.values },
        signal,
        progress: value => {
          if (!signal.aborted) this.progress = value
        },
      })
    } catch (caught) {
      // After Escape, the run continues, and the palette can be open again for other work.
      if (!signal.aborted) this.failed(caught)
      throw caught
    }
  }

  /** The run failed: the command list shows the error. */
  private failed(caught: unknown): void {
    this.error = message(caught)
    this.command = null
    this.query = ''
    this.activeIndex = 0
    this.clearOptions()
  }
}
