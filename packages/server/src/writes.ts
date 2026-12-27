// The write wrapper of a host route (ADR 0010).
import { HEADERS } from '@scribe-ts/protocol'
import type { PendingWrite, ScribeServer, ScribeServerConfig } from './config'
import { StaleError } from './errors'
import { staleError } from './history'
import { errorResponse, replayResponse } from './http'
import { append, headersOf, openCommand } from './log'
import { historyReader, replyUser } from './policy'
import { withCommand } from './record'

export function writeWrapper(
  config: ScribeServerConfig,
): Pick<ScribeServer, 'open' | 'logged' | 'toResponse'> {
  const store = config.store

  async function open(request: Request): Promise<PendingWrite> {
    const headers = headersOf(request)
    const user = await config.user(request)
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
    try {
      const pending = await open(request)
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
      return toResponse(caught, request)
    }
  }

  async function toResponse(caught: unknown, request?: Request): Promise<Response> {
    if (!(caught instanceof StaleError)) return errorResponse(caught)
    const user = request ? await config.user(request) : null
    return errorResponse(await staleError(store, historyReader(config, user), caught))
  }

  return { open, logged, toResponse }
}
