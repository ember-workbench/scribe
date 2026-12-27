// The write wrapper of a host route (ADR 0010).
import { HEADERS, type CommandHeaders } from '@scribe-ts/protocol'
import type { PendingWrite, ScribeServer, ScribeServerConfig } from './config'
import { StaleError } from './errors'
import { staleError } from './history'
import { errorResponse, replayResponse } from './http'
import { append, headersOf, openCommand } from './log'
import { historyReader, replyUser } from './policy'
import { withCommand } from './record'
import type { Actor } from './types'

export function writeWrapper(
  config: ScribeServerConfig,
): Pick<ScribeServer, 'open' | 'logged' | 'toResponse'> {
  const store = config.store

  async function open(request: Request): Promise<PendingWrite> {
    const headers = headersOf(request)
    return openAs(await config.user(request), headers)
  }

  async function openAs(user: Actor | null, headers: CommandHeaders): Promise<PendingWrite> {
    const replay =
      headers.clientId && headers.command
        ? await store.replay(replyUser(user), headers.clientId)
        : null
    // Without `X-Command`, the write is not a command: it runs with no log.
    if (replay || !headers.command) return { replay, run: fn => fn(), finish: async () => null }
    const { tx, command, fail } = await openCommand(config, store, headers.ifMatch)
    const header = headers.command
    return {
      replay: null,
      run: fn => withCommand(command, fn),
      async finish(status, body, contentType) {
        if (status >= 400) {
          await fail()
          return null
        }
        try {
          const entry = { command: header.id, scope: header.scope ?? '', group: headers.group }
          const seq = await append(tx, command.changes ?? [], {
            ...entry,
            actor: user,
            clientId: headers.clientId,
          })
          if (headers.clientId)
            await tx.saveReplay(replyUser(user), headers.clientId, {
              status,
              body,
              contentType,
              seq,
            })
          await tx.commit()
          return seq
        } catch (caught) {
          await fail()
          throw caught
        }
      },
    }
  }

  async function logged(request: Request, handler: () => Response | Promise<Response>) {
    let user: Actor | null = null
    try {
      const command = headersOf(request)
      // The error of a stale record needs the user too. The `user` function runs one time, because
      // it can read the body of the request.
      user = await config.user(request)
      const pending = await openAs(user, command)
      if (pending.replay) return replayResponse(pending.replay)
      let response: Response
      let body: string
      try {
        response = await pending.run(handler)
        body = await response.text()
      } catch (caught) {
        // finish() with an error status rolls back, so the next write can open.
        await pending.finish(500, '', null)
        throw caught
      }
      const seq = await pending.finish(response.status, body, response.headers.get('content-type'))
      const headers = new Headers(response.headers)
      if (seq !== null) headers.set(HEADERS.seq, String(seq))
      // An answer such as 204 has no body, and `Response` refuses even an empty text there.
      return new Response(response.body && body, { status: response.status, headers })
    } catch (caught) {
      return answer(caught, user)
    }
  }

  async function toResponse(caught: unknown, request?: Request): Promise<Response> {
    const user = caught instanceof StaleError && request ? await config.user(request) : null
    return answer(caught, user)
  }

  /** The answer of an error. The answer of a `StaleError` depends on the user. */
  async function answer(caught: unknown, user: Actor | null): Promise<Response> {
    if (!(caught instanceof StaleError)) return errorResponse(caught)
    return errorResponse(await staleError(store, historyReader(config, user), caught))
  }

  return { open, logged, toResponse }
}
