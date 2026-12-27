// The runs of the commands and the jobs (docs/protocol.md, "Run", and ADR 0013).
import { randomUUID } from 'node:crypto'
import {
  HEADERS,
  MEDIA_TYPE,
  type Change,
  type CommandHeaders,
  type ErrorObject,
  type RunStatus,
} from '@scribe-ts/protocol'
import { allowed, commandById } from './catalog'
import type { CommandClass, CommandInstance, Job, RunContext } from './command'
import type { ScribeServerConfig } from './config'
import { HttpError, StaleError, errorObject, forbidden, invalid, notFound } from './errors'
import { staleError } from './history'
import { attributesOf, json, readJson, recordOf, replayResponse } from './http'
import { append, headersOf, openCommand } from './log'
import { historyReader, replyUser, userId } from './policy'
import { withCommand } from './record'
import { checkArguments } from './schema'
import type { CommandStore, StoreTransaction } from './store'
import type { Actor } from './types'

interface Run {
  id: string
  /** The id of the user that started the run. Only this user gets it. */
  user: string | null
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

/** The scope of a command run: the header, else the host, else none. */
const scopeOf = (
  config: ScribeServerConfig,
  headers: CommandHeaders,
  run: { command: CommandClass; context: Record<string, string> },
) => headers.command?.scope ?? config.scope?.(run.command, run.context) ?? ''

/** The handlers of the run routes. The runs are in the memory of this process. */
export function runRoutes(config: ScribeServerConfig) {
  const store = config.store
  const runs = new Map<string, Run>()

  /** Writes the log row and the reply of a run. Gives the answer. */
  async function logRun(tx: StoreTransaction, run: Run, call: RunCall, changes: Change[]) {
    const { command, instance, context, user, headers } = call
    run.seq = await append(tx, changes, {
      command: command.id,
      scope: scopeOf(config, headers, { command, context }),
      group: headers.group,
      actor: user,
      clientId: headers.clientId,
    })
    const status = instance.job ? 202 : 201
    const body = JSON.stringify({ data: runResource(run) })
    if (headers.clientId)
      await tx.saveReplay(replyUser(user), headers.clientId, replayOf(status, body, run.seq))
    return { status, body }
  }

  /** Runs the command and writes the log row and the reply, in one transaction. */
  async function commitRun(run: Run, call: RunCall): Promise<Response> {
    const { instance, context, user, headers } = call
    const { tx, command: open, fail } = await openCommand(config, store, headers.ifMatch)
    const runContext = contextOf({
      args: run.args,
      context,
      user,
      ifMatch: headers.ifMatch,
      client: tx.client,
    })
    try {
      // A job writes outside the command, so `record()` does nothing in it.
      const job = instance.job?.({ ...runContext, client: null })
      if (job) run.status = 'queued'
      else run.result = (await withCommand(open, () => instance.run?.(runContext))) ?? null
      const answer = await logRun(tx, run, call, open.changes ?? [])
      await tx.commit()
      runs.set(run.id, run)
      if (job) startJob(run, job, config.jobs)
      return runResponse(answer.status, answer.body, run.seq)
    } catch (caught) {
      await fail()
      throw caught
    }
  }

  async function runCommand(request: Request, user: Actor | null): Promise<Response> {
    const { command, instance, context, args } = await prepareRun(config, request, user)
    const headers = headersOf(request)
    const earlier = () => earlierReply(store, replyUser(user), headers.clientId)
    const reply = await earlier()
    if (reply) return reply
    const run = newRun(user, command, args, context)
    try {
      return await commitRun(run, { command, instance, context, user, headers })
    } catch (caught) {
      // Another request with the client id was first: its answer is also the answer of this one.
      const first = await earlier()
      if (first) return first
      if (caught instanceof StaleError)
        throw await staleError(store, historyReader(config, user), caught)
      throw caught
    }
  }

  async function poll(user: Actor | null, id: string) {
    const run = runs.get(id)
    if (!run || run.user !== userId(user)) throw notFound(`Run ${id}`)
    await run.step?.()
    return json(200, { data: runResource(run) })
  }

  return { runCommand, poll }
}

/** The input of one run. */
interface RunCall {
  command: CommandClass
  /** The instance of the command for this call. */
  instance: CommandInstance
  context: Record<string, string>
  user: Actor | null
  headers: CommandHeaders
}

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

type JobSteps = ReturnType<Job>

/** Moves a job on by one step, and keeps its state in the run. */
async function stepJob(run: Run, job: JobSteps): Promise<void> {
  try {
    const next = await job.next()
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

function startJob(run: Run, job: JobSteps, mode: ScribeServerConfig['jobs']): void {
  const step = () => stepJob(run, job)
  if (mode === 'poll') {
    run.step = step
    return
  }
  void (async () => {
    while (run.status === 'queued' || run.status === 'running') await step()
  })()
}

/** Reads and checks a command run. Gives the command, its context and its arguments. */
async function prepareRun(config: ScribeServerConfig, request: Request, user: Actor | null) {
  const attributes = attributesOf(await readJson(request))
  const command = commandById(config, String(attributes['command'] ?? ''))
  const instance = config.commands.create(command)
  const context = recordOf(attributes['context']) as Record<string, string>
  const args = (attributes['arguments'] ?? {}) as Record<string, unknown>
  if (!(await allowed(instance, user, context))) throw forbidden()
  const missing = (command.needs ?? []).filter(k => !context[k])
  if (missing.length > 0)
    throw invalid(
      '/data/attributes/context',
      `The command needs ${missing.join(', ')}.`,
      'Missing context',
    )
  const problems = checkArguments(command.schema ?? { type: 'object' }, args)
  if (problems.length > 0) throw new HttpError(422, problems)
  return { command, instance, context, args }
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

function newRun(
  user: Actor | null,
  command: CommandClass,
  args: Record<string, unknown>,
  context: Record<string, string>,
): Run {
  return {
    id: randomUUID(),
    user: userId(user),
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
