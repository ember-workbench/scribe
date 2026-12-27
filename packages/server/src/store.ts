import type { Change } from '@scribe-ts/protocol'
import { userId } from './policy'
import type { Actor, GroupState, LoggedCommand, Replay } from './types'

/** A logged command before it has a sequence number. */
export type NewCommand = Omit<LoggedCommand, 'seq' | 'createdAt'> & { clientId: string | null }

/**
 * One open transaction of the store (ADR 0010: open, record, commit, revert). The host writes
 * its own rows with `client`, so the log row and the host rows commit together.
 */
export interface StoreTransaction {
  /** The database client of the transaction, or null for the memory store. */
  readonly client: unknown
  /** Writes one log row and its change rows. Gives the sequence number in the scope. */
  append(command: NewCommand): Promise<number>
  /**
   * Keeps the answer of a write for a retry with the same client id. It throws when another
   * request already kept one, so the server rolls back this write.
   */
  saveReplay(actor: string, clientId: string, replay: Replay): Promise<void>
  setGroupState(key: string, state: GroupState): Promise<void>
  commit(): Promise<void>
  rollback(): Promise<void>
}

/** The command log. `memoryStore()` and `postgresStore()` implement it. */
export interface CommandStore {
  /** True when `rollback()` also rolls back the writes of the host. */
  readonly transactional: boolean
  open(): Promise<StoreTransaction>
  replay(actor: string, clientId: string): Promise<Replay | null>
  /**
   * The keys of one page of history entries of a scope, newest first. With `actor`, only the log
   * rows of the user with this id count, for the pages and for the order.
   */
  historyPage(
    scope: string,
    offset: number,
    size: number,
    actor?: string,
  ): Promise<{ keys: string[]; more: boolean }>
  /** The commands of one history entry, oldest first. */
  members(key: string): Promise<LoggedCommand[]>
  groupState(key: string): Promise<GroupState>
  /**
   * The user, the sequence number and the scope of the last logged write of a record. With no
   * scope, only the user of that write gets its details.
   */
  lastWrite(
    model: string,
    objectId: string,
  ): Promise<{ actor: Actor | null; seq: number; scope?: string } | null>
}

/** The key of a history entry: the group, or `<scope>/<seq>` for a command without a group. */
export const entryKey = (command: { group: string | null; scope: string; seq: number }) =>
  command.group ?? `${command.scope}/${command.seq}`

/** Two requests with one client id ran at the same time, and the other one was first. */
export const replayExists = () => new Error('A request with this client id already has an answer.')

const fresh = (): GroupState => ({ undone: false, undoVersions: {} })

/**
 * The command log in memory. It is for tests, demos and one-process hosts: the log is lost
 * when the process stops. Its `rollback()` does not roll back the writes of the host, so the
 * server reverts the recorded changes through the reverters. It opens one transaction at a
 * time: a write waits until the write before it commits or rolls back.
 */
export function memoryStore(): CommandStore & { clear(): void } {
  let log: LoggedCommand[] = []
  const seqs = new Map<string, number>()
  const groups = new Map<string, GroupState>()
  const replays = new Map<string, Replay>()
  let tail: Promise<void> = Promise.resolve()

  return {
    transactional: false,
    clear() {
      log = []
      seqs.clear()
      groups.clear()
      replays.clear()
    },
    async open() {
      // One transaction at a time, as the row lock of the Postgres store does. Else two writes
      // in flight read the same last seq.
      const previous = tail
      let release = () => {}
      tail = new Promise<void>(resolve => (release = resolve))
      await previous
      const pending: (() => void)[] = []
      return {
        client: null,
        async append(command) {
          // The sequence number is taken now, so it is gapless only if the write commits.
          const seq = (seqs.get(command.scope) ?? 0) + 1
          const row: LoggedCommand = { ...command, seq, createdAt: new Date().toISOString() }
          pending.push(() => {
            seqs.set(command.scope, seq)
            log.push(row)
          })
          return seq
        },
        async saveReplay(actor, clientId, replay) {
          if (replays.has(`${actor}:${clientId}`)) throw replayExists()
          pending.push(() => replays.set(`${actor}:${clientId}`, replay))
        },
        async setGroupState(key, state) {
          pending.push(() => groups.set(key, structuredClone(state)))
        },
        async commit() {
          for (const apply of pending) apply()
          release()
        },
        async rollback() {
          pending.length = 0
          release()
        },
      }
    },
    async replay(actor, clientId) {
      return replays.get(`${actor}:${clientId}`) ?? null
    },
    async historyPage(scope, offset, size, actor) {
      const counts = (command: LoggedCommand) =>
        command.scope === scope && (actor === undefined || userId(command.actor) === actor)
      const latest = new Map<string, number>()
      for (const command of log) if (counts(command)) latest.set(entryKey(command), command.seq)
      const keys = [...latest.entries()].sort((a, b) => b[1] - a[1]).map(([key]) => key)
      return { keys: keys.slice(offset, offset + size), more: offset + size < keys.length }
    },
    async members(key) {
      return structuredClone(log.filter(command => entryKey(command) === key))
    },
    async groupState(key) {
      return structuredClone(groups.get(key) ?? fresh())
    },
    async lastWrite(model, objectId) {
      for (let i = log.length - 1; i >= 0; i--) {
        const command = log[i] as LoggedCommand
        if (command.changes.some((c: Change) => c.model === model && c.objectId === objectId))
          return { actor: command.actor, seq: command.seq, scope: command.scope }
      }
      return null
    },
  }
}
