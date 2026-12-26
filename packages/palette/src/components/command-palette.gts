import Component from '@glimmer/component'
import { cached } from '@glimmer/tracking'
import { on } from '@ember/modifier'
import { guidFor } from '@ember/object/internals'
import { registerDestructor } from '@ember/destroyable'
import { waitForPromise } from '@ember/test-waiters'
import { setOwner } from '@ember/owner'
import type Owner from '@ember/owner'
import { modifier } from 'ember-modifier'
import type { Message } from '../message.ts'
// The Ember package wires Switchyard into Ember (tracking and test waiters) when it loads.
import { matches } from '@switchyard-ts/ember'
import { Spinner } from '@ember-joinery/ember'
import { contexts as pageContexts, type ContextRegistry } from '../context.ts'
import { comboOf, isField, keyLabels, normalize, resolveKey } from '../keys.ts'
import { PaletteState, type PaletteItem, type PaletteMachine } from '../machine.ts'
import '../palette.css'
import { sectionTitle, translate } from '../i18n.ts'
import { messages } from '../messages.ts'
import {
  PaletteList,
  PaletteMore,
  PalettePreview,
  PaletteStatus,
  type ListGroup,
  type ListRow,
} from './palette-parts.gts'

export interface CommandPaletteSignature {
  Args: {
    palette: PaletteMachine
    /** The context registry. The default is the registry of the page. */
    contexts?: ContextRegistry
    /** The key that opens and closes the palette. The default is `Mod+K`. */
    openKey?: string
    /**
     * The name of the dialog and of its input for screen readers. The defaults are "Command
     * palette" and "Search commands".
     */
    label?: string
    placeholder?: string
    /** True: the palette shows in the page flow, with no backdrop (for stories and docs). */
    inline?: boolean
    /** ⌘ labels (macOS) or Ctrl labels. The default is the platform of the browser. */
    mac?: boolean
  }
  Element: HTMLDivElement
}

/** Shows a preview value as text. */
function show(value: unknown): string {
  if (typeof value === 'string') return value
  return value === null || value === undefined ? '' : JSON.stringify(value)
}

/** The element that has the focus, also inside a shadow root. */
function focused(): HTMLElement | null {
  let active = document.activeElement
  while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement
  return active instanceof HTMLElement ? active : null
}

/** The element where a key press started, also when that element is in a shadow root. */
function origin(event: Event): Element | null {
  const [first] = event.composedPath()
  return first instanceof Element ? first : null
}

/**
 * The command palette (ADR 0007): a dialog with a combobox and a list of sections. It shows the
 * steps of a command, the preview pane of a step, and the progress of a run. Its keys:
 * the arrows, Enter and Escape. In Running, only Escape works.
 */
export default class CommandPalette extends Component<CommandPaletteSignature> {
  /** The host owns the machine and its lifetime: the palette only starts it. */
  get palette(): PaletteMachine {
    return this.args.palette
  }
  id = guidFor(this)
  private input: HTMLInputElement | null = null
  private returnFocus: HTMLElement | null = null

  constructor(owner: Owner, args: CommandPaletteSignature['Args']) {
    super(owner, args)
    this.args.palette.start()
    this.args.palette.track = waitForPromise
    this.args.palette.adopt(command => setOwner(command, owner))
    document.addEventListener('keydown', this.onDocumentKey)
    registerDestructor(this, () => document.removeEventListener('keydown', this.onDocumentKey))
  }

  get contexts(): ContextRegistry {
    return this.args.contexts ?? pageContexts
  }

  get stateName(): string {
    return String(this.palette.state.value)
  }

  get isRunning(): boolean {
    return matches(this.palette, PaletteState.Running)
  }

  get isLoading(): boolean {
    const { palette } = this
    return palette.matches(PaletteState.Loading) || palette.loadingCatalog || palette.searching
  }

  get isLoadingMore(): boolean {
    return this.palette.matches(PaletteState.LoadingMore)
  }

  /**
   * The sections of the list, one time for each change of the list. Each row has its DOM id, so
   * the template does not find the place of each item in the list again.
   */
  @cached
  get groups(): ListGroup[] {
    let count = 0
    const row = (item: PaletteItem): ListRow => {
      const index = count++
      const keys = item.keys?.[0] ? keyLabels(item.keys[0], this.args.mac) : []
      return { item, index, id: `${this.id}-item-${index}`, keys }
    }
    return this.palette.sections
      .filter(section => section.items.length > 0)
      .map((section, place) => ({
        // The id of a section can have a space: the DOM id has the place of the section.
        labelId: `${this.id}-section-${place}`,
        title: sectionTitle(this, section),
        rows: section.items.map(row),
      }))
  }

