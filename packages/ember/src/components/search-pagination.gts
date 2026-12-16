import Component from '@glimmer/component'
import { fn, hash } from '@ember/helper'
import { on } from '@ember/modifier'
import { Pagination } from '@ember-joinery/ember'
import type { SearchState } from '../search-state.ts'
import { pageItems } from '../page-items.ts'
import { t } from '../i18n.ts'
import { messages } from '../messages.ts'

export interface SearchPaginationSignature {
  Args: {
    state: Pick<SearchState, 'page' | 'pageCount' | 'setPage'>
    /** The accessible name. The default is `Search result pages`. */
    label?: string
  }
  Element: HTMLElement
}

/** The page links of the results: a Joinery `Pagination` of buttons. It shows with two pages or more. */
export default class SearchPagination extends Component<SearchPaginationSignature> {
  get items() {
    const { page, pageCount } = this.args.state
    return pageItems(page, pageCount).map((item, i) =>
      item === 'gap'
        ? { key: `gap-${i}`, isGap: true, page: 0, isCurrent: false }
        : { key: String(item), isGap: false, page: item, isCurrent: item === page },
    )
  }

  get isFirst(): boolean {
    return this.args.state.page <= 1
  }

  get isLast(): boolean {
    return this.args.state.page >= this.args.state.pageCount
  }

  get isShown(): boolean {
    return this.args.state.pageCount > 1
  }

  go = (page: number) => {
    const { state } = this.args
    if (page !== state.page && page >= 1 && page <= state.pageCount) state.setPage(page)
  }
  previous = () => this.go(this.args.state.page - 1)
  next = () => this.go(this.args.state.page + 1)

  <template>
    {{#if this.isShown}}
      <Pagination
        @label={{if @label @label (t messages.paginationLabel)}}
        data-test-scribe-search-pagination
        data-state='page-{{@state.page}}'
        ...attributes
        as |p|
      >
        <p.Content>
          <p.Item>
            <p.Previous
              @as='button'
              type='button'
              aria-disabled={{if this.isFirst 'true' 'false'}}
              {{on 'click' this.previous}}
            />
          </p.Item>
          {{#each this.items key='key' as |item|}}
            <p.Item>
              {{#if item.isGap}}
                <p.Ellipsis />
              {{else}}
                <p.Link
                  @as='button'
                  @isActive={{item.isCurrent}}
                  type='button'
                  aria-label={{t messages.pageLabel (hash page=item.page)}}
                  {{on 'click' (fn this.go item.page)}}
                >{{item.page}}</p.Link>
              {{/if}}
            </p.Item>
          {{/each}}
          <p.Item>
            <p.Next
              @as='button'
              type='button'
              aria-disabled={{if this.isLast 'true' 'false'}}
              {{on 'click' this.next}}
            />
          </p.Item>
        </p.Content>
      </Pagination>
    {{/if}}
  </template>
}
