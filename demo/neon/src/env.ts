// The config of the demo backend, from Till (demo/neon/till.yml). The deployed Function reads
// the env vars that Neon and the project settings give, so `load` reads the env, not the stores.
import { load } from '@till-ts/node'
import { manifest } from './till.gen.ts'

/** The typed env. It stops with the names of the keys that are missing or bad. */
export function loadEnv(source: Record<string, string | undefined> = process.env) {
  return load(manifest, { mode: 'env', source })
}