  get count(): number {
    return this.groups.reduce((sum, group) => sum + group.rows.length, 0)
  }

  get showsEmpty(): boolean {
    return this.count === 0 && !this.isRunning && !this.isLoading && !this.palette.error
  }

  /** The progress of the run in percent, or null when the run gave none. */
  get progress(): { percent: number } | null {
    const value = this.palette.progress
    return value ? { percent: Math.round(value * 100) } : null
  }

  get previewPane(): { fields: { name: string; value: string }[] } | null {
    const { preview } = this.palette
    if (!preview) return null
    return {
      fields: Object.entries(preview).map(([name, value]) => ({ name, value: show(value) })),
    }
  }

  get classes(): string {
    return this.args.inline ? 'scribe-palette scribe-palette-inline' : 'scribe-palette'
  }

  get modal(): string {
    return this.args.inline ? 'false' : 'true'
  }

  get dialogLabel(): string {
    return this.args.label || this.t(messages.paletteLabel)
  }

  /** The name of the input: the prompt of the step, else `@label`, else the built-in name. */
  get inputLabel(): string {
    const step = this.palette.step
    return step ? step.title : this.args.label || this.t(messages.searchLabel)
  }

  get listLabel(): string {
    const step = this.palette.step
    return step ? step.title : this.t(messages.listLabel)
  }

  get placeholder(): string {
    return this.args.placeholder || this.t(messages.placeholder)
  }

  /** The DOM id of the list. The input controls no list when the list has no item. */
  get listId(): string | undefined {
    return this.count > 0 ? `${this.id}-list` : undefined
  }

  get expanded(): string {
    return this.count > 0 ? 'true' : 'false'
  }

  get activeId(): string | undefined {
    const index = this.palette.activeIndex
    return index < this.count ? `${this.id}-item-${index}` : undefined
  }

  isActive = (row: ListRow) => (row.index === this.palette.activeIndex ? 'true' : 'false')

  t = (message: Message, values?: Record<string, unknown>) => translate(this, message, values)

  open(): void {
    this.palette.open(this.contexts.contextFor(document.activeElement))
  }

  /** The backdrop and the open key close the palette, but not while a command runs. */
  close = () => {
    if (this.palette.isOpen && !this.isRunning) this.palette.close()
  }

  onDocumentKey = (event: KeyboardEvent) => {
    const combo = comboOf(event)
    if (combo === normalize(this.args.openKey ?? 'Mod+K', this.args.mac)) this.toggle(event)
    else if (!this.palette.isOpen) this.runKey(event, combo)
  }

  /** The key of `@openKey` opens the palette, or closes it. */
  private toggle(event: KeyboardEvent): void {
    event.preventDefault()
    if (this.palette.isOpen) this.close()
    else this.open()
  }

  /** The key of a command opens the palette on that command (ADR 0008). */
  private runKey(event: KeyboardEvent, combo: string): void {
    const context = this.contexts.contextFor(document.activeElement)
    const mac = this.args.mac === undefined ? {} : { mac: this.args.mac }
    // The key of a field in a shadow root belongs to that field too.
    const press = { combo, inField: isField(origin(event)), context, ...mac }
    const command = resolveKey(this.palette.allCommands, press)
    if (!command) return
    event.preventDefault()
    this.open()
    this.palette.pick(command)
  }

  onInput = (event: Event) => {
    this.palette.type((event.target as HTMLInputElement).value)
  }

  /** The keys of the list. The input has them, because it keeps the focus. */
  onKey = (event: KeyboardEvent) => {
    const actions: Record<string, (() => void) | undefined> = {
      ArrowDown: () => this.palette.move(1),
      ArrowUp: () => this.palette.move(-1),
      Enter: () => this.palette.enter(),
    }
    this.act(event, actions[event.key])
  }

  /** The keys of the dialog, for each control in it: Escape, and Tab in a modal palette. */
  onDialogKey = (event: KeyboardEvent) => {
    if (event.key === 'Escape') this.act(event, () => this.escape())
    else if (event.key === 'Tab' && !this.args.inline) this.act(event, () => this.tab(event))
  }

