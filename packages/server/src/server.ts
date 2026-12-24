import {
  HEADERS,
  MEDIA_TYPE,
  readCommandHeaders,
  type Change,
  type CommandHeaders,
  type CommandResource,
  type ErrorObject,
  type HistoryEntryAttributes,
  type RunStatus,
} from '@scribe-ts/protocol'
import {
  SearchError,
  type Filter,
  type SearchProvider,
  type SearchQuery,
  type SearchResult,
} from '@scribe-ts/core'
import type { CommandDefinition, RunContext } from './command'
import { HttpError, StaleError, errorObject, forbidden, invalid, notFound } from './errors'
import { withCommand, type OpenCommand } from './record'
import { checkArguments } from './schema'
import type { CommandStore, StoreTransaction } from './store'
import { TOKEN_PROVIDERS, mintToken, type TokenConfig, type TokenProvider } from './tokens'
import type { Actor, GroupState, LoggedCommand, Replay, Reverter, Row } from './types'

/**
 * How the server runs a job (ADR 0013). `background`: at once, in this process. `poll`: one
 * step for each GET of the run. Use `poll` where work after the answer can stop, for example
 * in a serverless function.
 */
export type JobMode = 'background' | 'poll'

/** One index of the search endpoint (`POST /search-results`). */
export interface SearchIndexConfig {
  provider: SearchProvider
  /** The name of the index in the provider. The default is the name of the endpoint index. */
  index?: string
  /** The fields of the index. The server refuses a query on another field. */
  schema: {
    searchable: readonly string[]
    facets?: readonly string[]
    sortable?: readonly string[]
    vector?: string
  }
  /** The policy hook: false gives 403. The default allows every user. */
  allowed?(user: Actor | null): boolean | Promise<boolean>
  /** A filter for the user. The server joins it to the query filter with `and`. */
  filter?(user: Actor | null): Filter | null
}

export interface ScribeServerConfig {
  commands: CommandDefinition[]
  store: CommandStore
  /** The user of a request. The host gives it (ADR 0012). */
  user(request: Request): Actor | null | Promise<Actor | null>
  /** The reverter of each logged model, for undo and redo. */
  reverters?: Record<string, Reverter>
  /** The scope of a logged run without an `X-Command` scope. */
  scope?(command: CommandDefinition, context: Record<string, string>): string | null
  /** The mount path of the routes. The default is `/scribe`. */
  mount?: string
  /** The default is `background`. */
  jobs?: JobMode
  search?: Record<string, SearchIndexConfig>
  tokens?: TokenConfig
}

interface Run {
  id: string
  command: string
  args: Record<string, unknown>
  context: Record<string, string>
  status: RunStatus
  progress: number | null
  result: unknown
  seq: number | null
  error: ErrorObject | null
  /** The job of a `poll` run, which the next GET moves on by one step. */
  step?: () => Promise<void>
}

/** A write of the host that the write wrapper opened (ADR 0010). */
export interface PendingWrite {
  /** The first answer of a retry. The host sends it and does not run the write again. */
  readonly replay: Replay | null
  /** Runs the write of the host with the command open, so `record()` sees it. */
  run<T>(fn: () => T): T
  /**
   * Ends the write. A status of 400 or more rolls it back. Else it writes the log row and
   * commits. Gives the sequence number, or null when nothing was logged.
   */
  finish(status: number, body: string, contentType: string | null): Promise<number | null>
}

export interface ScribeServer {
  readonly config: ScribeServerConfig
  /** Serves the Scribe routes below the mount path. */
  fetch(request: Request): Promise<Response>
  /** Opens a logged write of the host from the request headers. Throws an `HttpError` (400). */
  open(request: Request): Promise<PendingWrite>
  /** The write wrapper for a host route on the Web `Request` and `Response`. */
  logged(request: Request, handler: () => Response | Promise<Response>): Promise<Response>
  /** The JSON:API error answer of an error. A `StaleError` gives 409 with its meta. */
  toResponse(caught: unknown): Promise<Response>
}

