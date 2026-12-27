// The Fastify adapter of the Scribe server.
//
// - Plugins: https://fastify.dev/docs/latest/Reference/Plugins/
// - Hooks (onRequest, onSend): https://fastify.dev/docs/latest/Reference/Hooks/
// - Content type parsers: https://fastify.dev/docs/latest/Reference/ContentTypeParser/
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify'
import {
  HttpError,
  MEDIA_TYPE,
  StaleError,
  errorResponse,
  replayResponse,
  toWebRequest,
  type PendingWrite,
  type ScribeServer,
} from '@scribe-ts/server'

async function reply(target: FastifyReply, response: Response) {
  target.code(response.status)
  response.headers.forEach((value, name) => void target.header(name, value))
  return target.send(Buffer.from(await response.arrayBuffer()))
}

export interface ScribeOptions {
  server: Pick<ScribeServer, 'fetch'>
  /** The mount path of the server. The default is `/scribe`. */
  mount?: string
}

/** Serves the Scribe routes: `app.register(scribe, { server })`. */
export const scribe: FastifyPluginAsync<ScribeOptions> = async (app, options) => {
  const mount = (options.mount ?? '/scribe').replace(/\/$/, '')
  // Fastify refuses a media type with no parser, and JSON:API has its own media type.
  app.addContentTypeParser(MEDIA_TYPE, { parseAs: 'string' }, (_request, body, done) =>
    done(null, body),
  )
  app.all(`${mount}/*`, async (request, target) => {
    const web = await toWebRequest(request.raw, request.url, request.body ?? undefined)
    return reply(target, await options.server.fetch(web))
  })
}

export interface WritesOptions {
  server: ScribeServer
}

const pending = new WeakMap<FastifyRequest, PendingWrite>()

/**
 * The write wrapper (ADR 0010). Register it in the scope of the write routes of the host. It
 * opens a command from the `X-Command` headers, so `record()` in a route sees it. Before the
 * answer goes out, it writes the log row and sets `X-Command-Seq`. An answer of 400 or more
 * rolls it back. A `StaleError` of a route gives 409 `stale`.
 */
export const scribeWrites: FastifyPluginAsync<WritesOptions> = async (app, { server }) => {
  app.addHook('onRequest', (request, target, done) => {
    server
      .open(webRequest(request))
      .then(write => {
        if (write.replay) return void reply(target, replayResponse(write.replay))
        pending.set(request, write)
        // The rest of the request runs in the command, so `record()` sees it.
        write.run(() => done())
      })
      .catch(caught => void reply(target, errorResponse(caught)))
  })
  app.addHook('onSend', async (request, target, payload) => {
    const write = pending.get(request)
    if (!write) return payload
    pending.delete(request)
    const body = typeof payload === 'string' || Buffer.isBuffer(payload) ? String(payload) : ''
    const type = target.getHeader('content-type')
    const seq = await write.finish(target.statusCode, body, typeof type === 'string' ? type : null)
    if (seq !== null) target.header('X-Command-Seq', String(seq))
    return payload
  })
  app.setErrorHandler(async (caught, request, target) => {
    if (!(caught instanceof StaleError || caught instanceof HttpError)) throw caught
    // The error names the last writer only to a user that may read the write, so it needs the user.
    return reply(target, await server.toResponse(caught, webRequest(request)))
  })
}
// The hooks apply to the scope that registers the plugin, as `fastify-plugin` does.
Object.assign(scribeWrites, { [Symbol.for('skip-override')]: true })

/** The URL and the headers of a request, for the `user` function of the server. */
const webRequest = (request: FastifyRequest) =>
  new Request(`http://local${request.url}`, { headers: headersOf(request) })

function headersOf(request: FastifyRequest): Headers {
  const headers = new Headers()
  for (const [name, value] of Object.entries(request.headers))
    if (typeof value === 'string') headers.set(name, value)
  return headers
}
