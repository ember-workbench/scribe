import { HEADERS } from '@scribe-ts/protocol'

/** Writes the `If-Match` value of a version. */
export const ifMatchValue = (version: number) => `"${version}"`

/** The `If-Match` header, or no header when there is no version to check. */
export const ifMatchHeader = (version: number | null | undefined): Record<string, string> =>
  version === undefined || version === null ? {} : { [HEADERS.ifMatch]: ifMatchValue(version) }

/** The headers of a request, with `extra` in the place of the headers of the same name. */
export function withHeaders(init: HeadersInit | undefined, extra: [string, string][]): Headers {
  const headers = new Headers(init)
  for (const [name, value] of extra) headers.set(name, value)
  return headers
}
