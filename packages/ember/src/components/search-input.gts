import type { TOC } from '@ember/component/template-only'
import { Input } from '@ember-joinery/ember'
import { t } from '../i18n.ts'
import { messages } from '../messages.ts'
import type { SearchState } from '../search-state.ts'

export interface SearchInputSignature {
  Args: {
    state: Pick<SearchState, 'q' | 'status' | 'setQuery'>
    /** The accessible name. The default is `Search`. */
    label?: string
    placeholder?: string
  }
  Element: HTMLInputElement
}

/** The search box: a Joinery `Input` of type `search`. The search runs after the debounce. */
const SearchInput: TOC<SearchInputSignature> = <template>
  <Input
    type='search'
    autocomplete='off'
    aria-label={{if @label @label (t messages.inputLabel)}}
    placeholder={{@placeholder}}
    data-test-scribe-search-input
    data-state={{@state.status}}
    @value={{@state.q}}
    @onValueChange={{@state.setQuery}}
    ...attributes
  />
</template>

export default SearchInput
