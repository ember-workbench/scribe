// The Express adapter of the Scribe server. Express docs: https://expressjs.com/en/5x/api.html
import type { ErrorRequestHandler, Request, RequestHandler, Response } from 'express'
import {
  HttpError,
  StaleError,
  errorResponse,
  replayResponse,
  sendWebResponse,
  toWebRequest,
  type ScribeServer,
} from '@scribe-ts/server'

/**
 * Serves the Scribe routes. Mount it on the mount path of the server:
 * `app.use('/scribe', scribe(server))`.
 */
export function scribe(server: Pick<ScribeServer, 'fetch'>): RequestHandler {
  return async (req, res, next) => {
    try {
      const request = await toWebRequest(req, req.originalUrl, req.body)
      await sendWebResponse(res, await server.fetch(request))
    } catch (caught) {
      next(caught)
    }
  }
}

/**
 * The write wrapper (ADR 0010). Put it before a write route of the host. It opens a command
 * from the `X-Command` headers, so `record()` in the route sees it. Before the answer goes out,
 * it writes the log row and sets `X-Command-Seq`. An answer of 400 or more rolls it back.
 * The route must send its answer with one `res.end()` (`res.json()` and `res.send()` do).
 */
export function scribeWrites(server: ScribeServer): RequestHandler {
  return async (req, res, next) => {
    let pending
    try {
      // The body stays with Express: the wrapper reads only the headers.
      pending = await server.open(await toWebRequest(req, req.originalUrl, ''))
    } catch (caught) {
      return send(res, errorResponse(caught), next)
    }
    if (pending.replay) return send(res, replayResponse(pending.replay), next)
    const end = res.end.bind(res) as (...args: unknown[]) => Response
    const write = pending
    res.end = ((...args: unknown[]) => {
      const [chunk, encoding] = args
      const body =
        typeof chunk === 'string' || Buffer.isBuffer(chunk)
          ? Buffer.from(chunk as string, encoding as BufferEncoding | undefined).toString()
          : ''
      const contentType = res.getHeader('content-type')
      write
        .finish(res.statusCode, body, typeof contentType === 'string' ? contentType : null)
        .then(seq => {
          if (seq !== null) res.setHeader('X-Command-Seq', String(seq))
          end(...args)
        })
        .catch((caught: unknown) => {
          res.end = end
          next(caught)
        })
      return res
    }) as Response['end']
    pending.run(() => next())
  }
}

/**
 * An error handler that answers a `StaleError` of a route with 409 `stale`, and an
 * `HttpError` with its status. Put it after the routes. Other errors go to the next handler.
 */
export function scribeErrors(server: ScribeServer): ErrorRequestHandler {
  return (caught, req: Request, res, next) => {
    if (!(caught instanceof StaleError || caught instanceof HttpError)) return next(caught)
    // The error names the last writer only to a user that may read the write, so it needs the user.
    toWebRequest(req, req.originalUrl, '')
      .then(request => server.toResponse(caught, request))
      .then(response => send(res, response, next), next)
  }
}

function send(res: Response, response: globalThis.Response, next: (caught: unknown) => void) {
  sendWebResponse(res, response).catch(next)
}