const json = (status: number, body: unknown, seq: number | null = null): Response => {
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

async function readJson(request: Request): Promise<Record<string, unknown> | null> {
  const value: unknown = await request.json().catch(() => null)
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : null
}

const attributesOf = (body: Record<string, unknown> | null): Record<string, unknown> => {
  const data = body?.['data'] as { attributes?: unknown } | undefined
  const attributes = data?.attributes
  return attributes && typeof attributes === 'object' ? (attributes as Record<string, unknown>) : {}
}

/** The value when it is an object and not a list, else an empty object. */
const recordOf = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}

const commandById = (config: ScribeServerConfig, id: string): CommandDefinition => {
  const command = config.commands.find(c => c.id === id)
  if (!command) throw notFound(`Command ${id}`)
  return command
}

const allowed = async (command: CommandDefinition, user: Actor | null, context = {}) =>
  (await command.allowed?.(user, context)) ?? true

const reverterOf = (config: ScribeServerConfig, model: string): Reverter => {
  const found = config.reverters?.[model]
  if (!found) throw new Error(`No reverter for the model ${model}`)
  return found
}

const key = (change: Change) => `${change.model}:${change.objectId}`

/** The scope of a command run: the header, else the host, else none. */
const scopeOf = (
  config: ScribeServerConfig,
  headers: CommandHeaders,
  run: { command: CommandDefinition; context: Record<string, string> },
) => headers.command?.scope ?? config.scope?.(run.command, run.context) ?? ''

