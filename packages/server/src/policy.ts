// The user of a run, the log rows that a user may read (ADR 0019), and the policy hook of an undo
// and a redo (ADR 0012).
import { allowed } from './catalog'
import type { ScribeServerConfig } from './config'
import { forbidden } from './errors'
import { attributesOf, parseJson, recordOf } from './http'
import type { CommandStore } from './store'
import type { Actor, LoggedCommand } from './types'

type Context = Record<string, string>

/** A value for a JSON text that does not depend on the order of the keys. A bigint is text. */
function jsonValue(_key: string, value: unknown): unknown {
  if (typeof value === 'bigint') return String(value)
  const fields = Object.entries(recordOf(value))
  if (fields.length === 0) return value
  return Object.fromEntries(fields.sort(([a], [b]) => (a < b ? -1 : 1)))
}

/**
 * The text of an id. An object with no text of its own, such as `{ org, user }`, and a list give
 * their JSON text. When that text is empty too, two users can have the same one, so this throws.
 */
function textOf(id: unknown): string {
  if (typeof id !== 'object' || id === null) return String(id)
  const own = !Array.isArray(id) && 'toString' in id ? String(id) : ''
  if (own && !own.startsWith('[object ')) return own
  const text = JSON.stringify(id, jsonValue)
  if (text === '{}' || text === '[]') throw new Error('The id of the user has no text form.')
  return text
}

/**
 * The id that a run, a log row and a kept reply have for a user. It is text, as in the other
 * servers, because a host with no type check can give a number or an object as the id. Requests
 * with no user have the id null.
 */
export const userId = (user: Actor | null): string | null =>
  user?.id == null ? null : textOf(user.id)

/** The user part of the key of a kept reply. Requests with no user have an empty text. */
export const replyUser = (user: Actor | null): string => userId(user) ?? ''

/**
 * The user as the log keeps it, with the id as text. A plain object with an id of text stays as
 * it is. Any other user becomes its JSON form with the id, because the JSON of a class instance
 * can have no `id`: a getter of the class is not in it, and `toJSON` can leave a field out.
 */
export function loggedActor(user: Actor | null): Actor | null {
  const id = userId(user)
  if (!user || id === null) return user
  const plain = Object.getPrototypeOf(user) === Object.prototype && !('toJSON' in user)
  if (user.id === id && plain) return user
  return { ...recordOf(parseJson(JSON.stringify(user, jsonValue))), id }
}

/** The user and the scope of a log row. A store of a host can leave out the scope. */
type LogRow = Pick<LoggedCommand, 'actor'> & { scope?: string }

/** What one user may read of the log, for one request. */
export interface HistoryReader {
  /** The id of the user, or null when the request has no user. */
  readonly own: string | null
  /** True when the user may read the log rows of all users in the scope. */
  readsAll(scope: string): Promise<boolean>
  /** True when the user may read the log row: an own one, or one in a scope that the app permits. */
  reads(row: LogRow): Promise<boolean>
  /** The log rows of a history entry that the user may read. */
  readable(members: LoggedCommand[]): Promise<LoggedCommand[]>
}

/**
 * The reader of the log for a user (ADR 0019). It asks the hook one time for each scope. Only the
 * answer `true` permits the rows of other users. A request with no user has no own rows.
 */
export function historyReader(config: ScribeServerConfig, user: Actor | null): HistoryReader {
  const own = userId(user) || null
  const answers = new Map<string, boolean>()

  async function readsAll(scope: string) {
    const known = answers.get(scope)
    if (known !== undefined) return known
    const answer = (await config.readsAllHistory?.(user, scope)) === true
    answers.set(scope, answer)
    return answer
  }

  async function reads(row: LogRow) {
    if (own !== null && userId(row.actor) === own) return true
    return row.scope !== undefined && readsAll(row.scope)
  }

  async function readable(members: LoggedCommand[]) {
    const rows: LoggedCommand[] = []
    for (const member of members) if (await reads(member)) rows.push(member)
    return rows
  }

  return { own, readsAll, reads, readable }
}

/**
 * The context of the run that wrote a log row. The log does not keep it, so it comes from the
 * answer that the store keeps for a retry. A write of a host route has no context.
 */
async function contextOf(store: CommandStore, member: LoggedCommand): Promise<Context> {
  if (!member.clientId) return {}
  const replay = await store.replay(replyUser(member.actor), member.clientId)
  const run = attributesOf(parseJson(replay?.body ?? ''))
  return run['command'] === member.command ? (recordOf(run['context']) as Context) : {}
}

/**
 * Checks that the user may read each log row of a history entry, because the answer of an undo and
 * a redo has all of them. Then it checks the policy hook of each command. A refusal gives 403.
 *
 * For a run of another user, the hook gets the context of that run. For an own run, it gets an
 * empty context, as in the catalog: the run already had this check, and the record can be gone
 * now, for example after a delete. A command that is only in the palette has no hook here.
 */
export async function assertAllowed(
  config: ScribeServerConfig,
  user: Actor | null,
  members: LoggedCommand[],
): Promise<void> {
  const readable = await historyReader(config, user).readable(members)
  if (readable.length < members.length) throw forbidden()
  for (const member of members) {
    const command = config.commands.get(member.command)
    if (!command) continue
    const own = userId(user) === userId(member.actor)
    const context = own ? {} : await contextOf(config.store, member)
    if (!(await allowed(config.commands.create(command), user, context))) throw forbidden()
  }
}
