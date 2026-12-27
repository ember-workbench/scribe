import {
  HEADERS,
  MEDIA_TYPE,
  readCommandHeaders,
  type Change,
  type CommandResource,
  type ErrorObject,
  type HistoryEntryAttributes,
  type RunStatus,
} from '@scribe-ts/protocol'
import { SearchError, type Filter, type SearchQuery } from '@scribe-ts/core'
import { checkSchema } from './schema'
import { mintToken } from './tokens'
import { FakeStore, StaleError, staleError, type Row } from './store'
import type {
  FakeCommand,
  FakeSearchIndex,
  FakeServerConfig,
  JobStep,
  TokenProvider,
} from './types'

interface LoggedCommand {
  seq: number
  command: string
  scope: string
  group: string | null
  actor: string
  /** The context that the policy hook of an undo by another user gets. */
  context: Record<string, string>
  createdAt: string
  changes: Change[]
}

interface GroupState {
  undone: boolean
  /** The versions that the last undo wrote, for the check of a redo. Key: `model:id`. */
  undoVersions: Map<string, number | null>
}

interface Run {
  id: string
  /** The user that started the run. Only this user gets it. */
  user: string
  command: string
  args: Record<string, unknown>
  context: Record<string, string>
  status: RunStatus
  progress: number | null
  result: unknown
  seq: number | null
  job: JobStep[]
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly errors: ErrorObject[],
  ) {
    super(errors[0]?.title ?? 'error')
  }
}

const error = (
  status: number,
  code: ErrorObject['code'],
  title: string,
  extra: Partial<ErrorObject> = {},
): ErrorObject => ({
  status: String(status),
  code,
  title,
  ...extra,
})

const notFound = (what: string) =>
  new HttpError(404, [error(404, 'not-found', `${what} does not exist`)])

const forbidden = () => new HttpError(403, [error(403, 'forbidden', 'Not allowed')])

/**
 * True when the command has no policy hook, or when its hook gives `true`. The fake server takes no
 * other value: it is the least that docs/protocol.md asks for ("The policy hooks").
 */
const permits = (command: FakeCommand, user: string, context: Record<string, string>): boolean =>
  command.allowed == null || command.allowed(user, context) === true

/**
 * An in-memory command server that speaks the command protocol (docs/protocol.md). Its
 * `fetch` takes a `Request` and gives a `Response`, so a test or a demo uses it in place of a
 * real server. It passes the command suite of `@scribe-ts/conformance` with `conformanceApp()`.
 */
export class FakeCommandServer {
  readonly store = new FakeStore()
  private log: LoggedCommand[] = []
  private groups = new Map<string, GroupState>()
  private runs = new Map<string, Run>()
  private retries = new Map<string, { status: number; body: unknown; seq: number | null }>()
  private seq = 0
  private runCount = 0
  private readonly mount: string

  constructor(private readonly config: FakeServerConfig) {
    this.mount = (config.mount ?? '/scribe').replace(/\/$/, '')
    this.reset()
  }

  /** Puts the store and the log back to the seed. */
  reset(): void {
    this.store.clear()
    this.log = []
    this.groups.clear()
    this.runs.clear()
    this.retries.clear()
    this.seq = 0
    this.runCount = 0
    this.config.seed?.(this.store)
  }

  fetch = async (request: Request): Promise<Response> => {
    try {
      return await this.route(request)
    } catch (caught) {
      if (caught instanceof HttpError) return this.json(caught.status, { errors: caught.errors })
      const detail = caught instanceof Error ? caught.message : String(caught)
      return this.json(500, {
        errors: [error(500, 'command-failed', 'The command failed', { detail })],
      })
    }
  }

