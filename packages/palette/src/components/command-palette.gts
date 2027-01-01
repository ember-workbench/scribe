import Component from '@glimmer/component'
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
import { comboOf, isField, normalize, resolveKey } from '../keys.ts'
import { PaletteState, type PaletteItem, type PaletteMachine } from '../machine.ts'
import '../palette.css'
import { translate } from '../i18n.ts'
import { messages } from '../messages.ts'
import PaletteBackdrop from './-private/palette-backdrop.gts'
import PaletteBody from './-private/palette-body.gts'
import PaletteStatus from './-private/palette-status.gts'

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

/** The element that has the focus, also inside a shadow root. */
function focused(): HTMLElement | null {
  let active = document.activeElement
  while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement
  return active instanceof HTMLElement ? active : null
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
    return this.palette.matches(PaletteState.Loading) || this.palette.loadingCatalog
  }

  get isBusy(): boolean {
    return this.isRunning || this.isLoading
  }

  /** The name of the dialog. */
  get label(): string {
    return this.args.label || this.t(messages.paletteLabel)
  }

  /** The name of the input: the prompt of the step, or the name of the palette. */
  get inputLabel(): string {
    return this.palette.step?.title ?? (this.args.label || this.t(messages.searchLabel))
  }

  get placeholder(): string {
    return this.args.placeholder || this.t(messages.placeholder)
  }

  /** The id of the list, while it has items. */
  get listId(): string | undefined {
    return this.palette.items.length > 0 ? `${this.id}-list` : undefined
  }

  get activeId(): string | undefined {
    const index = this.palette.activeIndex
    return this.palette.activeItem ? `${this.id}-item-${index}` : undefined
  }

  t = (message: Message, values?: Record<string, unknown>) => translate(this, message, values)

  open(): void {
    this.palette.open(this.contexts.contextFor(document.activeElement))
  }

  /** The backdrop and the open key close the palette, but not while a command runs. */
  close = () => {
    if (!this.palette.isOpen || this.isRunning) return
    this.palette.close()
    this.restoreFocus()
  }

  private restoreFocus(): void {
    this.returnFocus?.focus()
    this.returnFocus = null
  }

  private toggle(): void {
    if (this.palette.isOpen) this.close()
    else this.open()
  }

  onDocumentKey = (event: KeyboardEvent) => {
    const combo = comboOf(event)
    if (combo === normalize(this.args.openKey ?? 'Mod+K', this.args.mac)) {
      event.preventDefault()
      this.toggle()
      return
    }
    if (this.palette.isOpen) return
    const command = this.commandFor(event, combo)
    if (!command) return
    event.preventDefault()
    this.open()
    this.palette.pick(command)
  }

  /** The command that a key press on the page runs, or null. */
  private commandFor({ target }: KeyboardEvent, combo: string) {
    return resolveKey(this.palette.allCommands, {
      combo,
      inField: isField(target instanceof Element ? target : null),
      context: this.contexts.contextFor(document.activeElement),
      mac: this.args.mac,
    })
  }

  onInput = (event: Event) => {
    this.palette.type((event.target as HTMLInputElement).value)
  }

  onKey = (event: KeyboardEvent) => {
    const actions: Record<string, () => void> = {
      ArrowDown: () => this.palette.move(1),
      ArrowUp: () => this.palette.move(-1),
      Enter: () => this.palette.enter(),
      Escape: () => {
        this.palette.escape()
        if (!this.palette.isOpen) this.restoreFocus()
      },
    }
    const action = actions[event.key]
    if (!action) return
    event.preventDefault()
    event.stopPropagation()
    action()
  }

  choose = (item: PaletteItem) => {
    this.palette.choose(item)
    if (!this.palette.isOpen) this.restoreFocus()
  }

  /** Takes the focus. It keeps the element that had it, also when the host opened the palette. */
  focus = modifier((element: HTMLInputElement) => {
    const before = focused()
    if (before && !element.closest('[role="dialog"]')?.contains(before)) this.returnFocus = before
    element.focus()
  })

  <template>
    {{#if this.palette.isOpen}}
      {{#unless @inline}}
        <PaletteBackdrop @onClose={{this.close}} />
      {{/unless}}
      <div
        class='scribe-palette {{if @inline "scribe-palette-inline"}}'
        role='dialog'
        aria-modal={{if @inline 'false' 'true'}}
        aria-label={{this.label}}
        data-test-scribe-palette
        data-state={{this.stateName}}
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
            aria-expanded='true'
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

        <PaletteStatus @palette={{this.palette}} @isRunning={{this.isRunning}} @t={{this.t}} />
        <PaletteBody
          @palette={{this.palette}}
          @id={{this.id}}
          @isBusy={{this.isBusy}}
          @mac={{@mac}}
          @onChoose={{this.choose}}
          @t={{this.t}}
        />
      </div>
    {{/if}}
  </template>
}
