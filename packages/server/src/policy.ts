// The user of a run, and the policy hook of an undo and a redo (ADR 0012).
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
 * Checks the policy hook of each command of a history entry. A refusal gives 403.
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
  for (const member of members) {
    const command = config.commands.get(member.command)
    if (!command) continue
    const own = userId(user) === userId(member.actor)
    const context = own ? {} : await contextOf(config.store, member)
    if (!(await allowed(config.commands.create(command), user, context))) throw forbidden()
  }
}