  private async route(request: Request): Promise<Response> {
    const url = new URL(request.url)
    if (!url.pathname.startsWith(this.mount)) throw notFound(url.pathname)
    const path = url.pathname.slice(this.mount.length) || '/'
    const user =
      (this.config.testRoutes && request.headers.get('x-test-user')) ||
      this.config.defaultUser ||
      'ada'
    const q = url.searchParams
    const method = request.method.toUpperCase()

    if (method === 'POST' && path === '/test/reset' && this.config.testRoutes) {
      this.reset()
      return new Response(null, { status: 204 })
    }
    if (method === 'GET' && path === '/commands') return this.catalog(user, q)
    const options = /^\/commands\/([^/]+)\/options$/.exec(path)
    if (method === 'GET' && options?.[1])
      return this.options(user, decodeURIComponent(options[1]), q)
    if (method === 'POST' && path === '/command-runs') return this.run(user, request)
    const runPath = /^\/command-runs\/([^/]+)$/.exec(path)
    if (method === 'GET' && runPath?.[1]) return this.poll(user, decodeURIComponent(runPath[1]))
    if (method === 'GET' && path === '/history-entries') return this.history(user, q)
    if (method === 'POST' && (path === '/undos' || path === '/redos'))
      return this.undoOrRedo(user, request, path === '/undos')
    if (method === 'POST' && path === '/search-results') return this.searchResults(user, request)
    if (method === 'POST' && path === '/search-tokens') return this.searchTokens(user, request)
    throw notFound(`${method} ${path}`)
  }

  // --- catalog and options ---------------------------------------------------------------

  private catalog(user: string, q: URLSearchParams): Response {
    const filter = q.get('filter[context]')
    const have =
      filter === null
        ? null
        : filter
            .split(',')
            .map(key => key.trim())
            .filter(Boolean)
    const data = this.config.commands
      .filter(command => permits(command, user, {}))
      .filter(command => have === null || (command.needs ?? []).every(key => have.includes(key)))
      .map(command => this.resource(command))
    return this.json(200, { data })
  }

