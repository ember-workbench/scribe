import Component from '@glimmer/component'
import { fn } from '@ember/helper'
import { on } from '@ember/modifier'
import { sectionTitle } from '../../i18n.ts'
import type { PaletteItem, PaletteMachine } from '../../machine.ts'
import PaletteOption from './palette-option.gts'

export interface PaletteListSignature {
  Args: {
    palette: PaletteMachine
    /** The start of each element id in the list. */
    id: string
    mac: boolean | undefined
    onChoose: (item: PaletteItem) => void
  }
  Element: HTMLDivElement
}

/** The items of the palette, by section. */
export default class PaletteList extends Component<PaletteListSignature> {
  itemId = (item: PaletteItem) =>
    `${this.args.id}-item-${this.args.palette.items.findIndex(i => i.key === item.key)}`

  isActive = (item: PaletteItem) => item.key === this.args.palette.activeItem?.key

  sectionTitle = (section: { id: string; title: string }) => sectionTitle(this, section)

  <template>
    <div id='{{@id}}-list' role='listbox' ...attributes>
      {{#each @palette.sections as |section|}}
        <div role='group' aria-labelledby='{{@id}}-section-{{section.id}}'>
          <div
            id='{{@id}}-section-{{section.id}}'
            class='scribe-palette-heading'
            role='presentation'
            data-test-scribe-section-title
          >{{this.sectionTitle section}}</div>
          {{#each section.items as |item|}}
            <PaletteOption
              @item={{item}}
              @isActive={{this.isActive item}}
              @mac={{@mac}}
              id={{this.itemId item}}
              {{on 'click' (fn @onChoose item)}}
            />
          {{/each}}
        </div>
      {{/each}}
    </div>
  </template>
}
