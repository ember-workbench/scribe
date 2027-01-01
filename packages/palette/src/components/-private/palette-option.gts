import Component from '@glimmer/component'
import { modifier } from 'ember-modifier'
import { Badge, Kbd } from '@ember-joinery/ember'
import { keyLabels } from '../../keys.ts'
import type { PaletteItem } from '../../machine.ts'

export interface PaletteOptionSignature {
  Args: {
    item: PaletteItem
    isActive: boolean
    mac: boolean | undefined
  }
  Element: HTMLDivElement
}

/** One item of the list: its label, its kind and its keys. */
export default class PaletteOption extends Component<PaletteOptionSignature> {
  get selected(): 'true' | 'false' {
    return this.args.isActive ? 'true' : 'false'
  }

  get keyLabels(): string[] {
    const { item, mac } = this.args
    return item.keys?.[0] ? keyLabels(item.keys[0], mac) : []
  }

  /** Keeps the active item in view as the arrows move it. */
  reveal = modifier((element: HTMLElement, [active]: [boolean]) => {
    if (active) element.scrollIntoView?.({ block: 'nearest' })
  })

  <template>
    <div
      class='scribe-palette-item'
      role='option'
      aria-selected={{this.selected}}
      {{this.reveal @isActive}}
      ...attributes
    >
      <span class='scribe-palette-label' data-test-scribe-item-label>{{@item.label}}</span>
      {{#if @item.kind}}
        <Badge @variant='secondary' data-test-scribe-item-kind>{{@item.kind}}</Badge>
      {{/if}}
      {{#if @item.keys}}
        <span class='scribe-palette-keys'>
          {{#each this.keyLabels as |label|}}
            <Kbd data-test-scribe-item-key>{{label}}</Kbd>
          {{/each}}
        </span>
      {{/if}}
    </div>
  </template>
}
