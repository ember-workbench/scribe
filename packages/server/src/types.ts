import type { Change } from '@scribe-ts/protocol'

/** The user of a request. The host gives it. Scribe ships no auth (ADR 0012). */
export interface Actor {
  id: string
  name?: string
}

/** A logged record. Each save of the host moves `version` up by one (ADR 0010). */
export type Row = { id: string; version: number; [field: string]: unknown }

/**
 * Writes one model for undo and redo, through the code of the host (ADR 0010). The server
 * chooses each new version. The reverter only reads and writes rows.
 */
export interface Reverter {
  /** The record now, or null when it does not exist. */
  find(id: string): Promise<Row | null> | Row | null
  /** Writes the row: an insert when it does not exist, else an update. */
  put(row: Row): Promise<void> | void
  remove(id: string): Promise<void> | void
}

/** One logged command: one row of the log, with its change rows. */
export interface LoggedCommand {
  seq: number
  command: string
  scope: string
  group: string | null
  actor: Actor | null
  /** The `X-Command-Client-Id` of the write. A store can leave it out. */
  clientId?: string | null
  createdAt: string
  changes: Change[]
}

/** The state of one history entry (a group, or one command without a group). */
export interface GroupState {
  undone: boolean
  /** The versions that the last undo wrote, for the check of a redo. Key: `model:id`. */
  undoVersions: Record<string, number | null>
}

/** The first answer of a write, for a retry with the same client id. */
export interface Replay {
  status: number
  body: string
  contentType: string | null
  seq: number | null
}
