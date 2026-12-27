import type { Change } from '@scribe-ts/protocol'

/** A row of the fake store. `id` and `version` are kept by the store. */
export type Row = { id: string; version: number; [field: string]: unknown }

/** The user and log position of the last logged write of a record, for a 409 `stale` answer. */
export interface LastWrite {
  actor: string
  seq: number
  /** The scope of the log row. */
  scope: string
}

export class StaleError extends Error {
  /** `scope` is the scope of the log row that `meta` names. */
  constructor(
    readonly meta: { actor: { id: string } | null; seq: number | null; version: number | null },
    readonly scope: string | null = null,
  ) {
    super('stale')
  }
}

/** The error of a record at `version`. `last` is its last logged write. */
export const staleError = (last: LastWrite | undefined, version: number | null) =>
  new StaleError(
    { actor: last ? { id: last.actor } : null, seq: last?.seq ?? null, version },
    last?.scope ?? null,
  )

/**
 * The tables of the fake server. Each write moves `version` up by one and records a change in
 * the open command, as the `record()` call of a real server does (ADR 0010).
 */
export class FakeStore {
  private tables = new Map<string, Map<string, Row>>()
  /** The changes of the open command, or null when no command is open. */
  recording: Change[] | null = null
  readonly lastWrites = new Map<string, LastWrite>()

  /** The rows of a model, ordered by id (numbers first, in number order). */
  all(model: string): Row[] {
    return [...this.table(model).values()].sort((a, b) =>
      a.id.localeCompare(b.id, 'en', { numeric: true }),
    )
  }

  get(model: string, id: string): Row | undefined {
    const row = this.table(model).get(id)
    return row ? { ...row } : undefined
  }

  /** The next free number id of a model. */
  nextId(model: string): string {
    const ids = [...this.table(model).keys()].map(Number).filter(Number.isFinite)
    return String(ids.length === 0 ? 1 : Math.max(...ids) + 1)
  }

  create(model: string, fields: Record<string, unknown> & { id: string }): Row {
    const row: Row = { ...fields, id: fields.id, version: 1 }
    this.table(model).set(row.id, row)
    this.record({
      model,
      objectId: row.id,
      op: 'create',
      before: null,
      after: { ...row },
      versionBefore: null,
      versionAfter: 1,
    })
    return { ...row }
  }

  /** Changes fields. With `ifMatch`, a row at another version gives a `StaleError`. */
  update(
    model: string,
    id: string,
    patch: Record<string, unknown>,
    ifMatch: number | null = null,
  ): Row {
    const row = this.require(model, id)
    if (ifMatch !== null && row.version !== ifMatch) throw this.stale(model, row)
    const before: Record<string, unknown> = {}
    const after: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(patch)) {
      if (row[key] === value) continue
      before[key] = row[key]
      after[key] = value
    }
    const next: Row = { ...row, ...patch, id, version: row.version + 1 }
    this.table(model).set(id, next)
    this.record({
      model,
      objectId: id,
      op: 'update',
      before,
      after,
      versionBefore: row.version,
      versionAfter: next.version,
    })
    return { ...next }
  }

  delete(model: string, id: string, ifMatch: number | null = null): void {
    const row = this.require(model, id)
    if (ifMatch !== null && row.version !== ifMatch) throw this.stale(model, row)
    this.table(model).delete(id)
    this.record({
      model,
      objectId: id,
      op: 'delete',
      before: { ...row },
      after: null,
      versionBefore: row.version,
      versionAfter: null,
    })
  }

  /** Puts a row back as it was, with a new version. Used by undo and redo. */
  put(model: string, row: Row): void {
    this.table(model).set(row.id, { ...row })
  }

  remove(model: string, id: string): void {
    this.table(model).delete(id)
  }

  clear(): void {
    this.tables.clear()
    this.lastWrites.clear()
    this.recording = null
  }

  key(model: string, id: string): string {
    return `${model}:${id}`
  }

  private stale(model: string, row: Row): StaleError {
    const last = this.lastWrites.get(this.key(model, row.id))
    return staleError(last, row.version)
  }

  private require(model: string, id: string): Row {
    const row = this.table(model).get(id)
    if (!row) throw new Error(`No ${model} ${id}`)
    return row
  }

  private record(change: Change): void {
    this.recording?.push(change)
  }

  private table(model: string): Map<string, Row> {
    let table = this.tables.get(model)
    if (!table) this.tables.set(model, (table = new Map()))
    return table
  }
}
