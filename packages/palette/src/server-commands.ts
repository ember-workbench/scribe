import type { CommandResource, CommandStep, JsonSchema } from '@scribe-ts/protocol'
import type { SearchProvider } from '@scribe-ts/core'
import type { CommandsClient, RunOutcome } from '@scribe-ts/commands-client'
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

/** The options of a server step, from the command server. */
const serverOptions =
  (client: CommandsClient, command: string, step: string): OptionLoader =>
  async (q, { cursor }) => {
    const page = cursor ? await client.more(cursor) : await client.options(command, step, { q })
    return { options: page.options.map(option => option.attributes), next: page.next }
  }

/** The options of a search step, from its search provider. */
function searchOptions(index: string, providers: ServerConfig['providers']): Step['options'] {
  const search = providers?.[index]
  if (search) return { search, index }
  return () => Promise.reject(new Error(`No search provider for the index "${index}".`))
}

/** The steps of the catalog resource, then a step for each required argument that has none. */
function stepsOf({ id, attributes }: CommandResource, config: ServerConfig): Step[] {
  const properties = propertiesOf(attributes.arguments)
  const optionsOf = ({ name, source, index = '' }: CommandStep): Step['options'] => {
    if (source === 'server') return serverOptions(config.client, id, name)
    if (source === 'search') return searchOptions(index, config.providers)
    return schemaStep(name, properties[name]).options
  }
  const steps: Step[] = (attributes.steps ?? []).map(step => ({
    name: step.name,
    title: step.title,
    preview: step.preview ?? false,
    options: optionsOf(step),
  }))
  const required = (attributes.arguments['required'] ?? []) as string[]
  for (const name of required)
    if (!steps.some(step => step.name === name)) steps.push(schemaStep(name, properties[name]))
  return steps
}

/** The attributes of a run that is done. It waits for a job, and throws the error of a failed run. */
async function finished(
  client: CommandsClient,
  { status, run }: RunOutcome,
  { signal, progress }: Pick<RunApi, 'signal' | 'progress'>,
) {
  const onProgress = (job: typeof run) => progress(job.attributes.progress ?? 0)
  const { attributes } = status === 202 ? await client.wait(run, { signal, onProgress }) : run
  if (attributes.status !== 'failed') return attributes
  const { error } = attributes
  throw new Error(error?.detail ?? error?.title ?? 'The command failed.')
}

/** A value of the type that the schema asks for. The palette keeps each value as text. */
function coerce(value: string, property: Property | undefined): unknown {
  if (property?.type === 'number' || property?.type === 'integer') return Number(value)
  if (property?.type === 'boolean') return value === 'true'
  return value
}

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
    const outcome = await client.run({
      command: this.resource.id,
      arguments: this.#argumentsOf(args),
      context: Object.fromEntries((attributes.needs ?? []).map(key => [key, context[key] ?? ''])),
      scope,
      group,
    })
    const { result } = await finished(client, outcome, { signal, progress })
    if (attributes.undoable && scope && outcome.seq !== null)
      logged({ scope, group, seq: outcome.seq })
    return result
  }

  /** The chosen values, each in the type that the schema asks for. */
  #argumentsOf(args: Record<string, string>): Record<string, unknown> {
    return Object.fromEntries(
      Object.entries(args).map(([name, value]) => [name, coerce(value, this.#properties[name])]),
    )
  }
}

/** The palette command of a catalog resource. */
export function serverCommand(resource: CommandResource, config: ServerConfig): ServerCommand {
  return new ServerCommand(resource, config)
}
