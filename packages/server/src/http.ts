// The JSON:API answers and the parts of a request that each route reads.
import { HEADERS, MEDIA_TYPE } from '@scribe-ts/protocol'
import { HttpError, errorObject } from './errors'
import type { Replay } from './types'

export const json = (status: number, body: unknown, seq: number | null = null): Response => {
  const headers = new Headers({ 'content-type': MEDIA_TYPE })
  if (seq !== null) headers.set(HEADERS.seq, String(seq))
  return new Response(JSON.stringify(body), { status, headers })
}

/** The JSON:API error answer of an error. Other errors give 500 `command-failed`. */
export function errorResponse(caught: unknown): Response {
  if (caught instanceof HttpError) return json(caught.status, { errors: caught.errors })
  const detail = caught instanceof Error ? caught.message : String(caught)
  return json(500, {
    errors: [errorObject(500, 'command-failed', 'The command failed', { detail })],
  })
}

export const replayResponse = (replay: Replay): Response => {
  const headers = new Headers()
  if (replay.contentType) headers.set('content-type', replay.contentType)
  if (replay.seq !== null) headers.set(HEADERS.seq, String(replay.seq))
  // A retry answers 200 with the first result (ADR 0009).
  return new Response(replay.body, { status: 200, headers })
}

/** The object of a JSON text, or null for another value and for a text that is not JSON. */
export function parseJson(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text)
    return value && typeof value === 'object' ? (value as Record<string, unknown>) : null
  } catch {
    return null
  }
}

export async function readJson(request: Request): Promise<Record<string, unknown> | null> {
  const value: unknown = await request.json().catch(() => null)
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : null
}

export const attributesOf = (body: Record<string, unknown> | null): Record<string, unknown> => {
  const data = body?.['data'] as { attributes?: unknown } | undefined
  const attributes = data?.attributes
  return attributes && typeof attributes === 'object' ? (attributes as Record<string, unknown>) : {}
}

/** The value when it is an object and not a list, else an empty object. */
export const recordOf = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}

export const pageSize = (q: URLSearchParams) => {
  const value = Number(q.get('page[size]') ?? 20)
  return Number.isInteger(value) && value > 0 ? Math.min(value, 100) : 20
}
export const pageStart = (q: URLSearchParams) => {
  const value = Number(q.get('page[cursor]') ?? 0)
  return Number.isSafeInteger(value) && value > 0 ? value : 0
}
