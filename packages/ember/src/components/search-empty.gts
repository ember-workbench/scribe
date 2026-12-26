import type { TOC } from '@ember/component/template-only'
import { hash } from '@ember/helper'
import { Empty } from '@ember-joinery/ember'
import { t } from '../i18n.ts'
import { messages } from '../messages.ts'
import type { SearchState } from '../search-state.ts'

export interface SearchEmptySignature {
  Args: { state: Pick<SearchState, 'q' | 'isEmpty'> }
  /** Optional: your own content in place of the default title and description. */
  Blocks: { default: [] }
  Element: HTMLElement
}

/** A Joinery `Empty` that shows when the last search is done and found nothing. */
const SearchEmpty: TOC<SearchEmptySignature> = <template>
  {{#if @state.isEmpty}}
    <Empty role='status' data-test-scribe-search-empty ...attributes as |e|>
      {{#if (has-block)}}
        {{yield}}
      {{else}}
        <e.Header>
          <e.Title>{{t messages.emptyTitle}}</e.Title>
          <e.Description>
            {{#if @state.q}}
              {{t messages.emptyQuery (hash q=@state.q)}}
            {{else}}
              {{t messages.emptyFilters}}
            {{/if}}
          </e.Description>
        </e.Header>
      {{/if}}
    </Empty>
  {{/if}}
</template>

export default SearchEmpty
