import Component from '@glimmer/component'
import { on } from '@ember/modifier'
import { concat, fn } from '@ember/helper'
import { guidFor } from '@ember/object/internals'
import { registerDestructor } from '@ember/destroyable'
import { waitForPromise } from '@ember/test-waiters'
import { setOwner } from '@ember/owner'
import type Owner from '@ember/owner'
import { modifier } from 'ember-modifier'
import type { Message } from '../message.ts'
// The Ember package wires Switchyard into Ember (tracking and test waiters) when it loads.
import { matches } from '@switchyard-ts/ember'
import { Alert, Badge, Button, Kbd, Progress, Spinner } from '@ember-joinery/ember'
import { contexts as pageContexts, type ContextRegistry } from '../context.ts'
import { comboOf, isField, keyLabels, normalize, resolveKey } from '../keys.ts'
import { PaletteState, type PaletteItem, type PaletteMachine } from '../machine.ts'
import '../palette.css'
import { sectionTitle, translate } from '../i18n.ts'
import { messages } from '../messages.ts'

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
const show = (value: unknown) =>
  typeof value === 'string'
    ? value
    : value === null || value === undefined
      ? ''
      : JSON.stringify(value)

const percent = (value: number | null) => (value === null ? null : Math.round(value * 100))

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

  get isLoadingMore(): boolean {
    return this.palette.matches(PaletteState.LoadingMore)
  }

  get showsEmpty(): boolean {
    return (
      this.palette.items.length === 0 && !this.isRunning && !this.isLoading && !this.palette.error
    )
  }

  get progress(): number | null {
    return percent(this.palette.progress)
  }

  get previewFields(): { name: string; value: string }[] {
    return Object.entries(this.palette.preview ?? {}).map(([name, value]) => ({
      name,
      value: show(value),
    }))
  }

  get activeId(): string | undefined {
    const index = this.palette.activeIndex
    return this.palette.activeItem ? `${this.id}-item-${index}` : undefined
  }

  itemId = (item: PaletteItem) =>
    `${this.id}-item-${this.palette.items.findIndex(i => i.key === item.key)}`

  isActive = (item: PaletteItem) => (item.key === this.palette.activeItem?.key ? 'true' : 'false')

  t = (message: Message, values?: Record<string, unknown>) => translate(this, message, values)
  sectionTitle = (section: { id: string; title: string }) => sectionTitle(this, section)

  labelsOf = (item: PaletteItem) => (item.keys?.[0] ? keyLabels(item.keys[0], this.args.mac) : [])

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

  onDocumentKey = (event: KeyboardEvent) => {
    const combo = comboOf(event)
    if (combo === normalize(this.args.openKey ?? 'Mod+K', this.args.mac)) {
      event.preventDefault()
      if (this.palette.isOpen) this.close()
      else this.open()
      return
    }
    if (this.palette.isOpen) return
    const context = this.contexts.contextFor(document.activeElement)
    const command = resolveKey(this.palette.allCommands, {
      combo,
      inField: isField(event.target instanceof Element ? event.target : null),
      context,
      ...(this.args.mac === undefined ? {} : { mac: this.args.mac }),
    })
    if (!command) return
    event.preventDefault()
    this.open()
    this.palette.pick(command)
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

  more = () => this.palette.more()

  /** Takes the focus. It keeps the element that had it, also when the host opened the palette. */
  focus = modifier((element: HTMLInputElement) => {
    const before = focused()
    if (before && !element.closest('[role="dialog"]')?.contains(before)) this.returnFocus = before
    element.focus()
  })

  /** Keeps the active item in view as the arrows move it. */
  reveal = modifier((element: HTMLElement, [active]: [string]) => {
    if (active === 'true') element.scrollIntoView?.({ block: 'nearest' })
  })

  <template>
    {{#if this.palette.isOpen}}
      {{#unless @inline}}
        <div class='scribe-palette-backdrop' {{on 'click' this.close}}></div>
      {{/unless}}
      <div
        class='scribe-palette {{if @inline "scribe-palette-inline"}}'
        role='dialog'
        aria-modal={{if @inline 'false' 'true'}}
        aria-label={{if @label @label (this.t messages.paletteLabel)}}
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
            aria-controls={{if this.palette.items.length (concat this.id '-list')}}
            aria-autocomplete='list'
            aria-activedescendant={{this.activeId}}
            aria-label={{if
              this.palette.step
              this.palette.step.title
              (if @label @label (this.t messages.searchLabel))
            }}
            placeholder={{if @placeholder @placeholder (this.t messages.placeholder)}}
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

        {{#if this.palette.error}}
          <Alert @variant='destructive' class='scribe-palette-error' as |a|>
            <a.Description>{{this.palette.error}}</a.Description>
          </Alert>
        {{/if}}

        {{#if this.isRunning}}
          <div class='scribe-palette-running' role='status' data-test-scribe-palette-running>
            <Spinner @label={{this.t messages.running}} />
            <span>{{this.palette.command.title}}</span>
            {{#if this.palette.progress}}
              <span>{{this.progress}}%</span>
              <Progress
                @value={{this.progress}}
                aria-label={{this.t messages.progress}}
                class='scribe-palette-progress'
              />
            {{/if}}
          </div>
        {{/if}}

        <div class='scribe-palette-body'>
          <div class='scribe-palette-list'>
            {{#if this.palette.items.length}}
              <div
                id='{{this.id}}-list'
                role='listbox'
                aria-label={{if
                  this.palette.step
                  this.palette.step.title
                  (this.t messages.listLabel)
                }}
              >
                {{#each this.palette.sections as |section|}}
                  <div role='group' aria-labelledby='{{this.id}}-section-{{section.id}}'>
                    <div
                      id='{{this.id}}-section-{{section.id}}'
                      class='scribe-palette-heading'
                      role='presentation'
                      data-test-scribe-section-title
                    >{{this.sectionTitle section}}</div>
                    {{#each section.items as |item|}}
                      <div
                        id={{this.itemId item}}
                        class='scribe-palette-item'
                        role='option'
                        aria-selected={{this.isActive item}}
                        {{on 'click' (fn this.choose item)}}
                        {{this.reveal (this.isActive item)}}
                      >
                        <span
                          class='scribe-palette-label'
                          data-test-scribe-item-label
                        >{{item.label}}</span>
                        {{#if item.kind}}
                          <Badge
                            @variant='secondary'
                            data-test-scribe-item-kind
                          >{{item.kind}}</Badge>
                        {{/if}}
                        {{#if item.keys}}
                          <span class='scribe-palette-keys'>
                            {{#each (this.labelsOf item) as |label|}}
                              <Kbd data-test-scribe-item-key>{{label}}</Kbd>
                            {{/each}}
                          </span>
                        {{/if}}
                      </div>
                    {{/each}}
                  </div>
                {{/each}}
              </div>
            {{/if}}
            {{#if this.showsEmpty}}
              <p class='scribe-palette-empty' data-test-scribe-palette-empty>{{this.t
                  messages.noResults
                }}</p>
            {{/if}}
            {{#if this.palette.next}}
              <div class='scribe-palette-more'>
                {{#if this.isLoadingMore}}
                  <Spinner @label={{this.t messages.loadingMore}} />
                {{else}}
                  <Button @variant='ghost' @size='sm' {{on 'click' this.more}}>{{this.t
                      messages.showMore
                    }}</Button>
                {{/if}}
              </div>
            {{/if}}
          </div>
          {{#if this.palette.preview}}
            <aside
              class='scribe-palette-preview'
              aria-label={{this.t messages.preview}}
              data-test-scribe-preview
            >
              <dl>
                {{#each this.previewFields as |field|}}
                  <dt>{{field.name}}</dt>
                  <dd>{{field.value}}</dd>
                {{/each}}
              </dl>
            </aside>
          {{/if}}
        </div>
      </div>
    {{/if}}
  </template>
}
