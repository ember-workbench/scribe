import Component from '@glimmer/component'
import type { Doc, Hit } from '@scribe-ts/core'
import { t } from '../i18n.ts'
import { messages } from '../messages.ts'
import type { SearchStatus } from '../search-state.ts'

export interface SearchResultsSignature<T extends Doc> {
  Args: {
    state: { hits: Hit<T>[]; status: SearchStatus }
    /** The accessible name of the list. The default is `Search results`. */
    label?: string
  }
  Blocks: { default: [hit: Hit<T>] }
  Element: HTMLUListElement
}

/**
 * The list of hits. It yields each hit: put an `<s.Hit>` in the block. While a new request runs,
 * it keeps the last hits, dims them and sets `aria-busy`.
 */
export default class SearchResults<T extends Doc> extends Component<SearchResultsSignature<T>> {
  get isLoading(): boolean {
    return this.args.state.status === 'loading'
  }

  <template>
    <ul
      aria-label={{if @label @label (t messages.resultsLabel)}}
      aria-busy={{if this.isLoading 'true' 'false'}}
      data-test-scribe-search-results
      data-state={{@state.status}}
      style='list-style: none; margin: 0; padding: 0; transition: opacity 150ms; {{if
        this.isLoading
        "opacity: 0.6;"
      }}'
      ...attributes
    >
      {{#each @state.hits key='id' as |hit|}}
        {{yield hit}}
      {{/each}}
    </ul>
  </template>
}
