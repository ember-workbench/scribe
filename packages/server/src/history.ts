// The history of a scope, and undo and redo (ADR 0010).
import type { Change, HistoryEntryAttributes } from '@scribe-ts/protocol'
import type { ScribeServerConfig } from './config'
import { HttpError, errorObject, notFound } from './errors'
import { attributesOf, json, pageSize, pageStart, readJson } from './http'
import { assertAllowed } from './policy'
import { withCommand } from './record'
import type { CommandStore } from './store'
import type { Actor, GroupState, LoggedCommand, Reverter, Row } from './types'

export const reverterOf = (config: ScribeServerConfig, model: string): Reverter => {
  const found = config.reverters?.[model]
  if (!found) throw new Error(`No reverter for the model ${model}`)
  return found
}

const key = (change: Change) => `${change.model}:${change.objectId}`

/** The 409 error of a record that changed. It names the last writer. */
export async function staleError(
  store: CommandStore,
  model: string,
  objectId: string,
  version: number | null,
) {
  const last = await store.lastWrite(model, objectId)
  return new HttpError(409, [
    errorObject(409, 'stale', 'The record changed', {
      meta: { actor: last?.actor ?? null, seq: last?.seq ?? null, version },
    }),
  ])
}

/** The 409 error of an undo of an undone entry, or of a redo of an entry that is not undone. */
const notWritable = (undo: boolean) =>
  new HttpError(409, [
    errorObject(
      409,
      'not-writable',
      undo ? 'The entry is already undone' : 'The entry is not undone',
    ),
  ])

/** The handlers of the history, undo and redo routes. `mount` is the path of the next link. */
export function historyRoutes(config: ScribeServerConfig, mount: string) {
  const store = config.store

  /** The record of a change that is not at its logged version now, or undefined. */
  async function moved(changes: Change[], expected: (change: Change) => number | null) {
    const latest = new Map<string, Change>()
    for (const change of changes) latest.set(key(change), change)
    for (const change of latest.values()) {
      const row = await reverterOf(config, change.model).find(change.objectId)
      if ((row?.version ?? null) !== expected(change)) return { change, row }
    }
    return undefined
  }

  const loggedVersion = (change: Change) => (change.op === 'delete' ? null : change.versionAfter)

  async function entry(entryKeyValue: string, members: LoggedCommand[], state?: GroupState) {
    const last = members[members.length - 1] as LoggedCommand
    const current = state ?? (await store.groupState(entryKeyValue))
    const changes = members.flatMap(member => member.changes)
    const attributes: HistoryEntryAttributes = {
      seq: last.seq,
      command: last.command,
      scope: last.scope,
      group: last.group,
      actor: last.actor,
      createdAt: last.createdAt,
      undone: current.undone,
      undoable: current.undone ? false : !(await moved(changes, loggedVersion)),
      changes,
    }
    return { type: 'history-entries' as const, id: entryKeyValue, attributes }
  }

  async function history(q: URLSearchParams) {
    const scope = q.get('filter[scope]')
    if (!scope)
      throw new HttpError(422, [
        errorObject(422, 'invalid-arguments', 'filter[scope] is required', {
          source: { parameter: 'filter[scope]' },
        }),
      ])
    const start = pageStart(q)
    const { keys, more } = await store.historyPage(scope, start, pageSize(q))
    const data = []
    for (const k of keys) data.push(await entry(k, await store.members(k)))
    let next: string | null = null
    if (more) {
      const params = new URLSearchParams({ 'filter[scope]': scope })
      params.set('page[size]', String(pageSize(q)))
      params.set('page[cursor]', String(start + pageSize(q)))
      next = `${mount}/history-entries?${params}`
    }
    return json(200, { data, links: { next } })
  }

  /** Throws when a record is not at the version that the undo or the redo expects. */
  async function assertCurrent(changes: Change[], expected: (change: Change) => number | null) {
    const refused = await moved(changes, expected)
    if (!refused) return
    const { change, row } = refused
    throw await staleError(store, change.model, change.objectId, row?.version ?? null)
  }

  async function undoOrRedo(user: Actor | null, request: Request, undo: boolean) {
    const target = String(attributesOf(await readJson(request))['entry'] ?? '')
    const members = await store.members(target)
    if (members.length === 0) throw notFound(`History entry ${target}`)
    await assertAllowed(config, user, members)
    const state = await store.groupState(target)
    if (state.undone === undo) throw notWritable(undo)
    const changes = members.flatMap(member => member.changes)
    await assertCurrent(
      changes,
      undo ? loggedVersion : change => state.undoVersions[key(change)] ?? null,
    )
    const next: GroupState = { undone: undo, undoVersions: undo ? {} : state.undoVersions }
    await applyGroup(target, changes, next)
    return json(201, { data: await entry(target, members, next) })
  }

  /** Reverts (undo) or reapplies (redo) the changes of a group in one transaction. */
  async function applyGroup(target: string, changes: Change[], next: GroupState) {
    const undo = next.undone
    const tx = await store.open()
    try {
      await withCommand({ changes: null, client: tx.client, ifMatch: null }, async () => {
        for (const change of undo ? [...changes].reverse() : changes) {
          const version = await (undo ? revert(change) : reapply(change))
          if (undo) next.undoVersions[key(change)] = version
        }
      })
      await tx.setGroupState(target, next)
      await tx.commit()
    } catch (caught) {
      await tx.rollback()
      throw caught
    }
  }

  /** Reverts one change. Gives the version that the record has after it. */
  async function revert(change: Change): Promise<number | null> {
    const rows = reverterOf(config, change.model)
    if (change.op === 'create') {
      await rows.remove(change.objectId)
      return null
    }
    const current = await rows.find(change.objectId)
    const base = change.op === 'delete' ? (change.before as Row) : (current as Row)
    const version = (change.op === 'delete' ? (change.versionBefore ?? 0) : base.version) + 1
    await rows.put({ ...base, ...(change.op === 'update' ? change.before : {}), version })
    return version
  }

  async function reapply(change: Change): Promise<number | null> {
    const rows = reverterOf(config, change.model)
    const current = await rows.find(change.objectId)
    if (change.op === 'delete') {
      await rows.remove(change.objectId)
      return null
    }
    const base = change.op === 'create' ? (change.after as Row) : (current as Row)
    const version = (current?.version ?? 0) + 1
    await rows.put({ ...base, ...(change.op === 'update' ? change.after : {}), version })
    return version
  }

  return { history, undoOrRedo }
}
