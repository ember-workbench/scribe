import type { TOC } from '@ember/component/template-only'
import { on } from '@ember/modifier'
import { Button, Spinner } from '@ember-joinery/ember'
import type { Message } from '../../message.ts'
import { messages } from '../../messages.ts'

export interface PaletteMoreSignature {
  Args: {
    isLoading: boolean
    onMore: () => void
    t: (message: Message) => string
  }
}

/** The button for the next page of options, or a spinner while that page loads. */
const PaletteMore: TOC<PaletteMoreSignature> = <template>
  <div class='scribe-palette-more'>
    {{#if @isLoading}}
      <Spinner @label={{@t messages.loadingMore}} />
    {{else}}
      <Button @variant='ghost' @size='sm' {{on 'click' @onMore}}>{{@t messages.showMore}}</Button>
    {{/if}}
  </div>
</template>

export default PaletteMore
