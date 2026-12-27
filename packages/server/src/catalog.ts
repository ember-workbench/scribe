// The catalog of the commands and the options of a step (docs/protocol.md).
import type { CommandResource } from '@scribe-ts/protocol'
import type { CommandClass, CommandInstance } from './command'
import type { ScribeServerConfig } from './config'
import { forbidden, notFound } from './errors'
import { saysYes } from './hooks'
import { json, pageSize, pageStart } from './http'
import type { Actor } from './types'

export const commandById = (config: ScribeServerConfig, id: string): CommandClass => {
  const command = config.commands.get(id)
  if (!command) throw notFound(`Command ${id}`)
  return command
}

/**
 * True when the command has no policy hook, or when its hook says yes. A hook that is not a function,
 * for example `false`, is an error.
 */
export const allowed = async (command: CommandInstance, user: Actor | null, context = {}) =>
  command.allowed == null || saysYes(await command.allowed(user, context))

/** The handlers of the catalog routes. `mount` is the path of the next link. */
export function catalogRoutes(config: ScribeServerConfig, mount: string) {
  function resource(command: CommandClass): CommandResource {
    return {
      type: 'commands',
      id: command.id,
      attributes: {
        title: command.title,
        ...(command.section ? { section: command.section } : {}),
        ...(command.aliases ? { aliases: [...command.aliases] } : {}),
        ...(command.keys ? { keys: [...command.keys] } : {}),
        needs: [...(command.needs ?? [])],
        arguments: command.schema ?? { type: 'object', properties: {} },
        ...(command.steps ? { steps: [...command.steps] } : {}),
        undoable: command.undoable ?? false,
      },
    }
  }

  async function catalog(user: Actor | null, q: URLSearchParams) {
    const filter = q.get('filter[context]')
    const have =
      filter === null
        ? null
        : filter
            .split(',')
            .map(k => k.trim())
            .filter(Boolean)
    const data: CommandResource[] = []
    for (const command of config.commands) {
      if (have && !(command.needs ?? []).every(k => have.includes(k))) continue
      if (await allowed(config.commands.create(command), user)) data.push(resource(command))
    }
    return json(200, { data })
  }

  async function options(user: Actor | null, id: string, q: URLSearchParams) {
    const command = config.commands.create(commandById(config, id))
    if (!(await allowed(command, user))) throw forbidden()
    const step = q.get('filter[step]') ?? ''
    const text = q.get('filter[q]') ?? ''
    // shortcut: the hook gives all options and the server cuts the page; add a cursor to the
    // hook when a step has many thousands of options.
    const all = (await command.options?.({ step, q: text, user })) ?? []
    const start = pageStart(q)
    const page = all.slice(start, start + pageSize(q))
    let next: string | null = null
    if (start + pageSize(q) < all.length) {
      const params = new URLSearchParams({ 'filter[step]': step, 'filter[q]': text })
      params.set('page[size]', String(pageSize(q)))
      params.set('page[cursor]', String(start + pageSize(q)))
      next = `${mount}/commands/${encodeURIComponent(id)}/options?${params}`
    }
    const data = page.map((attributes, n) => ({
      type: 'command-options',
      id: `${id}:${step}:${attributes.value}:${start + n}`,
      attributes,
    }))
    return json(200, { data, links: { next } })
  }

  return { catalog, options }
}
