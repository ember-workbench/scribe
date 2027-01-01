import { tracked } from '@glimmer/tracking'
import { CommandError, type CommandsClient } from '@scribe-ts/commands-client'

/** A local part: the command gave `undo()`. */
export interface LocalPart {
  undo(): unknown
  redo?(): unknown
}

/** A server part: the log of the server has it (ADR 0010). */
export interface ServerPart {
  scope: string
  group: string | null
  seq: number | null
}

export interface UndoInput {
  title: string
  /** The group of the user action. Parts with the same group are one entry. */
  group: string
  local?: LocalPart
  server?: ServerPart
}

type Part = { local: LocalPart } | { server: ServerPart }

export interface UndoEntry {
  id: string
  title: string
  group: string
  parts: Part[]
  undone: boolean
}

/** Why an undo or a redo did not happen. The history panel shows it. */
export interface Refusal {
  /** `stale`: a record changed after the entry. `not-writable`: the server cannot do it now. */
  reason: 'stale' | 'not-writable' | 'failed'
  title: string
  message: string
  /** For `stale`: the id of the user who changed the record, or null. */
  actor: string | null
  version: number | null
}

/**
 * The client undo stack (ADR 0010): local undos and server history entries in one order,
 * newest first. A refusal of the server or a failed local undo keeps the entry and sets
 * `refusal`.
 */
export class UndoStack {
  @tracked entries: UndoEntry[] = []
  @tracked refusal: Refusal | null = null
  @tracked busy = false
  private readonly client: CommandsClient | undefined
  private count = 0

  constructor({ client }: { client?: CommandsClient } = {}) {
    this.client = client
  }

  get canUndo(): boolean {
    return this.entries.some(entry => !entry.undone)
  }

  get canRedo(): boolean {
    return this.entries.some(entry => entry.undone)
  }

  push(input: UndoInput): void {
    const part = partOf(input)
    if (!part) return
    // A new action drops the entries that the user undid: they cannot be redone now.
    const kept = this.entries.filter(entry => !entry.undone)
    const [top, ...older] = kept
    if (top?.group === input.group) this.entries = [withPart(top, part), ...older]
    else this.entries = [this.newEntry(input, part), ...kept]
  }

  private newEntry({ title, group }: UndoInput, part: Part): UndoEntry {
    return { id: `u${++this.count}`, title, group, parts: [part], undone: false }
  }

  /** Undoes the newest entry that is not undone, or the given entry. */
  async undo(entry = this.entries.find(e => !e.undone)): Promise<boolean> {
    if (!entry || entry.undone) return false
    return this.apply(entry, true)
  }

  /** Redoes the oldest undone entry above the done ones, or the given entry. */
  async redo(entry = this.entries.filter(e => e.undone).at(-1)): Promise<boolean> {
    if (!entry?.undone) return false
    return this.apply(entry, false)
  }

  dismiss(): void {
    this.refusal = null
  }

  private async apply(entry: UndoEntry, undo: boolean): Promise<boolean> {
    this.refusal = null
    this.busy = true
    try {
      const parts = undo ? [...entry.parts].reverse() : entry.parts
      for (const part of parts) {
        if ('local' in part) await (undo ? part.local.undo() : part.local.redo?.())
        else await this.server(part.server, undo)
      }
      this.entries = this.entries.map(e => (e === entry ? { ...e, undone: undo } : e))
      return true
    } catch (caught) {
      this.refusal = refusalOf(entry.title, caught)
      return false
    } finally {
      this.busy = false
    }
  }

  private async server(part: ServerPart, undo: boolean): Promise<void> {
    if (!this.client) throw new Error('The undo stack has no command client.')
    const found = await this.client.findEntry(part.scope, part)
    if (!found)
      throw new CommandError(404, [
        { status: '404', code: 'not-found', title: 'The history entry does not exist' },
      ])
    await (undo ? this.client.undo(found.id) : this.client.redo(found.id))
  }
}

function partOf({ local, server }: UndoInput): Part | null {
  if (local) return { local }
  return server ? { server } : null
}

/** The entry with one more part. One server part is enough: the server undoes a whole group. */
function withPart(entry: UndoEntry, part: Part): UndoEntry {
  const known = 'server' in part && entry.parts.some(p => 'server' in p)
  return { ...entry, parts: known ? entry.parts : [...entry.parts, part] }
}

function refusalOf(title: string, caught: unknown): Refusal {
  if (caught instanceof CommandError && (caught.code === 'stale' || caught.code === 'not-writable'))
    return {
      reason: caught.code,
      title,
      message: caught.message,
      actor: caught.stale?.actor?.id ?? null,
      version: caught.stale?.version ?? null,
    }
  const message = caught instanceof Error ? caught.message : String(caught)
  return { reason: 'failed', title, message, actor: null, version: null }
}
