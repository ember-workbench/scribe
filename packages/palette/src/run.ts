import type { CommandInstance, RunApi } from './command.ts'
import type { PaletteConfig } from './machine.ts'
import type { LocalPart, ServerPart } from './undo-stack.ts'

/** One run of a command: the command, and what its `run()` gets from the palette. */
export interface PaletteRun extends Pick<RunApi, 'args' | 'context' | 'signal' | 'progress'> {
  command: CommandInstance
}

/**
 * The local undo part of a run. A redo runs the command again, and the next undo gets the
 * result of that run. The redo runs after the palette closed, so it gets a signal of its own
 * and its progress does not show.
 */
function localPart(command: CommandInstance, api: RunApi, first: unknown): LocalPart {
  let result = first
  const again = { ...api, signal: new AbortController().signal, progress: () => undefined }
  return {
    undo: () => command.undo?.(result, { context: api.context }),
    redo: async () => {
      result = await command.run(again)
    },
  }
}

/** The log scope of a run: from `scope` of the palette, else from `server.scope`. */
const scopeOf = (config: PaletteConfig, context: Record<string, string>) =>
  (config.scope ?? config.server?.scope)?.(context) ?? null

/**
 * Runs a command for the palette (ADR 0010 and 0030): in the command session of the host, when
 * the palette has one. A good run adds the recent and the undo entries, and gives the result to
 * the host.
 */
export async function runCommand(
  config: PaletteConfig,
  { command, ...values }: PaletteRun,
): Promise<void> {
  const { session, undo } = config
  const group = crypto.randomUUID()
  let entry: ServerPart | null = null
  const api: RunApi = { ...values, group, logged: logged => (entry = logged) }
  const scope = scopeOf(config, api.context)
  const result = session
    ? await session.run({ id: command.id, scope, group }, async () => command.run(api))
    : await command.run(api)
  config.recents?.add(command.id)
  if (undo && command.undo)
    undo.push({ title: command.title, group, local: localPart(command, api, result) })
  if (undo && entry) undo.push({ title: command.title, group, server: entry })
  config.onResult?.(command, result)
}