/** Creates the framework-free command server (ADR 0011). The host adapters call its `fetch`. */
export function createServer(config: ScribeServerConfig): ScribeServer {
  const mount = (config.mount ?? '/scribe').replace(/\/$/, '')
  const store = config.store
  const runs = new Map<string, Run>()
  let runCount = 0

  // --- the log ---------------------------------------------------------------------------

  /** Reverts changes of a failed write when the store cannot roll back the host writes. */
  async function compensate(changes: Change[]) {
    if (store.transactional) return
    for (const change of [...changes].reverse()) await compensateChange(config, change)
  }

  /** Opens a transaction and a command. `ifMatch` goes to the command. */
  async function openCommand(ifMatch: number | null) {
    const tx = await store.open()
    const command: OpenCommand = { changes: [], client: tx.client, ifMatch }
    const fail = async () => {
      await tx.rollback()
      await compensate(command.changes ?? [])
    }
    return { tx, command, fail }
  }

  async function append(
    tx: StoreTransaction,
    changes: Change[],
    entry: {
      command: string
      scope: string
      group: string | null
      actor: Actor | null
      clientId: string | null
    },
  ): Promise<number | null> {
    if (changes.length === 0) return null
    return tx.append({ ...entry, changes })
  }

  // --- the write wrapper -------------------------------------------------------------------

  function headersOf(request: Request): CommandHeaders {
    const headers = readCommandHeaders(name => request.headers.get(name))
    if (!headers.ok) throw new HttpError(400, headers.errors)
    return headers.value
  }

  async function open(request: Request): Promise<PendingWrite> {
    const headers = headersOf(request)
    const user = await config.user(request)
    const replay =
      headers.clientId && headers.command
        ? await store.replay(user?.id ?? '', headers.clientId)
        : null
    // Without `X-Command`, the write is not a command: it runs with no log.
    if (replay || !headers.command) return { replay, run: fn => fn(), finish: async () => null }
    const { tx, command, fail } = await openCommand(headers.ifMatch)
    const header = headers.command
    return {
      replay: null,
      run: fn => withCommand(command, fn),
      async finish(status, body, contentType) {
        if (status >= 400) {
          await fail()
          return null
        }
        try {
          const entry = { command: header.id, scope: header.scope ?? '', group: headers.group }
          const seq = await append(tx, command.changes ?? [], {
            ...entry,
            actor: user,
            clientId: headers.clientId,
          })
          if (headers.clientId)
            await tx.saveReplay(user?.id ?? '', headers.clientId, {
              status,
              body,
              contentType,
              seq,
            })
          await tx.commit()
          return seq
        } catch (caught) {
          await fail()
          throw caught
        }
      },
    }
  }

  async function logged(request: Request, handler: () => Response | Promise<Response>) {
    try {
      const pending = await open(request)
      if (pending.replay) return replayResponse(pending.replay)
      let response: Response
      let body: string
      try {
        response = await pending.run(handler)
        body = await response.text()
      } catch (caught) {
        // finish() with an error status rolls back, so the next write can open.
        await pending.finish(500, '', null)
        throw caught
      }
      const seq = await pending.finish(response.status, body, response.headers.get('content-type'))
      const headers = new Headers(response.headers)
      if (seq !== null) headers.set(HEADERS.seq, String(seq))
      // An answer such as 204 has no body, and `Response` refuses even an empty text there.
      return new Response(response.body && body, { status: response.status, headers })
    } catch (caught) {
      return toResponse(caught)
    }
  }

  async function toResponse(caught: unknown): Promise<Response> {
    if (caught instanceof StaleError)
      return errorResponse(await staleError(store, caught.model, caught.objectId, caught.version))
    return errorResponse(caught)
  }

  // --- catalog and options -----------------------------------------------------------------

  function resource(command: CommandDefinition): CommandResource {
    return {
      type: 'commands',
      id: command.id,
      attributes: {
        title: command.title,
        ...(command.section ? { section: command.section } : {}),
        ...(command.aliases ? { aliases: command.aliases } : {}),
        ...(command.keys ? { keys: command.keys } : {}),
        needs: command.needs ?? [],
        arguments: command.arguments ?? { type: 'object', properties: {} },
        ...(command.steps ? { steps: command.steps } : {}),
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
      if (await allowed(command, user)) data.push(resource(command))
    }
    return json(200, { data })
  }

  const size = (q: URLSearchParams) => {
    const value = Number(q.get('page[size]') ?? 20)
    return Number.isInteger(value) && value > 0 ? Math.min(value, 100) : 20
  }
  const offset = (q: URLSearchParams) => {
    const value = Number(q.get('page[cursor]') ?? 0)
    return Number.isSafeInteger(value) && value > 0 ? value : 0
  }

  async function options(user: Actor | null, id: string, q: URLSearchParams) {
    const command = commandById(config, id)
    if (!(await allowed(command, user))) throw forbidden()
    const step = q.get('filter[step]') ?? ''
    const text = q.get('filter[q]') ?? ''
    // shortcut: the hook gives all options and the server cuts the page; add a cursor to the
    // hook when a step has many thousands of options.
    const all = (await command.options?.({ step, q: text, user })) ?? []
    const start = offset(q)
    const page = all.slice(start, start + size(q))
    let next: string | null = null
    if (start + size(q) < all.length) {
      const params = new URLSearchParams({ 'filter[step]': step, 'filter[q]': text })
      params.set('page[size]', String(size(q)))
      params.set('page[cursor]', String(start + size(q)))
      next = `${mount}/commands/${encodeURIComponent(id)}/options?${params}`
    }
    const data = page.map((attributes, n) => ({
      type: 'command-options',
      id: `${id}:${step}:${attributes.value}:${start + n}`,
      attributes,
    }))
    return json(200, { data, links: { next } })
  }

  // --- runs and jobs -----------------------------------------------------------------------

  function runResource(run: Run) {
    return {
      type: 'command-runs',
      id: run.id,
      attributes: {
        command: run.command,
        arguments: run.args,
        context: run.context,
        status: run.status,
        progress: run.progress,
        result: run.result,
        seq: run.seq,
        error: run.error,
      },
    }
  }

  function startJob(run: Run, command: CommandDefinition, context: RunContext) {
    const generator = (command.job as NonNullable<CommandDefinition['job']>)(context)
    const step = async () => {
      try {
        const next = await generator.next()
        if (next.done) {
          Object.assign(run, { status: 'done', progress: 1, result: next.value ?? null })
          delete run.step
        } else Object.assign(run, { status: 'running', progress: next.value })
      } catch (caught) {
        const detail = caught instanceof Error ? caught.message : String(caught)
        Object.assign(run, {
          status: 'failed',
          error: errorObject(500, 'command-failed', 'The command failed', { detail }),
        })
        delete run.step
      }
    }
    if (config.jobs === 'poll') {
      run.step = step
      return
    }
    void (async () => {
      while (run.status === 'queued' || run.status === 'running') await step()
    })()
  }

  /** Reads and checks a command run. Gives the command, its context and its arguments. */
  async function prepareRun(request: Request, user: Actor | null) {
    const attributes = attributesOf(await readJson(request))
    const command = commandById(config, String(attributes['command'] ?? ''))
    const context = recordOf(attributes['context']) as Record<string, string>
    const args = (attributes['arguments'] ?? {}) as Record<string, unknown>
    if (!(await allowed(command, user, context))) throw forbidden()
    const missing = (command.needs ?? []).filter(k => !context[k])
    if (missing.length > 0)
      throw invalid(
        '/data/attributes/context',
        `The command needs ${missing.join(', ')}.`,
        'Missing context',
      )
    const problems = checkArguments(command.arguments ?? { type: 'object' }, args)
    if (problems.length > 0) throw new HttpError(422, problems)
    return { command, context, args }
  }

  /** Runs the command. A job starts later, after the commit. */
  async function execute(
    run: Run,
    command: CommandDefinition,
    open: OpenCommand,
    runContext: RunContext,
  ) {
    if (command.job) run.status = 'queued'
    else run.result = (await withCommand(open, () => command.run?.(runContext))) ?? null
  }

  async function runCommand(request: Request, user: Actor | null): Promise<Response> {
    const { command, context, args } = await prepareRun(request, user)
    const headers = headersOf(request)
    const actorId = user?.id ?? ''
    const earlier = await earlierReply(store, actorId, headers.clientId)
    if (earlier) return earlier

    const run = newRun(`r${++runCount}`, command, args, context)
    const { tx, command: open, fail } = await openCommand(headers.ifMatch)
    const runContext = contextOf({
      args,
      context,
      user,
      ifMatch: headers.ifMatch,
      client: tx.client,
    })
    try {
      await execute(run, command, open, runContext)
      const scope = scopeOf(config, headers, { command, context })
      run.seq = await append(tx, open.changes ?? [], {
        command: command.id,
        scope,
        group: headers.group,
        actor: user,
        clientId: headers.clientId,
      })
      const status = command.job ? 202 : 201
      const body = JSON.stringify({ data: runResource(run) })
      if (headers.clientId)
        await tx.saveReplay(actorId, headers.clientId, replayOf(status, body, run.seq))
      await tx.commit()
      runs.set(run.id, run)
      // A job writes outside the command, so `record()` does nothing in it.
      if (command.job) startJob(run, command, { ...runContext, client: null })
      return runResponse(status, body, run.seq)
    } catch (caught) {
      await fail()
      // Another request with the client id was first: its answer is also the answer of this one.
      const first = await earlierReply(store, actorId, headers.clientId)
      if (first) return first
      if (caught instanceof StaleError)
        throw await staleError(store, caught.model, caught.objectId, caught.version)
      throw caught
    }
  }

  async function poll(id: string) {
    const run = runs.get(id)
    if (!run) throw notFound(`Run ${id}`)
    await run.step?.()
    return json(200, { data: runResource(run) })
  }

  // --- history, undo and redo --------------------------------------------------------------

  /** The record of a change that is not at its logged version now, or undefined. */
  async function moved(changes: Change[], expected: (change: Change) => number | null) {
    const latest = new Map<string, Change>()
    for (const change of changes) latest.set(key(change), change)
    for (const change of latest.values()) {
      const row = await reverterOf(config, change.model).find(change.objectId)
      if ((row?.version ?? null) !== expected(change)) return { change, row }
    }
    return undefined
  }

  const loggedVersion = (change: Change) => (change.op === 'delete' ? null : change.versionAfter)

  async function entry(entryKeyValue: string, members: LoggedCommand[], state?: GroupState) {
    const last = members[members.length - 1] as LoggedCommand
    const current = state ?? (await store.groupState(entryKeyValue))
    const changes = members.flatMap(member => member.changes)
    const attributes: HistoryEntryAttributes = {
      seq: last.seq,
      command: last.command,
      scope: last.scope,
      group: last.group,
      actor: last.actor,
      createdAt: last.createdAt,
      undone: current.undone,
      undoable: current.undone ? false : !(await moved(changes, loggedVersion)),
      changes,
    }
    return { type: 'history-entries' as const, id: entryKeyValue, attributes }
  }

  async function history(q: URLSearchParams) {
    const scope = q.get('filter[scope]')
    if (!scope)
      throw new HttpError(422, [
        errorObject(422, 'invalid-arguments', 'filter[scope] is required', {
          source: { parameter: 'filter[scope]' },
        }),
      ])
    const start = offset(q)
    const { keys, more } = await store.historyPage(scope, start, size(q))
    const data = []
    for (const k of keys) data.push(await entry(k, await store.members(k)))
    let next: string | null = null
    if (more) {
      const params = new URLSearchParams({ 'filter[scope]': scope })
      params.set('page[size]', String(size(q)))
      params.set('page[cursor]', String(start + size(q)))
      next = `${mount}/history-entries?${params}`
    }
    return json(200, { data, links: { next } })
  }

  async function undoOrRedo(request: Request, undo: boolean) {
    const target = String(attributesOf(await readJson(request))['entry'] ?? '')
    const members = await store.members(target)
    if (members.length === 0) throw notFound(`History entry ${target}`)
    const state = await store.groupState(target)
    if (state.undone === undo)
      throw new HttpError(409, [
        errorObject(
          409,
          'not-writable',
          undo ? 'The entry is already undone' : 'The entry is not undone',
        ),
      ])
    const changes = members.flatMap(member => member.changes)
    const refused = await moved(
      changes,
      undo ? loggedVersion : change => state.undoVersions[key(change)] ?? null,
    )
    if (refused)
      throw await staleError(
        store,
        refused.change.model,
        refused.change.objectId,
        refused.row?.version ?? null,
      )
    const next: GroupState = { undone: undo, undoVersions: undo ? {} : state.undoVersions }
    await applyGroup(target, changes, next)
    return json(201, { data: await entry(target, members, next) })
  }

  /** Reverts (undo) or reapplies (redo) the changes of a group in one transaction. */
  async function applyGroup(target: string, changes: Change[], next: GroupState) {
    const undo = next.undone
    const tx = await store.open()
    try {
      await withCommand({ changes: null, client: tx.client, ifMatch: null }, async () => {
        for (const change of undo ? [...changes].reverse() : changes) {
          const version = await (undo ? revert(change) : reapply(change))
          if (undo) next.undoVersions[key(change)] = version
        }
      })
      await tx.setGroupState(target, next)
      await tx.commit()
    } catch (caught) {
      await tx.rollback()
      throw caught
    }
  }

  /** Reverts one change. Gives the version that the record has after it. */
  async function revert(change: Change): Promise<number | null> {
    const rows = reverterOf(config, change.model)
    if (change.op === 'create') {
      await rows.remove(change.objectId)
      return null
    }
    const current = await rows.find(change.objectId)
    const base = change.op === 'delete' ? (change.before as Row) : (current as Row)
    const version = (change.op === 'delete' ? (change.versionBefore ?? 0) : base.version) + 1
    await rows.put({ ...base, ...(change.op === 'update' ? change.before : {}), version })
    return version
  }

  async function reapply(change: Change): Promise<number | null> {
    const rows = reverterOf(config, change.model)
    const current = await rows.find(change.objectId)
    if (change.op === 'delete') {
      await rows.remove(change.objectId)
      return null
    }
    const base = change.op === 'create' ? (change.after as Row) : (current as Row)
    const version = (current?.version ?? 0) + 1
    await rows.put({ ...base, ...(change.op === 'update' ? change.after : {}), version })
    return version
  }

  // --- search and tokens ---------------------------------------------------------------------

  /** One search of the request: the index, its name and the checked query with the policy. */
  async function prepareSearch(user: Actor | null, item: unknown, n: number) {
    const attributes = attributesOf({ data: item })
    const name = String(attributes['index'] ?? '')
    const index = config.search?.[name]
    // Each object has a `constructor`, and it is not an index.
    if (!index?.schema)
      throw notFound(`Index ${name}`, { source: { pointer: `/data/${n}/attributes/index` } })
    if (!((await index.allowed?.(user)) ?? true)) throw forbidden()
    const query = checkQuery(index, attributes['query'], `/data/${n}/attributes/query`)
    const policy = index.filter?.(user)
    if (policy) query.filter = query.filter ? { and: [policy, query.filter] } : policy
    return { name: index.index ?? name, index, query }
  }

  async function searchResults(user: Actor | null, request: Request) {
    const body = await readJson(request)
    const items = Array.isArray(body?.['data']) ? (body['data'] as unknown[]) : []
    if (items.length === 0) throw invalid('/data', 'data is a list of searches')
    const searches = []
    for (const [n, item] of items.entries()) searches.push(await prepareSearch(user, item, n))
    let results
    try {
      results = await Promise.all(searches.map(s => s.index.provider.search(s.name, s.query)))
    } catch (caught) {
      if (!(caught instanceof SearchError)) throw caught
      const code = caught.kind === 'unsupported' ? 'unsupported' : 'invalid-arguments'
      throw new HttpError(422, [errorObject(422, code, caught.message)])
    }
    return json(200, { data: results.map(searchResource) })
  }

  async function searchTokens(user: Actor | null, request: Request) {
    const attributes = attributesOf(await readJson(request))
    const { tokens, provider, index } = tokenTarget(config.tokens, attributes)
    if (!((await tokens.allowed?.(user, provider, index)) ?? true)) throw forbidden()
    const expiresAt = Math.floor(Date.now() / 1000) + (tokens.ttl ?? 3600)
    const filter = tokens.filter(user, provider, index)
    return json(201, {
      data: {
        type: 'search-tokens',
        id: `${provider}:${index}:${user?.id ?? ''}`,
        attributes: {
          provider,
          index,
          token: mintToken(tokens, provider, index, filter, expiresAt),
          expiresAt: new Date(expiresAt * 1000).toISOString(),
        },
      },
    })
  }

  // --- routes ----------------------------------------------------------------------------------

  /** The routes. A handler gets the user, the request, the query string and the path match. */
  const routes: Route[] = [
    ['GET', /^\/commands$/, c => catalog(c.user, c.query)],
    ['GET', /^\/commands\/([^/]+)\/options$/, c => options(c.user, decoded(c.match), c.query)],
    ['POST', /^\/command-runs$/, c => runCommand(c.request, c.user)],
    ['GET', /^\/command-runs\/([^/]+)$/, c => poll(decoded(c.match))],
    ['GET', /^\/history-entries$/, c => history(c.query)],
    ['POST', /^\/(undos|redos)$/, c => undoOrRedo(c.request, c.match[1] === 'undos')],
    ['POST', /^\/search-results$/, c => searchResults(c.user, c.request)],
    ['POST', /^\/search-tokens$/, c => searchTokens(c.user, c.request)],
  ]

  return {
    config,
    fetch: request => handle(config, mount, routes, request),
    open,
    logged,
    toResponse,
  }
}

const isTokenProvider = (name: string): name is TokenProvider =>
  (TOKEN_PROVIDERS as readonly string[]).includes(name)

/** What a route handler gets. */
interface RouteCall {
  user: Actor | null
  request: Request
  query: URLSearchParams
  match: RegExpExecArray
}

type Route = [method: string, pattern: RegExp, handler: (call: RouteCall) => Promise<Response>]

/** Reverts one change of a failed write. */
async function compensateChange(config: ScribeServerConfig, change: Change) {
  const rows = reverterOf(config, change.model)
  if (change.op === 'create') await rows.remove(change.objectId)
  else if (change.op === 'delete') await rows.put(change.before as Row)
  else {
    const current = (await rows.find(change.objectId)) as Row
    await rows.put({ ...current, ...change.before, version: change.versionBefore ?? 0 })
  }
}

/** The 409 error of a record that changed. It names the last writer. */
async function staleError(
  store: CommandStore,
  model: string,
  objectId: string,
  version: number | null,
) {
  const last = await store.lastWrite(model, objectId)
  return new HttpError(409, [
    errorObject(409, 'stale', 'The record changed', {
      meta: { actor: last?.actor ?? null, seq: last?.seq ?? null, version },
    }),
  ])
}

/** The answer of an earlier run with the same client id, or null. */
async function earlierReply(
  store: CommandStore,
  actorId: string,
  clientId: string | null,
): Promise<Response | null> {
  const replay = clientId ? await store.replay(actorId, clientId) : null
  return replay ? replayResponse(replay) : null
}

/** Answers a request: the response of its route, or the error response. */
async function handle(
  config: ScribeServerConfig,
  mount: string,
  routes: Route[],
  request: Request,
): Promise<Response> {
  try {
    return await dispatch(config, mount, routes, request)
  } catch (caught) {
    return errorResponse(caught)
  }
}

/** Finds the route of a request and calls its handler. */
async function dispatch(
  config: ScribeServerConfig,
  mount: string,
  routes: Route[],
  request: Request,
): Promise<Response> {
  const url = new URL(request.url)
  if (!url.pathname.startsWith(`${mount}/`)) throw notFound(url.pathname)
  const path = url.pathname.slice(mount.length)
  const method = request.method.toUpperCase()
  const user = await config.user(request)
  for (const [routeMethod, pattern, handler] of routes) {
    const match = routeMethod === method ? pattern.exec(path) : null
    if (match) return handler({ user, request, query: url.searchParams, match })
  }
  throw notFound(`${method} ${path}`)
}

/** The first capture of a route match, decoded. */
function decoded(match: RegExpExecArray): string {
  try {
    return decodeURIComponent(match[1] ?? '')
  } catch {
    throw notFound(match[0])
  }
}

/** The checked provider and index of a token request. */
function tokenTarget(tokens: TokenConfig | undefined, attributes: Record<string, unknown>) {
  const provider = String(attributes['provider'] ?? '')
  const index = String(attributes['index'] ?? '')
  if (!tokens || !isTokenProvider(provider) || !tokens.keys[provider])
    throw notFound(`Token minting for ${provider}`)
  if (!tokens.indexes.includes(index)) throw notFound(`Index ${index}`)
  return { tokens, provider, index }
}

/** The resource of one search result. */
function searchResource(result: SearchResult, n: number) {
  return {
    type: 'search-results',
    id: String(n),
    attributes: {
      hits: result.hits.map(hit => ({
        id: hit.id,
        document: hit.document,
        score: hit.score,
        highlights: hit.highlights,
      })),
      total: result.total,
      totalExact: result.totalExact,
      page: result.page,
      perPage: result.perPage,
      facets: result.facets,
      tookMs: result.tookMs,
    },
  }
}

function newRun(
  id: string,
  command: CommandDefinition,
  args: Record<string, unknown>,
  context: Record<string, string>,
): Run {
  return {
    id,
    command: command.id,
    args,
    context,
    status: 'done',
    progress: null,
    result: null,
    seq: null,
    error: null,
  }
}

/** The context of a command run. `checkVersion` checks the `If-Match` version. */
function contextOf(base: Omit<RunContext, 'checkVersion'>): RunContext {
  return {
    ...base,
    checkVersion(model, row) {
      if (base.ifMatch !== null && row.version !== base.ifMatch)
        throw new StaleError(model, row.id, row.version)
    },
  }
}

/** The replay record of a command run. */
const replayOf = (status: number, body: string, seq: number | null) => ({
  status,
  body,
  contentType: MEDIA_TYPE,
  seq,
})

/** The response of a command run. */
function runResponse(status: number, body: string, seq: number | null): Response {
  return new Response(body, {
    status,
    headers: {
      'content-type': MEDIA_TYPE,
      ...(seq === null ? {} : { [HEADERS.seq]: String(seq) }),
    },
  })
}

/** Checks a list of field names of a query against the names that the index allows. */
function checkFieldList(names: unknown, allowedNames: readonly string[], at: string): void {
  if (names === undefined || names === false) return
  if (!Array.isArray(names)) throw invalid(at, 'a list of field names', 'Invalid query')
  for (const [i, name] of names.entries())
    if (!allowedNames.includes(String(name)))
      throw invalid(`${at}/${i}`, `the index has no field ${String(name)}`, 'Invalid query')
}

function checkSort(sorts: SearchQuery['sort'], sortable: readonly string[], pointer: string): void {
  if (sorts !== undefined && !Array.isArray(sorts))
    throw invalid(pointer, 'a list of sort fields', 'Invalid query')
  for (const [i, sort] of (sorts ?? []).entries())
    if (!['id', ...sortable].includes(sort?.field) || !['asc', 'desc'].includes(sort?.direction))
      throw invalid(
        `${pointer}/${i}`,
        `the index cannot sort by ${String(sort?.field)}`,
        'Invalid query',
      )
}

function checkPaging(query: SearchQuery, pointer: string): void {
  for (const name of ['page', 'perPage'] as const) {
    const n = query[name]
    if (n !== undefined && (!Number.isInteger(n) || n < 1 || (name === 'perPage' && n > 250)))
      throw invalid(`${pointer}/${name}`, `${name} is a positive integer`, 'Invalid query')
  }
}

/** Checks the vector and the ratio of a query. */
function checkSemantic(semantic: unknown, pointer: string): void {
  if (semantic === undefined || semantic === null) return
  if (typeof semantic !== 'object') throw invalid(pointer, 'semantic is an object', 'Invalid query')
  const { vector, ratio } = semantic as { vector?: unknown; ratio?: unknown }
  if (!isMissing(vector) && !isNumberList(vector))
    throw invalid(`${pointer}/vector`, 'vector is a list of numbers', 'Invalid query')
  if (!isMissing(ratio) && !(typeof ratio === 'number' && ratio >= 0 && ratio <= 1))
    throw invalid(`${pointer}/ratio`, 'ratio is a number from 0 to 1', 'Invalid query')
}

const isMissing = (value: unknown) => value === undefined || value === null
const isNumberList = (value: unknown) =>
  Array.isArray(value) && value.every(item => typeof item === 'number')

/** Checks a query of the search endpoint against the fields of the index. */
function checkQuery(index: SearchIndexConfig, value: unknown, pointer: string): SearchQuery {
  if (!value || typeof value !== 'object')
    throw invalid(pointer, 'query is an object', 'Invalid query')
  const query = { ...(value as SearchQuery) }
  if (typeof query.q !== 'string') throw invalid(`${pointer}/q`, 'q is a string', 'Invalid query')
  const { searchable, facets = [], sortable = [] } = index.schema
  const known = new Set(['id', ...searchable, ...facets, ...sortable])
  checkFieldList(query.facets, facets, `${pointer}/facets`)
  checkFieldList(query.fields, searchable, `${pointer}/fields`)
  checkFieldList(query.highlight, searchable, `${pointer}/highlight`)
  checkSort(query.sort, sortable, `${pointer}/sort`)
  checkPaging(query, pointer)
  checkSemantic(query.semantic, `${pointer}/semantic`)
  if (query.filter) checkFilter(query.filter, known, `${pointer}/filter`)
  return query
}

const FILTER_OPS = ['eq', 'neq', 'in', 'nin', 'lt', 'lte', 'gt', 'gte']

/** Checks a filter that is not `and`, `or` or `not`: a field, an operator and a value. */
function checkLeaf(filter: Filter, known: Set<string>, pointer: string): void {
  if (!('field' in filter) || !known.has(filter.field))
    throw invalid(
      `${pointer}/field`,
      `the index has no field ${String((filter as { field?: unknown }).field)}`,
      'Invalid query',
    )
  if (!FILTER_OPS.includes(filter.op))
    throw invalid(`${pointer}/op`, `no operator ${String(filter.op)}`, 'Invalid query')
  if ((filter.op === 'in' || filter.op === 'nin') !== Array.isArray(filter.value))
    throw invalid(
      `${pointer}/value`,
      'in and nin take a list, other operators a value',
      'Invalid query',
    )
  const values: unknown[] = Array.isArray(filter.value) ? filter.value : [filter.value]
  if (!values.every(isParameter))
    throw invalid(`${pointer}/value`, 'a value is a text, a number or a boolean', 'Invalid query')
}

/** Postgres takes no null character in a text. An object or a nested list is no value. */
const isParameter = (value: unknown) =>
  typeof value === 'string' ? !value.includes('\0') : value === null || typeof value !== 'object'

/** The filters of an `and` or an `or`. */
function groupOf(filters: unknown, pointer: string): Filter[] {
  if (!Array.isArray(filters)) throw invalid(pointer, 'a list of filters', 'Invalid query')
  return filters
}

function checkFilter(filter: Filter, known: Set<string>, pointer: string): void {
  if (!filter || typeof filter !== 'object') throw invalid(pointer, 'a filter', 'Invalid query')
  // One call of forEach for each level, so a deep filter uses no more of the stack than before.
  if ('and' in filter)
    return groupOf(filter.and, `${pointer}/and`).forEach((f, i) =>
      checkFilter(f, known, `${pointer}/and/${i}`),
    )
  if ('or' in filter)
    return groupOf(filter.or, `${pointer}/or`).forEach((f, i) =>
      checkFilter(f, known, `${pointer}/or/${i}`),
    )
  if ('not' in filter) return checkFilter(filter.not, known, `${pointer}/not`)
  checkLeaf(filter, known, pointer)
}
