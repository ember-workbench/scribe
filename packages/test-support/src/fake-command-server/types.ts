import type {
  CommandOptionAttributes,
  CommandStep,
  JsonSchema,
  RunStatus,
} from '@scribe-ts/protocol'
import type { Filter, SearchProvider } from '@scribe-ts/core'
import type { FakeStore } from './store'

/** What a command gets when it runs. */
export interface RunContext {
  args: Record<string, unknown>
  context: Record<string, string>
  user: string
  /** The version of `If-Match`, or null for no check. */
  ifMatch: number | null
  store: FakeStore
}

/** One answer of a job, in order: each GET of the run gives the next one. */
export interface JobStep {
  status: Exclude<RunStatus, 'queued'>
  progress?: number
  result?: unknown
}

/** The return value of a command: a result, or a job (the run answers 202). */
export type RunOutcome = { result?: unknown } | { job: JobStep[] }

export interface FakeCommand {
  id: string
  title: string
  section?: string
  aliases?: string[]
  keys?: string[]
  needs?: string[]
  arguments?: JsonSchema
  steps?: CommandStep[]
  undoable?: boolean
  /** The policy hook. Only `true` permits. With no hook, every user may run the command. */
  allowed?(user: string, context: Record<string, string>): boolean
  /** All options of a step for the typed text. The server cuts them into pages. */
  options?(step: string, q: string, store: FakeStore): CommandOptionAttributes[]
  run?(context: RunContext): RunOutcome | void
}

export interface FakeServerConfig {
  commands: FakeCommand[]
  /** Fills the store. It runs at the start and on `POST /test/reset`. */
  seed?(store: FakeStore): void
  /** The scope of a logged write that has no `X-Command` scope. */
  scopeOf?(command: FakeCommand, context: Record<string, string>): string | null
  /**
   * The policy hook of the history (ADR 0019): true when the user may read the log rows of all
   * users in the scope. The default is false: a user reads only the own log rows.
   */
  readsAllHistory?(user: string, scope: string): boolean
  /** The mount path of the routes. The default is `/scribe`. */
  mount?: string
  /** True: the server has `POST /test/reset` and reads `X-Test-User`. */
  testRoutes?: boolean
  /** The user of a request without `X-Test-User`. The default is `ada`. */
  defaultUser?: string
  /** The indexes of `POST /search-results`, by name. */
  search?: Record<string, FakeSearchIndex>
  /** The token minting of `POST /search-tokens`. */
  tokens?: FakeTokenConfig
}

/** One index of the search endpoint (`POST /search-results`). */
export interface FakeSearchIndex {
  provider: SearchProvider
  /** The fields of the index. The server refuses a query on another field. */
  schema: {
    searchable: readonly string[]
    facets?: readonly string[]
    sortable?: readonly string[]
    vector?: string
  }
  /** The policy hook. Only `true` permits. With no hook, every user may search. */
  allowed?(user: string): boolean
  /** A filter for the user. The server joins it to the query filter with `and`. */
  filter?(user: string): Filter | null
}

/** The providers that `POST /search-tokens` mints for (ADR 0002). */
export type TokenProvider = 'typesense' | 'meilisearch' | 'algolia'

export interface FakeTokenConfig {
  /** The search key of each provider. Meilisearch also needs the uid of the key. */
  keys: Partial<{
    typesense: string
    meilisearch: { key: string; uid: string }
    algolia: string
  }>
  /** The indexes that a token can be for. */
  indexes: string[]
  /** The policy filter of the user. Only `eq` filters, joined with `and`. */
  filter(user: string): Filter
  /** The policy hook. Only `true` permits. With no hook, every user gets a token. */
  allowed?(user: string, provider: TokenProvider, index: string): boolean
  /** The life of a token, in seconds. The default is 3600. */
  ttl?: number
}
