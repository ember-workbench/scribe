// The user of a run, and the policy hook of an undo and a redo (ADR 0012).
import { allowed } from './catalog'
import type { ScribeServerConfig } from './config'
import { forbidden } from './errors'
import { attributesOf, parseJson, recordOf } from './http'
import type { CommandStore } from './store'
import type { Actor, LoggedCommand } from './types'

type Context = Record<string, string>

/**
 * The id that a run, a log row and a kept reply have for a user. It is text, as in the other
 * servers, because a host with no type check can give a number or an object as the id. Requests
 * with no user have the id null.
 */
export const userId = (user: Actor | null): string | null =>
  user?.id == null ? null : String(user.id)

/** The user part of the key of a kept reply. Requests with no user have an empty text. */
export const replyUser = (user: Actor | null): string => userId(user) ?? ''

/**
 * The user as the log keeps it, with the id as text. A user with another form of the id becomes
 * its JSON form, which the Postgres store writes, so each store gives the same id back.
 */
export function loggedActor(user: Actor | null): Actor | null {
  const id = userId(user)
  if (id === null || user?.id === id) return user
  const text = JSON.stringify(user, (_key, value: unknown) =>
    typeof value === 'bigint' ? String(value) : value,
  )
  return { ...recordOf(parseJson(text)), id }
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
