// Do not edit. Source: till.yml. Written by `till gen`.
import { defineManifest, secret, server, string, url } from '@till-ts/core'

export const manifest = defineManifest({
  /** The Neon connection string. Neon gives it to the Function. */
  DATABASE_URL: secret(url),
  /** The private ES256 key of the Data API tokens, as a JWK with a `kid`. */
  DEMO_JWK: secret(string, undefined, { optional: true }),
  /** More origins for the CORS list, as a comma-separated list (for example a local page). */
  DEMO_ORIGINS: server(string, ''),
})
