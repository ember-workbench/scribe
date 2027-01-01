import Component from '@glimmer/component'
import { PaletteState, type PaletteItem, type PaletteMachine } from '../../machine.ts'
import type { Message } from '../../message.ts'
import { messages } from '../../messages.ts'
import PaletteList from './palette-list.gts'
import PaletteMore from './palette-more.gts'
import PalettePreview from './palette-preview.gts'

export interface PaletteBodySignature {
  Args: {
    palette: PaletteMachine
    /** The start of each element id in the palette. */
    id: string
    /** True while a command runs or the first items load: an empty list is not a result then. */
    isBusy: boolean
    mac: boolean | undefined
    onChoose: (item: PaletteItem) => void
    t: (message: Message) => string
  }
}

/** The list of the palette, its empty text, the button for more options, and the preview pane. */
export default class PaletteBody extends Component<PaletteBodySignature> {
  get isLoadingMore(): boolean {
    return this.args.palette.matches(PaletteState.LoadingMore)
  }

  get showsEmpty(): boolean {
    const { palette, isBusy } = this.args
    return palette.items.length === 0 && !isBusy && !palette.error
  }

  get listLabel(): string {
    return this.args.palette.step?.title ?? this.args.t(messages.listLabel)
  }

  more = () => this.args.palette.more()

  <template>
    <div class='scribe-palette-body'>
      <div class='scribe-palette-list'>
        {{#if @palette.items.length}}
          <PaletteList
            @palette={{@palette}}
            @id={{@id}}
            @mac={{@mac}}
            @onChoose={{@onChoose}}
            aria-label={{this.listLabel}}
          />
        {{/if}}
        {{#if this.showsEmpty}}
          <p class='scribe-palette-empty' data-test-scribe-palette-empty>{{@t
              messages.noResults
            }}</p>
        {{/if}}
        {{#if @palette.next}}
          <PaletteMore @isLoading={{this.isLoadingMore}} @onMore={{this.more}} @t={{@t}} />
        {{/if}}
      </div>
      {{#if @palette.preview}}
        <PalettePreview @preview={{@palette.preview}} aria-label={{@t messages.preview}} />
      {{/if}}
    </div>
  </template>
}
