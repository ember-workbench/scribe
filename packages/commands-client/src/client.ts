import {
  HEADERS,
  MEDIA_TYPE,
  formatCommandHeader,
  type CommandOptionResource,
  type CommandResource,
  type CommandRunResource,
  type ErrorObject,
  type HistoryEntryResource,
  type StaleMeta,
} from '@scribe-ts/protocol'

/** A `fetch` that takes one `Request`, as the fake command server and a WarpDrive fetch do. */
export type RequestFetch = (request: Request) => Promise<Response>

export interface CommandsClientOptions {
  /** The mount path of the command server, for example `https://api.example.com/scribe`. */
  baseUrl: string
  /** The default is the global `fetch`. A test gives the `fetch` of the fake server. */
  fetch?: RequestFetch
  /** Extra headers for each request, for example the auth header of the host. */
  headers?: () => Record<string, string>
  /** The wait between two polls of a job. The default doubles from 250 ms to 5 s. */
  backoff?: { first?: number; max?: number }
  /** Waits `ms` milliseconds. Tests give a function that does not wait. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
}

/** An error answer of the command server. */
export class CommandError extends Error {
  override readonly name = 'CommandError'

  constructor(
    readonly status: number,
    readonly errors: ErrorObject[],
  ) {
    super(errors[0]?.detail ?? errors[0]?.title ?? `The server answered ${status}`)
  }

  /** The code of the first error, for example `stale`. */
  get code(): ErrorObject['code'] | null {
    return this.errors[0]?.code ?? null
  }

  /** The meta of a 409 `stale` error, or null. */
  get stale(): StaleMeta | null {
    return this.code === 'stale' ? ((this.errors[0]?.meta ?? null) as StaleMeta | null) : null
  }
}

export interface OptionsPage {
  options: CommandOptionResource[]
  /** The link of the next page, or null on the last page. */
  next: string | null
}

export interface HistoryPage {
  entries: HistoryEntryResource[]
  next: string | null
}

export interface RunInput {
  command: string
  arguments?: Record<string, unknown>
  context?: Record<string, string>
  /** `<kind>:<id>`. The server logs the write in this scope. */
  scope?: string | null
  /** A UUID. Commands with the same group are one history entry. */
  group?: string | null
  /** A UUID. The default is a new one, so a retry of this call applies nothing twice. */
  clientId?: string
  /** The version of the record that the command changes. */
  ifMatch?: number | null
}

export interface RunOutcome {
  /** 201 for a fast command, 202 for a job, 200 for a retry. */
  status: number
  run: CommandRunResource
  /** `X-Command-Seq`: the sequence number of the log row, or null. */
  seq: number | null
}

export interface WaitOptions {
  signal?: AbortSignal
  /** Called with each poll answer. */
  onProgress?: (run: CommandRunResource) => void
}

export type CommandsClient = ReturnType<typeof createCommandsClient>

const sleeper = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer)
      reject(signal?.reason)
    }
    const timer = setTimeout(() => {
      // A job can poll many times on one signal, so each sleep takes its listener away.
      signal?.removeEventListener('abort', stop)
      resolve()
    }, ms)
    signal?.addEventListener('abort', stop, { once: true })
  })

const finished = (run: CommandRunResource) =>
  run.attributes.status === 'done' || run.attributes.status === 'failed'

/** Writes the `If-Match` value of a version. */
export const ifMatchValue = (version: number) => `"${version}"`

/**
 * The client of the command protocol (docs/protocol.md): the catalog, step options with pages,
 * runs and jobs, history, undo and redo.
 */