  /** Does the action of a key. An input method that composes text keeps its keys. */
  private act(event: KeyboardEvent, action: (() => void) | undefined): void {
    if (!action || event.isComposing || event.keyCode === 229) return
    event.preventDefault()
    event.stopPropagation()
    action()
  }

  private escape(): void {
    this.palette.escape()
    // "Show more" can have the focus, and one step back can remove it.
    if (this.palette.isOpen) this.input?.focus()
  }

  /** Tab stays in a modal dialog: the focus goes to the next control, then to the first. */
  private tab(event: KeyboardEvent): void {
    const dialog = event.currentTarget as HTMLElement
    const stops = [...dialog.querySelectorAll<HTMLElement>('input, button:not(:disabled)')]
    const active = focused()
    const place = active ? stops.indexOf(active) : -1
    const step = event.shiftKey ? -1 : 1
    stops[(place + step + stops.length) % stops.length]?.focus()
  }

  choose = (item: PaletteItem) => this.palette.choose(item)

  more = () => {
    this.palette.more()
    // The button goes away while the page loads: the input keeps the focus and the keys.
    this.input?.focus()
  }

  /**
   * Takes the focus when the palette opens, and gives it back when the palette closes: after a
   * key, after a click, or when a run ends. It keeps the element that had the focus, also when
   * the host opened the palette.
   */
  focus = modifier((element: HTMLInputElement) => {
    const dialog = element.closest('[role="dialog"]')
    const before = focused()
    if (before && !dialog?.contains(before)) this.returnFocus = before
    this.input = element
    element.focus()
    return () => {
      this.input = null
      // A command can give the focus to an element of the page: that element keeps it.
      const now = focused()
      if (!now || now === document.body || dialog?.contains(now)) this.returnFocus?.focus()
      this.returnFocus = null
    }
  })

  <template>
    {{#if this.palette.isOpen}}
      {{#unless @inline}}
        <div
          class='scribe-palette-backdrop'
          data-test-scribe-palette-backdrop
          {{on 'click' this.close}}
        ></div>
      {{/unless}}
      <div
        class={{this.classes}}
        role='dialog'
        aria-modal={{this.modal}}
        aria-label={{this.dialogLabel}}
        data-test-scribe-palette
        data-state={{this.stateName}}
        {{on 'keydown' this.onDialogKey}}
        ...attributes
      >
        {{#if this.palette.step}}
          <div class='scribe-palette-step' data-test-scribe-palette-step>
            {{this.palette.command.title}}
            ›
            {{this.palette.step.title}}
          </div>
        {{/if}}
        <div class='scribe-palette-search'>
          <input
            class='scribe-palette-input'
            type='text'
            role='combobox'
            aria-expanded={{this.expanded}}
            aria-controls={{this.listId}}
            aria-autocomplete='list'
            aria-activedescendant={{this.activeId}}
            aria-label={{this.inputLabel}}
            placeholder={{this.placeholder}}
            autocomplete='off'
            spellcheck='false'
            readonly={{this.isRunning}}
            value={{this.palette.query}}
            {{on 'input' this.onInput}}
            {{on 'keydown' this.onKey}}
            {{this.focus}}
          />
          {{#if this.isLoading}}
            <Spinner @label={{this.t messages.loading}} class='scribe-palette-spinner' />
          {{/if}}
        </div>

        <PaletteStatus
          @error={{this.palette.error}}
          @running={{this.isRunning}}
          @title={{this.palette.command.title}}
          @progress={{this.progress}}
          @t={{this.t}}
        />

        <div class='scribe-palette-body'>
          <div class='scribe-palette-list'>
            <PaletteList
              @id={{this.listId}}
              @label={{this.listLabel}}
              @groups={{this.groups}}
              @empty={{this.showsEmpty}}
              @isActive={{this.isActive}}
              @choose={{this.choose}}
              @t={{this.t}}
            />
            <PaletteMore
              @next={{this.palette.next}}
              @loading={{this.isLoadingMore}}
              @more={{this.more}}
              @t={{this.t}}
            />
          </div>
          <PalettePreview @pane={{this.previewPane}} @label={{this.t messages.preview}} />
        </div>
      </div>
    {{/if}}
  </template>
}
