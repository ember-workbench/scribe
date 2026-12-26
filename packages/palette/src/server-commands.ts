import type { CommandResource, CommandRunResource, JsonSchema } from '@scribe-ts/protocol'
import type { SearchProvider } from '@scribe-ts/core'
import type { CommandsClient } from '@scribe-ts/commands-client'
import { Command, type CommandSpec, type OptionLoader, type RunApi, type Step } from './command.ts'

export interface ServerConfig {
  client: CommandsClient
  /** The log scope of a run (`<kind>:<id>`), for undo. Null: the run is not on the undo stack. */
  scope?: (context: Record<string, string>) => string | null
  /** The providers of the steps with `source: 'search'`, by index name. */
  providers?: Record<string, SearchProvider>
}

type Property = { type?: string; title?: string; enum?: unknown[] }

const propertiesOf = (schema: JsonSchema) =>
  (schema['properties'] ?? {}) as Record<string, Property | undefined>

/** A step for a typed value: the one option is the typed text, or the values of an `enum`. */
function schemaStep(name: string, property: Property | undefined): Step {
  const options: OptionLoader = async q => {
    if (property?.enum)
      return {
        options: property.enum
          .map(String)
          .filter(value => value.toLowerCase().includes(q.toLowerCase()))
          .map(value => ({ label: value, value })),
        next: null,
      }
    return { options: q.trim() ? [{ label: q, value: q }] : [], next: null }
  }
  return { name, title: property?.title ?? name, options }
}

/** A value of the type that the schema asks for. The palette keeps each value as text. */
function coerce(value: string, property: Property | undefined): unknown {
  if (property?.type === 'number' || property?.type === 'integer') return Number(value)
  if (property?.type === 'boolean') return value === 'true'
  return value
}

/** The steps of a catalog resource: its server steps, then each required argument with no step. */
function stepsOf(resource: CommandResource, config: ServerConfig): Step[] {
  const { client } = config
  const { attributes } = resource
  const properties = propertiesOf(attributes.arguments)
  const steps: Step[] = (attributes.steps ?? []).map(step => {
    const base = { name: step.name, title: step.title, preview: step.preview ?? false }
    if (step.source === 'server') {
      const options: OptionLoader = async (q, { cursor }) => {
        const page = cursor
          ? await client.more(cursor)
          : await client.options(resource.id, step.name, { q })
        return { options: page.options.map(o => o.attributes), next: page.next }
      }
      return { ...base, options }
    }
    if (step.source === 'search') {
      const provider = config.providers?.[step.index ?? '']
      if (provider) return { ...base, options: { search: provider, index: step.index ?? '' } }
      const missing: OptionLoader = () =>
        Promise.reject(new Error(`No search provider for the index "${step.index ?? ''}".`))
      return { ...base, options: missing }
    }
    return { ...schemaStep(step.name, properties[step.name]), ...base }
  })
  const required = (attributes.arguments['required'] ?? []) as string[]
  for (const name of required)
    if (!steps.some(step => step.name === name)) steps.push(schemaStep(name, properties[name]))
  return steps
}

/** The text of the error of a run that failed. */
const failureOf = ({ attributes }: CommandRunResource) =>
  attributes.error?.detail ?? attributes.error?.title ?? 'The command failed.'

/**
 * A command of the server catalog (ADR 0018). Its settings come from the catalog resource, not
 * from static fields. Its steps come from the server steps, and then from the required
 * arguments of the JSON Schema that no step gives. A run calls the server.
 */
export class ServerCommand extends Command {
  readonly resource: CommandResource
  readonly #spec: CommandSpec
  readonly #config: ServerConfig
  readonly #properties: Record<string, Property | undefined>

  constructor(resource: CommandResource, config: ServerConfig) {
    super()
    this.resource = resource
    this.#config = config
    const { attributes } = resource
    this.#properties = propertiesOf(attributes.arguments)
    const steps = stepsOf(resource, config)
    this.#spec = {
      id: resource.id,
      title: attributes.title,
      ...(attributes.section ? { section: attributes.section } : {}),
      ...(attributes.aliases ? { aliases: attributes.aliases } : {}),
      ...(attributes.keys ? { keys: attributes.keys } : {}),
      ...(attributes.needs ? { needs: attributes.needs } : {}),
      ...(steps.length ? { steps } : {}),
    }
  }

  override get spec(): CommandSpec {
    return this.#spec
  }

  async run({ args, context, signal, group, progress, logged }: RunApi): Promise<unknown> {
    const { client } = this.#config
    const { attributes } = this.resource
    const scope = this.#config.scope?.(context) ?? null
    const argumentValues = Object.fromEntries(
      Object.entries(args).map(([name, value]) => [name, coerce(value, this.#properties[name])]),
    )
    const outcome = await client.run({
      command: this.resource.id,
      arguments: argumentValues,
      context: Object.fromEntries((attributes.needs ?? []).map(key => [key, context[key] ?? ''])),
      scope,
      group,
    })
    let run = outcome.run
    if (outcome.status === 202)
      run = await client.wait(run, {
        signal,
        onProgress: r => progress(r.attributes.progress ?? 0),
      })
    if (run.attributes.status === 'failed') throw new Error(failureOf(run))
    if (attributes.undoable && scope && outcome.seq !== null)
      logged({ scope, group, seq: outcome.seq })
    return run.attributes.result
  }
}

/** The palette command of a catalog resource. */
export function serverCommand(resource: CommandResource, config: ServerConfig): ServerCommand {
  return new ServerCommand(resource, config)
}