export function createCommandsClient(options: CommandsClientOptions) {
  const send: RequestFetch = options.fetch ?? (request => globalThis.fetch(request))
  const sleep = options.sleep ?? sleeper
  const base = options.baseUrl.replace(/\/$/, '')
  // A relative base (`/scribe`) resolves against the page, as `fetch` does in a browser.
  const origin = globalThis.location?.href ?? 'http://localhost/'
  const url = (path: string) => new URL(path, new URL(`${base}/`, origin)).href
  const route = (path: string) => new URL(`${base}${path}`, origin).href

  async function request<T>(
    href: string,
    init: RequestInit = {},
  ): Promise<{ body: T; response: Response }> {
    const headers = new Headers(init.headers)
    headers.set('accept', MEDIA_TYPE)
    if (init.body) headers.set('content-type', MEDIA_TYPE)
    for (const [name, value] of Object.entries(options.headers?.() ?? {})) headers.set(name, value)
    const response = await send(new Request(href, { ...init, headers }))
    const body = (await response.json().catch(() => null)) as T & { errors?: ErrorObject[] }
    // Each answer of the protocol is a document, so a 200 with no JSON is also an error.
    if (!response.ok || !body) throw new CommandError(response.status, body?.errors ?? [])
    return { body, response }
  }

  const get = async <T>(href: string) => (await request<T>(href)).body
  const post = <T>(path: string, data: unknown, headers: Record<string, string> = {}) =>
    request<T>(route(path), { method: 'POST', headers, body: JSON.stringify({ data }) })

  type Paged<D> = { data: D[]; links?: { next?: string | null } }
  const optionsPage = async (href: string): Promise<OptionsPage> => {
    const body = await get<Paged<CommandOptionResource>>(href)
    return { options: body.data, next: body.links?.next ?? null }
  }
  const historyPage = async (href: string): Promise<HistoryPage> => {
    const body = await get<Paged<HistoryEntryResource>>(href)
    return { entries: body.data, next: body.links?.next ?? null }
  }

  const client = {
    /** The commands that the user may run. With `context`, only those whose needs it has. */
    async catalog({ context }: { context?: string[] } = {}): Promise<CommandResource[]> {
      const query = context
        ? `?${new URLSearchParams({ 'filter[context]': context.join(',') })}`
        : ''
      return (await get<{ data: CommandResource[] }>(route(`/commands${query}`))).data
    },

    /** One page of options of a step. */
    options(
      command: string,
      step: string,
      { q = '', size }: { q?: string; size?: number } = {},
    ): Promise<OptionsPage> {
      const params = new URLSearchParams({ 'filter[step]': step, 'filter[q]': q })
      if (size) params.set('page[size]', String(size))
      return optionsPage(route(`/commands/${encodeURIComponent(command)}/options?${params}`))
    },

    /** The next page of options, from `links.next`. */
    more(next: string): Promise<OptionsPage> {
      return optionsPage(url(next))
    },

    /** Runs a command. A job answers 202: give its run to `wait()`. */
    async run(input: RunInput): Promise<RunOutcome> {
      const headers: Record<string, string> = {
        [HEADERS.clientId]: input.clientId ?? crypto.randomUUID(),
      }
      if (input.scope)
        headers[HEADERS.command] = formatCommandHeader({ id: input.command, scope: input.scope })
      if (input.group) headers[HEADERS.group] = input.group
      if (input.ifMatch !== undefined && input.ifMatch !== null)
        headers[HEADERS.ifMatch] = ifMatchValue(input.ifMatch)
      const { body, response } = await post<{ data: CommandRunResource }>(
        '/command-runs',
        {
          type: 'command-runs',
          attributes: {
            command: input.command,
            arguments: input.arguments ?? {},
            context: input.context ?? {},
          },
        },
        headers,
      )
      const seq = response.headers.get(HEADERS.seq)
      return { status: response.status, run: body.data, seq: seq === null ? null : Number(seq) }
    },

    /** The run now. */
    async job(id: string): Promise<CommandRunResource> {
      return (
        await get<{ data: CommandRunResource }>(route(`/command-runs/${encodeURIComponent(id)}`))
      ).data
    },

    /** Polls a run, with backoff, until it is `done` or `failed`. */
    async wait(
      run: CommandRunResource,
      { signal, onProgress }: WaitOptions = {},
    ): Promise<CommandRunResource> {
      let delay = options.backoff?.first ?? 250
      const max = options.backoff?.max ?? 5000
      let current = run
      while (!finished(current)) {
        signal?.throwIfAborted()
        await sleep(delay, signal)
        signal?.throwIfAborted()
        delay = Math.min(delay * 2, max)
        current = await client.job(current.id)
        onProgress?.(current)
      }
      return current
    },

    /** One page of the history of a scope, newest first. */
    history(scope: string, { size }: { size?: number } = {}): Promise<HistoryPage> {
      const params = new URLSearchParams({ 'filter[scope]': scope })
      if (size) params.set('page[size]', String(size))
      return historyPage(route(`/history-entries?${params}`))
    },

    /** The next page of history, from `links.next`. */
    moreHistory(next: string): Promise<HistoryPage> {
      return historyPage(url(next))
    },

    /**
     * The history entry of a group or of a log sequence number. The protocol gives no entry id
     * in a run, so the client looks for it in the history of the scope.
     */
    async findEntry(
      scope: string,
      { group, seq }: { group?: string | null; seq?: number | null },
    ): Promise<HistoryEntryResource | null> {
      if (!group && typeof seq !== 'number') return null
      // A run with a group is in the entry of its group. A run with no group has its own entry.
      const matches = (entry: HistoryEntryResource) =>
        group ? entry.attributes.group === group : entry.attributes.seq === seq
      let page = await client.history(scope, { size: 100 })
      for (;;) {
        const found = page.entries.find(matches)
        if (found) return found
        if (!page.next) return null
        page = await client.moreHistory(page.next)
      }
    },

    /** Undoes the history entry and its group. A refusal throws `stale` or `not-writable`. */
    async undo(entry: string): Promise<HistoryEntryResource> {
      const { body } = await post<{ data: HistoryEntryResource }>('/undos', {
        type: 'undos',
        attributes: { entry },
      })
      return body.data
    },

    async redo(entry: string): Promise<HistoryEntryResource> {
      const { body } = await post<{ data: HistoryEntryResource }>('/redos', {
        type: 'redos',
        attributes: { entry },
      })
      return body.data
    },
  }
  return client
}
