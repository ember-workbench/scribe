import { AsyncLocalStorage } from 'node:async_hooks'
import type { Change } from '@scribe-ts/protocol'
import type { Row } from './types'

/** The command that is open now: the write wrapper or a run opened it. */
export interface OpenCommand {
  /** The changes that `record()` collects, or null when the server writes without a log (undo). */
  changes: Change[] | null
  /** The database client of the transaction (`StoreTransaction.client`). */
  client: unknown
  /** The version of `If-Match`, or null for no check. */
  ifMatch: number | null
}

const storage = new AsyncLocalStorage<OpenCommand>()

/** Runs `fn` with `command` open. `record()` and `currentCommand()` in `fn` see it. */
export function withCommand<T>(command: OpenCommand, fn: () => T): T {
  return storage.run(command, fn)
}

/** The open command, or undefined outside a command (a job, a console task). */
export function currentCommand(): OpenCommand | undefined {
  return storage.getStore()
}

/** The fields that differ between two versions of a row, as before and after. */
function changedFields(before: Row, after: Row) {
  const was: Record<string, unknown> = {}
  const now: Record<string, unknown> = {}
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (key === 'id' || key === 'version') continue
    if (JSON.stringify(before[key]) === JSON.stringify(after[key])) continue
    was[key] = before[key] ?? null
    now[key] = after[key] ?? null
  }
  return { was, now }
}

/** The change of an update: only the fields that differ. */
function updateChange(model: string, before: Row, after: Row): Change {
  const { was, now } = changedFields(before, after)
  return {
    model,
    objectId: after.id,
    op: 'update',
    before: was,
    after: now,
    versionBefore: before.version,
    versionAfter: after.version,
  }
}

/** The change of a create or a delete: the whole row. */
function wholeChange(model: string, before: Row | null, after: Row | null): Change {
  const row = (after ?? before) as Row
  return {
    model,
    objectId: row.id,
    op: before ? 'delete' : 'create',
    before: before ? { ...before } : null,
    after: after ? { ...after } : null,
    versionBefore: before?.version ?? null,
    versionAfter: after?.version ?? null,
  }
}

/**
 * Records one write of the host in the open command (ADR 0010). Call it next to each write:
 * `before` is null for a create, `after` is null for a delete. An update keeps only the
 * changed fields. With no open command, it does nothing.
 */
export function record(model: string, before: Row | null, after: Row | null): void {
  const changes = storage.getStore()?.changes
  if (!changes) return
  const row = after ?? before
  if (!row) throw new TypeError('record(): before and after are both null.')
  changes.push(
    before && after ? updateChange(model, before, after) : wholeChange(model, before, after),
  )
}
