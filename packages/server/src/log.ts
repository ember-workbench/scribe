// The log part of a write: the headers, the transaction with its open command, and the log row
// (ADR 0010). A run of a command and the write wrapper of the host use it.
import { readCommandHeaders, type Change, type CommandHeaders } from '@scribe-ts/protocol'
import type { ScribeServerConfig } from './config'
import { HttpError } from './errors'
import { reverterOf } from './history'
import { loggedActor } from './policy'
import type { OpenCommand } from './record'
import type { CommandStore, NewCommand, StoreTransaction } from './store'
import type { Row } from './types'

export function headersOf(request: Request): CommandHeaders {
  const headers = readCommandHeaders(name => request.headers.get(name))
  if (!headers.ok) throw new HttpError(400, headers.errors)
  return headers.value
}

/** Reverts changes of a failed write when the store cannot roll back the host writes. */
async function compensate(config: ScribeServerConfig, changes: Change[]) {
  for (const change of [...changes].reverse()) await compensateChange(config, change)
}

/** Opens a transaction and a command. `ifMatch` goes to the command. */
export async function openCommand(
  config: ScribeServerConfig,
  store: CommandStore,
  ifMatch: number | null,
) {
  const tx = await store.open()
  const command: OpenCommand = { changes: [], client: tx.client, ifMatch }
  const fail = async () => {
    await tx.rollback()
    if (!store.transactional) await compensate(config, command.changes ?? [])
  }
  return { tx, command, fail }
}

/** Writes the log row. Gives its sequence number, or null when nothing was recorded. */
export async function append(
  tx: StoreTransaction,
  changes: Change[],
  entry: Omit<NewCommand, 'changes'>,
): Promise<number | null> {
  if (changes.length === 0) return null
  return tx.append({ ...entry, actor: loggedActor(entry.actor), changes })
}

/** Reverts one change of a failed write. */
async function compensateChange(config: ScribeServerConfig, change: Change) {
  const rows = reverterOf(config, change.model)
  if (change.op === 'create') await rows.remove(change.objectId)
  else if (change.op === 'delete') await rows.put(change.before as Row)
  else {
    const current = (await rows.find(change.objectId)) as Row
    await rows.put({ ...current, ...change.before, version: change.versionBefore ?? 0 })
  }
}
