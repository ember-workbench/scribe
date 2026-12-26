import Component from '@glimmer/component'
import { on } from '@ember/modifier'
import { Alert, Button } from '@ember-joinery/ember'
import type { SearchState } from '../search-state.ts'
import type { Message } from '../message.ts'
import { t } from '../i18n.ts'
import { errorMessages, messages } from '../messages.ts'

export interface SearchErrorSignature {
  Args: { state: Pick<SearchState, 'error' | 'retry'> }
  /** Optional: your own content in place of the message. It gets the error. */
  Blocks: { default: [error: NonNullable<SearchState['error']>] }
  Element: HTMLElement
}

/**
 * A Joinery `Alert` that shows when the last search failed: a message for the kind of error,
 * and a button that runs the search again.
 */
export default class SearchError extends Component<SearchErrorSignature> {
  get message(): Message | undefined {
    const kind = this.args.state.error?.kind
    return kind ? errorMessages[kind] : undefined
  }

  <template>
    {{#if @state.error}}
      <Alert
        @variant='destructive'
        data-test-scribe-search-error={{@state.error.kind}}
        ...attributes
        as |a|
      >
        {{#if (has-block)}}
          {{yield @state.error}}
        {{else}}
          {{#if this.message}}<a.Title>{{t this.message}}</a.Title>{{/if}}
        {{/if}}
        <a.Action>
          <Button @size='sm' @variant='outline' type='button' {{on 'click' @state.retry}}>
            {{t messages.retry}}
          </Button>
        </a.Action>
      </Alert>
    {{/if}}
  </template>
}
