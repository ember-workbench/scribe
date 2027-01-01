import { buildWaiter } from '@ember/test-waiters'
import type { Doc } from '@scribe-ts/core'
import { SearchState, type SearchOptions } from './search-state.ts'

const waiter = buildWaiter('@scribe-ts/ember:search')

/**
 * The search state with no markup (ADR 0006). It debounces typed text, aborts old requests and
 * keeps the last result while a new request runs. It stops when `parent` is destroyed.
 * `settled()` of the Ember test helpers waits for the debounce and the request.
 *
 *   books = searchResource(this, { provider: scribe.books, index: books })
 *   // this.books.setQuery('dune'), this.books.hits, this.books.status
 */
export function searchResource<T extends Doc, F extends keyof T & string>(
  parent: object,
  options: SearchOptions<T, F>,
): SearchState<T, F> {
  return new SearchState(parent, {
    hooks: { begin: () => waiter.beginAsync(), end: token => waiter.endAsync(token) },
    ...options,
  })
}