  private resource(command: FakeCommand): CommandResource {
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

  private options(user: string, id: string, q: URLSearchParams): Response {
    const command = this.command(id)
    if (!permits(command, user, {})) throw forbidden()
    const step = q.get('filter[step]') ?? ''
    const text = q.get('filter[q]') ?? ''
    const all = command.options?.(step, text, this.store) ?? []
    const { page, next } = this.page(all, q, cursor => {
      const params = new URLSearchParams({ 'filter[step]': step, 'filter[q]': text })
      params.set('page[size]', String(this.size(q)))
      params.set('page[cursor]', cursor)
      return `${this.mount}/commands/${encodeURIComponent(id)}/options?${params}`
    })
    const data = page.map((attributes, index) => ({
      type: 'command-options',
      id: `${id}:${step}:${attributes.value}:${index}`,
      attributes,
    }))
    return this.json(200, { data, links: { next } })
  }

  // --- runs --------------------------------------------------------------------------------

  private async run(user: string, request: Request): Promise<Response> {
    const body = (await request.json().catch(() => null)) as {
      data?: {
        attributes?: {
          command?: string
          arguments?: Record<string, unknown>
          context?: Record<string, string>
        }
      }
    } | null
    const attributes = body?.data?.attributes ?? {}
    const command = this.command(String(attributes.command ?? ''))
    const context = attributes.context ?? {}
    const args = attributes.arguments ?? {}
    if (!permits(command, user, context)) throw forbidden()
    const missing = (command.needs ?? []).filter(key => !context[key])
    if (missing.length > 0)
      throw new HttpError(422, [
        error(422, 'invalid-arguments', 'Missing context', {
          detail: `The command needs ${missing.join(', ')}.`,
          source: { pointer: '/data/attributes/context' },
        }),
      ])
    const problems = checkSchema(command.arguments ?? { type: 'object' }, args)
    if (problems.length > 0)
      throw new HttpError(
        422,
        problems.map(problem =>
          error(422, 'invalid-arguments', 'Invalid argument', {
            detail: `${problem.path.slice(1) || 'arguments'} ${problem.detail}`,
            source: { pointer: `/data/attributes/arguments${problem.path}` },
          }),
        ),
      )
    const headers = readCommandHeaders(name => request.headers.get(name))
    if (!headers.ok) throw new HttpError(400, headers.errors)
    const { group, clientId, ifMatch } = headers.value

    const retryKey = clientId ? `${user}:${clientId}` : null
    const previous = retryKey ? this.retries.get(retryKey) : undefined
    if (previous) return this.json(200, previous.body, previous.seq)

    const run: Run = {
      id: `r${++this.runCount}`,
      user,
      command: command.id,
      args,
      context,
      status: 'done',
      progress: null,
      result: null,
      seq: null,
      job: [],
    }
    this.store.recording = []
    let outcome
    try {
      outcome = command.run?.({ args, context, user, ifMatch, store: this.store }) ?? {}
    } catch (caught) {
      this.rollback(this.store.recording)
      this.store.recording = null
      if (caught instanceof StaleError) throw this.stale(user, caught, 'The record changed')
      throw caught
    }
    const changes = this.store.recording
    this.store.recording = null
    if (changes.length > 0) {
      const scope = headers.value.command?.scope ?? this.config.scopeOf?.(command, context) ?? null
      run.seq = this.append({
        command: command.id,
        scope: scope ?? '',
        group,
        actor: user,
        // A run with no client id has no context, as in the real servers (docs/protocol.md).
        context: clientId ? context : {},
        changes,
      })
    }
    let status = 201
    if ('job' in outcome) {
      run.job = [...outcome.job]
      run.status = 'queued'
      status = 202
    } else run.result = outcome.result ?? null
    this.runs.set(run.id, run)
    const document = { data: this.runResource(run) }
    if (retryKey) this.retries.set(retryKey, { status, body: document, seq: run.seq })
    return this.json(status, document, run.seq)
  }

  private poll(user: string, id: string): Response {
    const run = this.runs.get(id)
    if (run?.user !== user) throw notFound(`Run ${id}`)
    const step = run.job.shift()
    if (step) {
      run.status = step.status
      run.progress = step.progress ?? null
      if (step.result !== undefined) run.result = step.result
    }
    return this.json(200, { data: this.runResource(run) })
  }

  private runResource(run: Run) {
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
        error: null,
      },
    }
  }

  // --- log, history, undo --------------------------------------------------------------------

  private append(entry: Omit<LoggedCommand, 'seq' | 'createdAt'>): number {
    const seq = ++this.seq
    this.log.push({ ...entry, seq, createdAt: new Date(0).toISOString() })
    const { actor, scope } = entry
    for (const change of entry.changes)
      this.store.lastWrites.set(this.store.key(change.model, change.objectId), {
        actor,
        seq,
        scope,
      })
    return seq
  }

  /** True when the user may read a log row: an own one, or one in a scope that the app permits. */
  private reads(user: string, row: { actor: string; scope: string }): boolean {
    return row.actor === user || this.config.readsAllHistory?.(user, row.scope) === true
  }

  /** The 409 `stale` error. It names the last writer only when the user may read that log row. */
  private stale(user: string, { meta, scope }: StaleError, title: string): HttpError {
    const visible = this.reads(user, { actor: meta.actor?.id ?? '', scope: scope ?? '' })
    return new HttpError(409, [
      error(409, 'stale', title, {
        meta: visible ? { ...meta } : { actor: null, seq: null, version: meta.version },
      }),
    ])
  }

  private groupKey(command: LoggedCommand): string {
    return command.group ?? `seq-${command.seq}`
  }

  private groupState(key: string): GroupState {
    let state = this.groups.get(key)
    if (!state) this.groups.set(key, (state = { undone: false, undoVersions: new Map() }))
    return state
  }

  private members(key: string): LoggedCommand[] {
    return this.log.filter(command => this.groupKey(command) === key)
  }

  /** The entries of a scope, newest first, with the log rows that the user may read. */
  private entries(user: string, scope: string) {
    const rows = this.log.filter(row => row.scope === scope && this.reads(user, row))
    const keys = new Set(rows.reverse().map(row => this.groupKey(row)))
    return [...keys].map(key => {
      const members = this.members(key)
      const readable = members.filter(row => this.reads(user, row))
      return this.entry(key, readable, readable.length === members.length)
    })
  }

  /** A history entry. `whole` is false when the user may not read each log row of the entry. */
  private entry(key: string, members: LoggedCommand[], whole = true) {
    const last = members[members.length - 1] as LoggedCommand
    const state = this.groupState(key)
    const changes = members.flatMap(member => member.changes)
    const attributes: HistoryEntryAttributes = {
      seq: last.seq,
      command: last.command,
      scope: last.scope,
      group: last.group,
      actor: { id: last.actor },
      createdAt: last.createdAt,
      undone: state.undone,
      undoable: whole && !state.undone && this.atLogged(changes),
      changes,
    }
    return { type: 'history-entries' as const, id: key, attributes }
  }

  /** True when each record is still at the version that the log wrote. */
  private atLogged(changes: Change[]): boolean {
    return this.latestChanges(changes).every(change => {
      const row = this.store.get(change.model, change.objectId)
      return change.op === 'delete' ? row === undefined : row?.version === change.versionAfter
    })
  }

  /** The last change of each record in a list of changes. */
  private latestChanges(changes: Change[]): Change[] {
    const latest = new Map<string, Change>()
    for (const change of changes) latest.set(this.store.key(change.model, change.objectId), change)
    return [...latest.values()]
  }

  private history(user: string, q: URLSearchParams): Response {
    const scope = q.get('filter[scope]')
    if (!scope)
      throw new HttpError(422, [
        error(422, 'invalid-arguments', 'filter[scope] is required', {
          source: { parameter: 'filter[scope]' },
        }),
      ])
    const { page, next } = this.page(this.entries(user, scope), q, cursor => {
      const params = new URLSearchParams({ 'filter[scope]': scope })
      params.set('page[size]', String(this.size(q)))
      params.set('page[cursor]', cursor)
      return `${this.mount}/history-entries?${params}`
    })
    return this.json(200, { data: page, links: { next } })
  }

  private async undoOrRedo(user: string, request: Request, undo: boolean): Promise<Response> {
    const body = (await request.json().catch(() => null)) as {
      data?: { attributes?: { entry?: string } }
    } | null
    const key = String(body?.data?.attributes?.entry ?? '')
    const members = this.revertible(user, key)
    const state = this.groupState(key)
    if (state.undone === undo)
      throw new HttpError(409, [
        error(
          409,
          'not-writable',
          undo ? 'The entry is already undone' : 'The entry is not undone',
        ),
      ])
    const changes = members.flatMap(member => member.changes)
    if (undo) {
      if (!this.atLogged(changes)) throw this.staleFor(user, changes)
      for (const change of [...changes].reverse()) this.revert(change, state)
    } else {
      for (const change of this.latestChanges(changes)) {
        const row = this.store.get(change.model, change.objectId)
        const expected = state.undoVersions.get(this.store.key(change.model, change.objectId))
        if ((row?.version ?? null) !== (expected ?? null)) throw this.staleFor(user, changes)
      }
      for (const change of changes) this.reapply(change)
    }
    state.undone = undo
    return this.json(201, { data: this.entry(key, members) })
  }

  /** The log rows of an entry that the user may undo and redo. Else 404 or 403. */
  private revertible(user: string, key: string): LoggedCommand[] {
    const members = this.members(key)
    if (members.length === 0) throw notFound(`History entry ${key}`)
    if (!members.every(row => this.reads(user, row) && this.mayRevert(user, row))) throw forbidden()
    return members
  }

  /**
   * The policy hook of a command for an undo or a redo. For a run of another user, the hook gets
   * the context of that run. A command that is not in the catalog has no hook.
   */
  private mayRevert(user: string, row: LoggedCommand): boolean {
    const command = this.config.commands.find(c => c.id === row.command)
    return !command || permits(command, user, row.actor === user ? {} : row.context)
  }

  private staleFor(user: string, changes: Change[]): HttpError {
    const moved = this.latestChanges(changes).find(change => {
      const row = this.store.get(change.model, change.objectId)
      return change.op === 'delete' ? row !== undefined : row?.version !== change.versionAfter
    })
    const last = moved
      ? this.store.lastWrites.get(this.store.key(moved.model, moved.objectId))
      : undefined
    const row = moved ? this.store.get(moved.model, moved.objectId) : undefined
    const caught = staleError(last, row?.version ?? null)
    return this.stale(user, caught, 'A record changed after this entry')
  }

  private revert(change: Change, state: GroupState): void {
    const key = this.store.key(change.model, change.objectId)
    const current = this.store.get(change.model, change.objectId)
    if (change.op === 'create') {
      this.store.remove(change.model, change.objectId)
      state.undoVersions.set(key, null)
      return
    }
    if (change.op === 'delete') {
      const row = { ...(change.before as Row), version: (change.versionBefore ?? 0) + 1 }
      this.store.put(change.model, row)
      state.undoVersions.set(key, row.version)
      return
    }
    const row = { ...(current as Row), ...change.before, version: (current?.version ?? 0) + 1 }
    this.store.put(change.model, row)
    state.undoVersions.set(key, row.version)
  }

  private reapply(change: Change): void {
    const current = this.store.get(change.model, change.objectId)
    if (change.op === 'delete') {
      this.store.remove(change.model, change.objectId)
      return
    }
    const base = change.op === 'create' ? (change.after as Row) : (current as Row)
    this.store.put(change.model, {
      ...base,
      ...(change.op === 'update' ? change.after : {}),
      version: (current?.version ?? 0) + 1,
    })
  }

  /** Undoes the changes of a run that failed, newest first. */
  private rollback(changes: Change[] | null): void {
    for (const change of [...(changes ?? [])].reverse()) {
      if (change.op === 'create') this.store.remove(change.model, change.objectId)
      else if (change.op === 'delete') this.store.put(change.model, change.before as Row)
      else {
        const current = this.store.get(change.model, change.objectId) as Row
        this.store.put(change.model, {
          ...current,
          ...change.before,
          version: change.versionBefore ?? current.version,
        })
      }
    }
  }

  // --- search ------------------------------------------------------------------------------

  private async searchResults(user: string, request: Request): Promise<Response> {
    const body = (await request.json().catch(() => null)) as { data?: unknown } | null
    const items = Array.isArray(body?.data) ? (body.data as unknown[]) : []
    if (items.length === 0)
      throw new HttpError(422, [
        error(422, 'invalid-arguments', 'data is a list of searches', {
          source: { pointer: '/data' },
        }),
      ])
    const searches = items.map((item, n) => {
      const attributes = ((item as { attributes?: unknown } | null)?.attributes ?? {}) as {
        index?: unknown
        query?: unknown
      }
      const name = String(attributes.index ?? '')
      const index = this.config.search?.[name]
      if (!index)
        throw new HttpError(404, [
          error(404, 'not-found', `Index ${name} does not exist`, {
            source: { pointer: `/data/${n}/attributes/index` },
          }),
        ])
      if (index.allowed != null && index.allowed(user) !== true) throw forbidden()
      const query = checkQuery(index, attributes.query, `/data/${n}/attributes/query`)
      const policy = index.filter?.(user)
      if (policy) query.filter = query.filter ? { and: [policy, query.filter] } : policy
      return { name, index, query }
    })
    let results
    try {
      results = await Promise.all(searches.map(s => s.index.provider.search(s.name, s.query)))
    } catch (caught) {
      if (!(caught instanceof SearchError)) throw caught
      if (caught.kind === 'unsupported')
        throw new HttpError(422, [error(422, 'unsupported', caught.message)])
      throw new HttpError(422, [error(422, 'invalid-arguments', caught.message)])
    }
    const data = results.map((result, n) => ({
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
    }))
    return this.json(200, { data })
  }

  private async searchTokens(user: string, request: Request): Promise<Response> {
    const body = (await request.json().catch(() => null)) as {
      data?: { attributes?: { provider?: unknown; index?: unknown } }
    } | null
    const provider = String(body?.data?.attributes?.provider ?? '')
    const index = String(body?.data?.attributes?.index ?? '')
    const tokens = this.config.tokens
    if (!tokens || !isTokenProvider(provider) || !tokens.keys[provider])
      throw notFound(`Token minting for ${provider}`)
    if (!tokens.indexes.includes(index)) throw notFound(`Index ${index}`)
    if (tokens.allowed != null && tokens.allowed(user, provider, index) !== true) throw forbidden()
    const expiresAt = Math.floor(Date.now() / 1000) + (tokens.ttl ?? 3600)
    const token = await mintToken(tokens, provider, index, user, expiresAt)
    return this.json(201, {
      data: {
        type: 'search-tokens',
        id: `${provider}:${index}:${user}`,
        attributes: {
          provider,
          index,
          token,
          expiresAt: new Date(expiresAt * 1000).toISOString(),
        },
      },
    })
  }

  // --- helpers ------------------------------------------------------------------------------

  private command(id: string): FakeCommand {
    const command = this.config.commands.find(c => c.id === id)
    if (!command) throw notFound(`Command ${id}`)
    return command
  }

  private size(q: URLSearchParams): number {
    const size = Number(q.get('page[size]') ?? 20)
    return Number.isInteger(size) && size > 0 ? Math.min(size, 100) : 20
  }

  private page<T>(
    all: T[],
    q: URLSearchParams,
    link: (cursor: string) => string,
  ): { page: T[]; next: string | null } {
    const size = this.size(q)
    const start = Number(q.get('page[cursor]') ?? 0) || 0
    const page = all.slice(start, start + size)
    const next = start + size < all.length ? link(String(start + size)) : null
    return { page, next }
  }

  private json(status: number, body: unknown, seq: number | null = null): Response {
    const headers = new Headers({ 'content-type': MEDIA_TYPE })
    if (seq !== null) headers.set(HEADERS.seq, String(seq))
    return new Response(JSON.stringify(body), { status, headers })
  }
}

