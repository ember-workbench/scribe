/**
 * The Scribe command protocol (ADR 0009). JSON:API documents over HTTP. Every command server
 * speaks it, and `@scribe-ts/conformance` checks it. `docs/protocol.md` is the same contract for
 * readers that are not TypeScript.
 *
 * This module has no runtime dependency and imports nothing from Ember.
 */

/** The JSON:API media type. Each request and each response uses it. */
export const MEDIA_TYPE = 'application/vnd.api+json'

/** The resource types of the protocol. */
export const RESOURCE_TYPES = [
  'commands',
  'command-options',
  'command-runs',
  'history-entries',
  'undos',
  'redos',
  'searches',
  'search-results',
  'search-tokens',
] as const
export type ResourceType = (typeof RESOURCE_TYPES)[number]

/** A JSON Schema object (draft 2020-12). The protocol does not narrow it. */
export type JsonSchema = { [key: string]: unknown }

export interface ResourceObject<T extends ResourceType, A> {
  type: T
  id: string
  attributes: A
  links?: { self?: string }
  meta?: Record<string, unknown>
}

/** One step of a command: the argument that it asks for. */
export interface CommandStep {
  /** The argument name. The run gets the chosen value under this key. */
  name: string
  /** The prompt of the step, for example "Choose a book". */
  title: string
  /** Where the options of the step come from. */
  source: 'server' | 'search' | 'schema'
  /** With `source: 'search'`: the index that the client searches. */
  index?: string
  /** True when the step shows the preview pane. */
  preview?: boolean
}

export interface CommandAttributes {
  /** A dotted id, for example `book.archive`. The same as the resource id. */
  title: string
  /** Extra words that the fuzzy scorer matches. */
  aliases?: string[]
  /** The section of the palette. The host can add sections. */
  section?: string
  /** Key bindings, for example `Mod+Shift+A`. `Mod` is ⌘ on macOS and Ctrl elsewhere. */
  keys?: string[]
  /** The context keys that the command needs, for example `["book"]`. */
  needs?: string[]
  /** The JSON Schema of the arguments of a run. */
  arguments: JsonSchema
  steps?: CommandStep[]
  /** True when a run writes and the log keeps it, so the user can undo it. */
  undoable: boolean
}
export type CommandResource = ResourceObject<'commands', CommandAttributes>

export interface CommandOptionAttributes {
  label: string
  /** The value that the run gets for the step. */
  value: string
  description?: string
  /** A short kind label, for example "Book". */
  kind?: string
  /** Data for the preview pane. */
  preview?: Record<string, unknown>
}
export type CommandOptionResource = ResourceObject<'command-options', CommandOptionAttributes>

export const RUN_STATUSES = ['queued', 'running', 'done', 'failed'] as const
export type RunStatus = (typeof RUN_STATUSES)[number]

export interface CommandRunAttributes {
  command: string
  arguments: Record<string, unknown>
  /** The context values of the run, for example `{ book: "12" }`. */
  context?: Record<string, string>
  status: RunStatus
  /** From 0 to 1, when the server knows it. */
  progress?: number | null
  result?: unknown
  /** The sequence number of the log row, when the run wrote. */
  seq?: number | null
  error?: ErrorObject | null
}
export type CommandRunResource = ResourceObject<'command-runs', CommandRunAttributes>

export const CHANGE_OPS = ['create', 'update', 'delete'] as const
export type ChangeOp = (typeof CHANGE_OPS)[number]

export interface Change {
  model: string
  objectId: string
  op: ChangeOp
  before: Record<string, unknown> | null
  after: Record<string, unknown> | null
  versionBefore: number | null
  versionAfter: number | null
}

export interface HistoryEntryAttributes {
  /** The highest sequence number of the log rows that the user may read. */
  seq: number
  command: string
  scope: string
  group: string | null
  actor: { id: string; name?: string } | null
  createdAt: string
  undone: boolean
  /**
   * True when an undo is possible now: the user may read each log row of the entry, and each
   * record is still at its `versionAfter`.
   */
  undoable: boolean
  /** The changes of the log rows that the user may read (docs/protocol.md). */
  changes: Change[]
}
export type HistoryEntryResource = ResourceObject<'history-entries', HistoryEntryAttributes>

export interface SearchTokenAttributes {
  /** The provider name, for example `typesense`. */
  provider: string
  index: string
  /** The scoped key or tenant token. */
  token: string
  /** ISO 8601 time. The client gets a new token before this time. */
  expiresAt: string
}
export type SearchTokenResource = ResourceObject<'search-tokens', SearchTokenAttributes>

/** A JSON:API error object. `code` is one of `ERROR_CODES`. */
export interface ErrorObject {
  status: string
  code: ErrorCode
  title: string
  detail?: string
  source?: { pointer?: string; parameter?: string; header?: string }
  meta?: Record<string, unknown>
}

export const ERROR_CODES = [
  /** The arguments do not match the JSON Schema of the command. 422. */
  'invalid-arguments',
  /** The policy hook refused the user. 403. */
  'forbidden',
  /** No such command, run or history entry. 404. */
  'not-found',
  /** A record is newer than the version in `If-Match`, or than the logged version. 409. */
  'stale',
  /** An undo or redo that the server cannot do. 409. */
  'not-writable',
  /** A header is malformed. 400. */
  'bad-header',
  /** The command failed. 500 for a synchronous run, `failed` status for a job. */
  'command-failed',
  /** The query needs a feature that the index does not have. 422. */
  'unsupported',
] as const
export type ErrorCode = (typeof ERROR_CODES)[number]

export interface StaleMeta {
  /**
   * The user who made the newer version. It is null for a write outside the log, and when the user
   * of the request may not read that log row. Then `seq` is null too.
   */
  actor: { id: string; name?: string } | null
  seq: number | null
  version: number | null
}

export interface DataDocument<D> {
  data: D
  links?: { next?: string | null; prev?: string | null; self?: string }
  meta?: Record<string, unknown>
  included?: ResourceObject<ResourceType, unknown>[]
}

export interface ErrorDocument {
  errors: ErrorObject[]
}
