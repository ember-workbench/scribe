import Component from '@glimmer/component'
import { htmlSafe } from '@ember/template'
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

// The two styles are constants. `htmlSafe` lets Ember bind them with no style warning.
const STYLE = 'list-style: none; margin: 0; padding: 0; transition: opacity 150ms;'
const READY = htmlSafe(STYLE)
const LOADING = htmlSafe(`${STYLE} opacity: 0.6;`)

/**
 * The list of hits. It yields each hit: put an `<s.Hit>` in the block. While a new request runs,
 * it keeps the last hits, dims them and sets `aria-busy`.
 */
export default class SearchResults<T extends Doc> extends Component<SearchResultsSignature<T>> {
  get isLoading(): boolean {
    return this.args.state.status === 'loading'
  }

  get style() {
    return this.isLoading ? LOADING : READY
  }

  <template>
    <ul
      aria-label={{if @label @label (t messages.resultsLabel)}}
      aria-busy={{if this.isLoading 'true' 'false'}}
      data-test-scribe-search-results
      data-state={{@state.status}}
      style={{this.style}}
      ...attributes
    >
      {{#each @state.hits key='id' as |hit|}}
        {{yield hit}}
      {{/each}}
    </ul>
  </template>
}