const TOKEN_PROVIDERS: readonly string[] = ['typesense', 'meilisearch', 'algolia']
const isTokenProvider = (name: string): name is TokenProvider => TOKEN_PROVIDERS.includes(name)

const invalid = (pointer: string, detail: string) =>
  new HttpError(422, [
    error(422, 'invalid-arguments', 'Invalid query', { detail, source: { pointer } }),
  ])

/** Checks a query of the search endpoint against the fields of the index. */
function checkQuery(index: FakeSearchIndex, value: unknown, pointer: string): SearchQuery {
  if (!value || typeof value !== 'object') throw invalid(pointer, 'query is an object')
  const query = { ...(value as SearchQuery) }
  if (typeof query.q !== 'string') throw invalid(`${pointer}/q`, 'q is a string')
  const { searchable, facets = [], sortable = [] } = index.schema
  const known = new Set(['id', ...searchable, ...facets, ...sortable])
  const check = (names: unknown, allowed: readonly string[], at: string) => {
    if (names === undefined || names === false) return
    if (!Array.isArray(names)) throw invalid(at, 'a list of field names')
    for (const [i, name] of names.entries())
      if (!allowed.includes(String(name)))
        throw invalid(`${at}/${i}`, `the index has no field ${String(name)}`)
  }
  check(query.facets, facets, `${pointer}/facets`)
  check(query.fields, searchable, `${pointer}/fields`)
  check(query.highlight, searchable, `${pointer}/highlight`)
  for (const [i, sort] of (query.sort ?? []).entries())
    if (!['id', ...sortable].includes(sort.field) || !['asc', 'desc'].includes(sort.direction))
      throw invalid(`${pointer}/sort/${i}`, `the index cannot sort by ${sort.field}`)
  if (query.filter) checkFilter(query.filter, known, `${pointer}/filter`)
  return query
}

function checkFilter(filter: Filter, known: Set<string>, pointer: string): void {
  if ('and' in filter)
    return filter.and.forEach((f, i) => checkFilter(f, known, `${pointer}/and/${i}`))
  if ('or' in filter)
    return filter.or.forEach((f, i) => checkFilter(f, known, `${pointer}/or/${i}`))
  if ('not' in filter) return checkFilter(filter.not, known, `${pointer}/not`)
  if (!known.has(filter.field))
    throw invalid(`${pointer}/field`, `the index has no field ${filter.field}`)
}
