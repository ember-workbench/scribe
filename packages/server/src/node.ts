import type { IncomingMessage, ServerResponse } from 'node:http'

function webHeaders(req: IncomingMessage): Headers {
  const headers = new Headers()
  for (const [name, value] of Object.entries(req.headers)) {
    if (value === undefined) continue
    for (const item of Array.isArray(value) ? value : [value]) headers.append(name, item)
  }
  return headers
}

/** The bytes of the body: the body of the host, or the stream of the request. */
async function payloadOf(req: IncomingMessage, body: unknown): Promise<Buffer> {
  if (typeof body === 'string' || Buffer.isBuffer(body)) return Buffer.from(body)
  if (body !== undefined && body !== null) return Buffer.from(JSON.stringify(body))
  const chunks: Buffer[] = []
  for await (const chunk of req) chunks.push(Buffer.from(chunk as Buffer))
  return Buffer.concat(chunks)
}

/**
 * Makes a Web `Request` from a Node request, for the Express and Fastify adapters. `path` is
 * the full path with the query. `body` is the body that a body parser of the host already
 * read: a string, a `Buffer` or parsed JSON. With no body, the stream of the request is read.
 */
export async function toWebRequest(
  req: IncomingMessage,
  path: string,
  body?: unknown,
): Promise<Request> {
  const headers = webHeaders(req)
  const method = (req.method ?? 'GET').toUpperCase()
  const url = `http://${req.headers.host ?? 'localhost'}${path}`
  if (method === 'GET' || method === 'HEAD') return new Request(url, { method, headers })
  const payload = await payloadOf(req, body)
  // The body of the Web request is new, so the old length can be wrong.
  headers.delete('content-length')
  return new Request(url, { method, headers, body: new Uint8Array(payload) })
}

/** Writes a Web `Response` to a Node response. */
export async function sendWebResponse(res: ServerResponse, response: Response): Promise<void> {
  res.statusCode = response.status
  response.headers.forEach((value, name) => res.setHeader(name, value))
  // Each cookie is a header of its own, and setHeader() keeps only the last one.
  const cookies = response.headers.getSetCookie()
  if (cookies.length > 0) res.setHeader('set-cookie', cookies)
  res.end(Buffer.from(await response.arrayBuffer()))
}
