import type { Filter, SearchProvider } from '@scribe-ts/core'
import type { CommandClass, CommandRegistry } from './command'
import type { CommandStore } from './store'
import type { TokenConfig } from './tokens'
import type { Actor, Replay, Reverter } from './types'

/**
 * How the server runs a job (ADR 0013). `background`: at once, in this process. `poll`: one
 * step for each GET of the run. Use `poll` where work after the answer can stop, for example
 * in a serverless function.
 */
export type JobMode = 'background' | 'poll'

/** One index of the search endpoint (`POST /search-results`). */
export interface SearchIndexConfig {
  provider: SearchProvider
  /** The name of the index in the provider. The default is the name of the endpoint index. */
  index?: string
  /** The fields of the index. The server refuses a query on another field. */
  schema: {
    searchable: readonly string[]
    facets?: readonly string[]
    sortable?: readonly string[]
    vector?: string
  }
  /** The policy hook: an empty answer, such as false, gives 403. With no hook, every user may. */
  allowed?(user: Actor | null): boolean | Promise<boolean>
  /**
   * A filter for the user. The server joins it to the query filter with `and`. `null` is no filter,
   * so the user gets all documents. `undefined` is an error.
   */
  filter?(user: Actor | null): Filter | null | Promise<Filter | null>
}

export interface ScribeServerConfig {
  /** The command classes (ADR 0018). The server makes a new instance for each call. */
  commands: CommandRegistry
  store: CommandStore
  /** The user of a request. The host gives it (ADR 0012). */
  user(request: Request): Actor | null | Promise<Actor | null>
  /** The reverter of each logged model, for undo and redo. */
  reverters?: Record<string, Reverter>
  /**
   * The policy hook of the history (ADR 0019): true when the user may read the log rows of all
   * users in the scope. With another answer, or with no hook, a user reads only the own log rows,
   * and can undo and redo only the own entries.
   */
  readsAllHistory?(user: Actor | null, scope: string): boolean | Promise<boolean>
  /** The scope of a logged run without an `X-Command` scope. */
  scope?(command: CommandClass, context: Record<string, string>): string | null
  /** The mount path of the routes. The default is `/scribe`. */
  mount?: string
  /** The default is `background`. */
  jobs?: JobMode
  search?: Record<string, SearchIndexConfig>
  tokens?: TokenConfig
}

/** A write of the host that the write wrapper opened (ADR 0010). */
export interface PendingWrite {
  /** The first answer of a retry. The host sends it and does not run the write again. */
  readonly replay: Replay | null
  /** Runs the write of the host with the command open, so `record()` sees it. */
  run<T>(fn: () => T): T
  /**
   * Ends the write. A status of 400 or more rolls it back. Else it writes the log row and
   * commits. Gives the sequence number, or null when nothing was logged.
   */
  finish(status: number, body: string, contentType: string | null): Promise<number | null>
}

export interface ScribeServer {
  readonly config: ScribeServerConfig
  /** Serves the Scribe routes below the mount path. */
  fetch(request: Request): Promise<Response>
  /** Opens a logged write of the host from the request headers. Throws an `HttpError` (400). */
  open(request: Request): Promise<PendingWrite>
  /** The write wrapper for a host route on the Web `Request` and `Response`. */
  logged(request: Request, handler: () => Response | Promise<Response>): Promise<Response>
  /**
   * The JSON:API error answer of an error. A `StaleError` gives 409 with its meta. The meta names
   * the last writer only when the user of `request` may read that log row (ADR 0019).
   */
  toResponse(caught: unknown, request?: Request): Promise<Response>
}
