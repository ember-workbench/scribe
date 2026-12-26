import type { Message } from './message.ts'

/**
 * Every string that `@scribe-ts/palette` shows, in English, in the msgid shape. A translator
 * (`translator:main`) changes them. An argument (`@label`, `@placeholder`) still has priority.
 */
export const messages = {
  paletteLabel: { id: 'scribe.palette.label', message: 'Command palette' },
  searchLabel: { id: 'scribe.palette.searchLabel', message: 'Search commands' },
  placeholder: { id: 'scribe.palette.placeholder', message: 'Type a command or search…' },
  loading: { id: 'scribe.palette.loading', message: 'Loading' },
  running: { id: 'scribe.palette.running', message: 'Running' },
  progress: { id: 'scribe.palette.progress', message: 'Progress' },
  listLabel: { id: 'scribe.palette.listLabel', message: 'Commands' },
  noResults: { id: 'scribe.palette.noResults', message: 'No results' },
  loadingMore: { id: 'scribe.palette.loadingMore', message: 'Loading more' },
  showMore: { id: 'scribe.palette.showMore', message: 'Show more' },
  preview: { id: 'scribe.palette.preview', message: 'Preview' },
  sectionRecent: { id: 'scribe.palette.section.recent', message: 'Recent' },
  sectionPage: { id: 'scribe.palette.section.page', message: 'Page' },
  sectionGoTo: { id: 'scribe.palette.section.goTo', message: 'Go to' },
  sectionSearch: { id: 'scribe.palette.section.search', message: 'Search' },
  sectionApp: { id: 'scribe.palette.section.app', message: 'App' },
  cheatsheetLabel: { id: 'scribe.cheatsheet.label', message: 'Keyboard shortcuts' },
  cheatsheetEmpty: { id: 'scribe.cheatsheet.empty', message: 'No shortcuts on this page' },
  historyLabel: { id: 'scribe.history.label', message: 'History' },
  undo: { id: 'scribe.history.undo', message: 'Undo' },
  redo: { id: 'scribe.history.redo', message: 'Redo' },
  dismiss: { id: 'scribe.history.dismiss', message: 'Dismiss' },
  undone: { id: 'scribe.history.undone', message: 'Undone' },
  historyEmpty: { id: 'scribe.history.empty', message: 'No history' },
  refusalStaleActor: {
    id: 'scribe.history.refusal.staleActor',
    message: 'Cannot undo "{title}". {actor} changed a record after it. Undo their change first.',
  },
  refusalStale: {
    id: 'scribe.history.refusal.stale',
    message: 'Cannot undo "{title}". A record changed after it.',
  },
  refusalNotWritable: {
    id: 'scribe.history.refusal.notWritable',
    message:
      'Cannot undo "{title}" now. Somebody undid it already, or the server does not allow it.',
  },
  refusalOther: {
    id: 'scribe.history.refusal.other',
    message: 'Cannot undo "{title}": {message}',
    description: 'The message is the text of the server or of the local command.',
  },
} satisfies Record<string, Message>

/** The message of each built-in section, by section id. */
export const sectionMessages: Record<string, Message> = {
  recent: messages.sectionRecent,
  page: messages.sectionPage,
  'go-to': messages.sectionGoTo,
  search: messages.sectionSearch,
  app: messages.sectionApp,
}
