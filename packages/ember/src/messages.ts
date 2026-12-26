import type { SearchErrorKind } from '@scribe-ts/core'
import type { Message } from './message.ts'

/**
 * Every string that `@scribe-ts/ember` shows, in English, in the msgid shape. A translator
 * (`translator:main`) changes them. An argument (`@label`) still has priority.
 */
export const messages = {
  inputLabel: { id: 'scribe.search.inputLabel', message: 'Search' },
  resultsLabel: { id: 'scribe.search.resultsLabel', message: 'Search results' },
  paginationLabel: { id: 'scribe.search.paginationLabel', message: 'Search result pages' },
  pageLabel: { id: 'scribe.search.pageLabel', message: 'Page {page}' },
  emptyTitle: { id: 'scribe.search.emptyTitle', message: 'No results' },
  emptyQuery: {
    id: 'scribe.search.emptyQuery',
    message: 'No result matches “{q}”.',
    description: 'The text under the title when a typed query found nothing.',
  },
  emptyFilters: { id: 'scribe.search.emptyFilters', message: 'No result matches the filters.' },
  retry: { id: 'scribe.search.retry', message: 'Try again' },
  errorNetwork: {
    id: 'scribe.search.error.network',
    message: 'The search service did not answer.',
  },
  errorAuth: { id: 'scribe.search.error.auth', message: 'The search key is not valid.' },
  errorNotFound: {
    id: 'scribe.search.error.notFound',
    message: 'The search index does not exist.',
  },
  errorBadQuery: {
    id: 'scribe.search.error.badQuery',
    message: 'The search service refused the query.',
  },
  errorRateLimit: {
    id: 'scribe.search.error.rateLimit',
    message: 'There are too many searches. Wait, then try again.',
  },
  errorUnsupported: {
    id: 'scribe.search.error.unsupported',
    message: 'This search is not available.',
  },
  errorEngine: { id: 'scribe.search.error.engine', message: 'The search service failed.' },
} satisfies Record<string, Message>

/** The message that `<s.Error>` shows for each kind of search error. */
export const errorMessages: Record<SearchErrorKind, Message> = {
  network: messages.errorNetwork,
  auth: messages.errorAuth,
  'not-found': messages.errorNotFound,
  'bad-query': messages.errorBadQuery,
  'rate-limit': messages.errorRateLimit,
  unsupported: messages.errorUnsupported,
  engine: messages.errorEngine,
}

/** The English text of `errorMessages`. */
export const ERROR_MESSAGES = Object.fromEntries(
  Object.entries(errorMessages).map(([kind, message]) => [kind, message.message]),
) as Record<SearchErrorKind, string>
