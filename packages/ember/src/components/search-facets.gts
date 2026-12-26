import Component from '@glimmer/component'
import { fn } from '@ember/helper'
import { guidFor } from '@ember/object/internals'
import { Checkbox, Label } from '@ember-joinery/ember'
import type { FacetValue } from '@scribe-ts/core'

export interface SearchFacetsSignature<F extends string> {
  Args: {
    state: {
      facets: Partial<Record<F, FacetValue[]>>
      toggle(field: F, value: string): void
      isRefined(field: F, value: string): boolean
    }
    field: F
    /** The legend. The default is the field name. */
    label?: string
  }
  Element: HTMLFieldSetElement
}

/**
 * The values of one facet, each with its count and a Joinery `Checkbox`. A checked value
 * refines the search to the documents with that value.
 */
export default class SearchFacets<F extends string> extends Component<SearchFacetsSignature<F>> {
  get values() {
    const { state, field } = this.args
    const id = guidFor(this)
    return (state.facets[field] ?? []).map((facet, i) => ({
      ...facet,
      id: `${id}-${i}`,
      checked: state.isRefined(field, facet.value),
    }))
  }

  toggle = (value: string) => this.args.state.toggle(this.args.field, value)

  <template>
    <fieldset
      data-test-scribe-search-facets={{@field}}
      style='border: 0; margin: 0; padding: 0; display: grid; gap: 0.5rem; color: var(--foreground)'
      ...attributes
    >
      <legend style='font-weight: 600; margin-bottom: 0.5rem'>{{if @label @label @field}}</legend>
      {{#each this.values key='value' as |facet|}}
        <div style='display: flex; align-items: center; gap: 0.5rem' data-test-scribe-search-facet>
          <Checkbox
            id={{facet.id}}
            @checked={{facet.checked}}
            @onCheckedChange={{fn this.toggle facet.value}}
          />
          <Label for={{facet.id}}>{{facet.value}}
            <span style='color: var(--muted-foreground)'>({{facet.count}})</span></Label>
        </div>
      {{/each}}
    </fieldset>
  </template>
}
