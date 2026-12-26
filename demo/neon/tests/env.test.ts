import { describe, expect, it } from 'vitest'
import { loadEnv } from '../src/env.ts'

const DATABASE_URL = 'postgres://demo@db.example/neondb'

describe('the env of the demo', () => {
  it('reads the env vars that Neon and the project give, with the same names', async () => {
    const env = await loadEnv({ DATABASE_URL, DEMO_JWK: '{"kid":"demo-1"}', DEMO_ORIGINS: 'a,b' })
    expect(env.DATABASE_URL).toBe(DATABASE_URL)
    expect(env.DEMO_JWK).toBe('{"kid":"demo-1"}')
    expect(env.DEMO_ORIGINS).toBe('a,b')
  })

  it('has no key and no origins when only DATABASE_URL is set', async () => {
    const env = await loadEnv({ DATABASE_URL })
    expect(env.DEMO_JWK).toBeUndefined()
    expect(env.DEMO_ORIGINS).toBe('')
  })

  it('stops with the name of a missing or bad key', async () => {
    await expect(loadEnv({})).rejects.toThrow(/DATABASE_URL/)
    await expect(loadEnv({ DATABASE_URL: 'not a url' })).rejects.toThrow(/DATABASE_URL/)
  })
})
