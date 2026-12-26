// The entry of the Neon Function. Neon gives `DATABASE_URL`. Till checks the env (till.yml).
import pg from 'pg'
import { createApp } from './app.ts'
import { loadEnv } from './env.ts'

const env = await loadEnv()
const pool = new pg.Pool({ connectionString: env.DATABASE_URL, max: 5 })

// DEMO_JWK is the private ES256 key of the Data API tokens, as a JWK with a `kid`.
// DEMO_ORIGINS adds origins to the CORS list, for example a local page: a comma-separated list.
export default createApp(pool, {
  ...(env.DEMO_JWK === undefined ? {} : { jwk: env.DEMO_JWK }),
  origins: env.DEMO_ORIGINS.split(',').filter(Boolean),
})
