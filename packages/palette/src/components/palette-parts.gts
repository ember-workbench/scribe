// The parts of the template of `<CommandPalette>`. They are private to the palette: an app
// does not import them.
import { on } from '@ember/modifier'
import { fn } from '@ember/helper'
import type { TOC } from '@ember/component/template-only'
import { modifier } from 'ember-modifier'
import { Alert, Badge, Button, Kbd, Progress, Spinner } from '@ember-joinery/ember'
import type { PaletteItem } from '../machine.ts'
import type { Message } from '../message.ts'
import { messages } from '../messages.ts'

/** Gives a built-in string in the language of the app. */
export type Translate = (message: Message, values?: Record<string, unknown>) => string

/** One item of the list, with what the template shows of it. */
export interface ListRow {
  item: PaletteItem
  /** The place of the item in the whole list. The active item has the active index. */
  index: number
  /** The DOM id, for `aria-activedescendant` of the input. */
  id: string
  /** The key labels of the first binding of a command, or an empty list. */
  keys: string[]
}

/** One section of the list. */
export interface ListGroup {
  /** The DOM id of the title, for `aria-labelledby` of the group. */
  labelId: string
  title: string
  rows: ListRow[]
}

/** Keeps the active item in view as the arrows move it. */
const reveal = modifier((element: HTMLElement, [selected]: [string]) => {
  if (selected === 'true') element.scrollIntoView?.({ block: 'nearest' })
})

const PaletteRow: TOC<{
  Args: { row: ListRow; selected: string; choose: (item: PaletteItem) => void }
}> = <template>
  <div
    id={{@row.id}}
    class='scribe-palette-item'
    role='option'
    aria-selected={{@selected}}
    {{on 'click' (fn @choose @row.item)}}
    {{reveal @selected}}
  >
    <span class='scribe-palette-label' data-test-scribe-item-label>{{@row.item.label}}</span>
    {{#if @row.item.kind}}
      <Badge @variant='secondary' data-test-scribe-item-kind>{{@row.item.kind}}</Badge>
    {{/if}}
    {{#if @row.keys}}
      <span class='scribe-palette-keys'>
        {{#each @row.keys as |label|}}
          <Kbd data-test-scribe-item-key>{{label}}</Kbd>
        {{/each}}
      </span>
    {{/if}}
  </div>
</template>

/** The listbox with its sections, or the text of the empty state. */
export const PaletteList: TOC<{
  Args: {
    id: string | undefined
    label: string
    groups: ListGroup[]
    /** True: the list has no item, and no load or error tells why. */
    empty: boolean
    /** `true` or `false`, for `aria-selected`. */
    isActive: (row: ListRow) => string
    choose: (item: PaletteItem) => void
    t: Translate
  }
}> = <template>
  {{#if @groups.length}}
    <div id={{@id}} role='listbox' aria-label={{@label}}>
      {{#each @groups as |group|}}
        <div role='group' aria-labelledby={{group.labelId}}>
          <div
            id={{group.labelId}}
            class='scribe-palette-heading'
            role='presentation'
            data-test-scribe-section-title
          >{{group.title}}</div>
          {{#each group.rows as |row|}}
            <PaletteRow @row={{row}} @selected={{@isActive row}} @choose={{@choose}} />
          {{/each}}
        </div>
      {{/each}}
    </div>
  {{else if @empty}}
    <p class='scribe-palette-empty' data-test-scribe-palette-empty>{{@t messages.noResults}}</p>
  {{/if}}
</template>

/** "Show more" for a step that has a next page of options. */
export const PaletteMore: TOC<{
  Args: { next: string | null; loading: boolean; more: () => void; t: Translate }
}> = <template>
  {{#if @next}}
    <div class='scribe-palette-more'>
      {{#if @loading}}
        <Spinner @label={{@t messages.loadingMore}} />
      {{else}}
        <Button @variant='ghost' @size='sm' {{on 'click' @more}}>{{@t messages.showMore}}</Button>
      {{/if}}
    </div>
  {{/if}}
</template>

/** The error, and the command that runs with its progress. */
export const PaletteStatus: TOC<{
  Args: {
    error: string | null
    running: boolean
    /** The title of the command that runs. */
    title: string | undefined
    /** The progress of the run, or null when the run gave none. */
    progress: { percent: number } | null
    t: Translate
  }
}> = <template>
  {{#if @error}}
    <Alert @variant='destructive' class='scribe-palette-error' as |a|>
      <a.Description>{{@error}}</a.Description>
    </Alert>
  {{/if}}
  {{#if @running}}
    <div class='scribe-palette-running' role='status' data-test-scribe-palette-running>
      <Spinner @label={{@t messages.running}} />
      <span>{{@title}}</span>
      {{#if @progress}}
        <span>{{@progress.percent}}%</span>
        <Progress
          @value={{@progress.percent}}
          aria-label={{@t messages.progress}}
          class='scribe-palette-progress'
        />
      {{/if}}
    </div>
  {{/if}}
</template>

/** The preview pane of a step: the fields of the active option. */
export const PalettePreview: TOC<{
  Args: { pane: { fields: { name: string; value: string }[] } | null; label: string }
}> = <template>
  {{#if @pane}}
    <aside class='scribe-palette-preview' aria-label={{@label}} data-test-scribe-preview>
      <dl>
        {{#each @pane.fields as |field|}}
          <dt>{{field.name}}</dt>
          <dd>{{field.value}}</dd>
        {{/each}}
      </dl>
    </aside>
  {{/if}}
</template>
