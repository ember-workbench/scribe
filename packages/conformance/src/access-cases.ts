// The cases of the command suite on what each user may read, undo and redo (docs/protocol.md,
// "What a user may read"). In the conformance app, Ada may read the history of each scope. Bob
// may read the history of all users only in the scope `team:1`.
import { HEADERS } from '@scribe-ts/protocol'
import { ensure, ensureEqual } from './check'
import type { ConformanceClient, Json } from './client'
import type { CommandCase } from './command-cases'
import { SCOPE, at, expectError, expectStatus, list, run, titles, uuid } from './command-requests'

type User = 'ada' | 'bob'

/** The scope whose history Bob may read. A run gets it from `X-Command`. */
const TEAM = 'team:1'

/** Runs a command as Ada. The server logs it in the scope `TEAM`. */
const runInTeam = (
  client: ConformanceClient,
  command: string,
  input: { args?: Record<string, Json>; note?: string; headers?: Record<string, string> } = {},
) =>
  run(client, command, input.args, input.note ? { note: input.note } : undefined, {
    headers: { [HEADERS.command]: `${command}; scope=${TEAM}`, ...input.headers },
  })

/** One page of the history of a scope, as a user reads it. */
async function read(client: ConformanceClient, user: User, scope: string, page = '') {
  const path = `/history-entries?filter[scope]=${scope}${page}`
  const response = await client.request('GET', path, { user })
  expectStatus(response, 200, `the history of ${scope} for ${user}`)
  const next = at(response.body, 'links', 'next') ?? null
  return { entries: list(at(response.body, 'data')), next }
}

/** The titles that the changes of a history entry wrote. */
const written = (entry: Json | undefined) =>
  list(at(entry, 'attributes', 'changes')).map(change => at(change, 'after', 'title') ?? null)

/** Undoes or redoes an entry as a user. */
const change = (
  client: ConformanceClient,
  user: User,
  type: 'undos' | 'redos',
  entry: Json | undefined,
) =>
  client.request('POST', `/${type}`, {
    user,
    body: { data: { type, attributes: { entry: String(at(entry, 'id')) } } },
  })

export function accessCases(): CommandCase[] {
  return [
    {
      name: 'gives a run only to the user that started it',
      async run(client) {
        const id = String(at((await run(client, 'note.export')).body, 'data', 'id'))
        for (let i = 0; i < 3; i++) {
          const other = await client.request('GET', `/command-runs/${id}`, { user: 'bob' })
          expectError(other, 404, 'not-found', 'Bob reads the run of Ada')
        }
        const own = await client.request('GET', `/command-runs/${id}`)
        expectStatus(own, 200, 'Ada reads the own run')
        ensureEqual(
          at(own.body, 'data', 'attributes', 'progress'),
          0.5,
          'only the polls of Ada move the job on',
        )
      },
    },
    {
      name: 'refuses the history without a scope',
      async run(client) {
        const response = await client.request('GET', '/history-entries', { user: 'bob' })
        const errors = expectError(response, 422, 'invalid-arguments', 'no filter[scope]')
        ensureEqual(at(errors[0], 'source', 'parameter'), 'filter[scope]', 'the parameter')
      },
    },
    {
      name: 'gives a user only the own history when the app does not permit more, in pages',
      async run(client) {
        const writes: [User, string][] = [
          ['ada', 'A1'],
          ['bob', 'B1'],
          ['ada', 'A2'],
          ['bob', 'B2'],
          ['bob', 'B3'],
          ['ada', 'A3'],
        ]
        for (const [user, title] of writes)
          expectStatus(await run(client, 'note.create', { title }, undefined, { user }), 201, title)
        const first = await read(client, 'bob', SCOPE, '&page[size]=2')
        ensureEqual(first.entries.map(written), [['B3'], ['B2']], 'page 1 of Bob')
        ensure(typeof first.next === 'string', 'page 1 of Bob has links.next')
        const cursor = new URL(first.next, 'http://x').searchParams.get('page[cursor]') ?? ''
        const second = await read(
          client,
          'bob',
          SCOPE,
          `&page[size]=2&page[cursor]=${encodeURIComponent(cursor)}`,
        )
        ensureEqual(second.entries.map(written), [['B1']], 'page 2 of Bob')
        ensureEqual(second.next, null, 'page 2 of Bob has no next link')
        ensureEqual(
          (await read(client, 'ada', SCOPE)).entries.map(written),
          [['A3'], ['B3'], ['B2'], ['A2'], ['B1'], ['A1']],
          'Ada reads the entries of all users',
        )
      },
    },
    {
      name: 'asks the app for each scope',
      async run(client) {
        await runInTeam(client, 'note.create', { args: { title: 'For the team' } })
        await run(client, 'note.create', { title: 'For Ada' })
        ensureEqual(
          (await read(client, 'bob', TEAM)).entries.map(written),
          [['For the team']],
          `Bob reads ${TEAM}`,
        )
        ensureEqual((await read(client, 'bob', SCOPE)).entries, [], `Bob reads ${SCOPE}`)
      },
    },
    {
      name: 'leaves out of an entry the changes in a scope that the user may not read',
      async run(client) {
        const headers = { [HEADERS.group]: uuid(4) }
        await runInTeam(client, 'note.rename', { args: { title: 'B2' }, note: '2', headers })
        await run(client, 'note.rename', { title: 'A2' }, { note: '1' }, { headers })
        const [entry] = (await read(client, 'bob', TEAM)).entries
        ensureEqual(written(entry), ['B2'], 'the changes that Bob reads')
        ensureEqual(at(entry, 'attributes', 'scope'), TEAM, 'the scope that Bob reads')
        ensureEqual(at(entry, 'attributes', 'undoable'), false, 'Bob cannot undo a part')
        expectError(await change(client, 'bob', 'undos', entry), 403, 'forbidden', 'the undo')
        ensureEqual(await titles(client), ['A2', 'B2', 'Gamma'], 'the undo changes nothing')
        const [whole] = (await read(client, 'ada', TEAM)).entries
        ensureEqual(written(whole), ['B2', 'A2'], 'the changes that Ada reads')
        ensureEqual(at(whole, 'attributes', 'undoable'), true, 'Ada can undo the entry')
      },
    },
    {
      name: 'leaves out of an entry the changes of another user',
      async run(client) {
        const headers = { [HEADERS.group]: uuid(5) }
        await run(client, 'note.rename', { title: 'B2' }, { note: '2' }, { headers, user: 'bob' })
        await run(client, 'note.rename', { title: 'A2' }, { note: '1' }, { headers })
        const [entry] = (await read(client, 'bob', SCOPE)).entries
        ensureEqual(written(entry), ['B2'], 'the changes that Bob reads')
        ensureEqual(at(entry, 'attributes', 'actor', 'id'), 'bob', 'the actor that Bob reads')
        expectError(await change(client, 'bob', 'undos', entry), 403, 'forbidden', 'the undo')
      },
    },
    {
      name: 'refuses an undo and a redo of an entry that the user may not read',
      async run(client) {
        await run(client, 'note.rename', { title: 'A2' }, { note: '1' })
        const [entry] = (await read(client, 'ada', SCOPE)).entries
        expectError(await change(client, 'bob', 'undos', entry), 403, 'forbidden', 'the undo')
        ensureEqual(await titles(client), ['A2', 'Beta', 'Gamma'], 'the undo changes nothing')
        expectStatus(await change(client, 'ada', 'undos', entry), 201, 'the undo of Ada')
        expectError(await change(client, 'bob', 'redos', entry), 403, 'forbidden', 'the redo')
        ensureEqual(await titles(client), ['Alpha', 'Beta', 'Gamma'], 'the redo changes nothing')
        const missing = await change(client, 'bob', 'undos', { id: 'nope' })
        expectError(missing, 404, 'not-found', 'the undo of an entry that does not exist')
      },
    },
    {
      name: 'lets a user undo and redo the own entry, and an entry of another user that the app permits',
      async run(client) {
        await run(client, 'note.rename', { title: 'B2' }, { note: '2' }, { user: 'bob' })
        await runInTeam(client, 'note.rename', { args: { title: 'A2' }, note: '1' })
        const [own] = (await read(client, 'bob', SCOPE)).entries
        const [team] = (await read(client, 'bob', TEAM)).entries
        for (const entry of [own, team]) {
          expectStatus(await change(client, 'bob', 'undos', entry), 201, 'the undo of Bob')
          expectStatus(await change(client, 'bob', 'redos', entry), 201, 'the redo of Bob')
        }
        ensureEqual(await titles(client), ['A2', 'B2', 'Gamma'], 'after the redos')
      },
    },
    {
      name: 'asks the policy hook of the command for an undo and a redo',
      async run(client) {
        await runInTeam(client, 'admin.purge')
        const [entry] = (await read(client, 'bob', TEAM)).entries
        expectError(await change(client, 'bob', 'undos', entry), 403, 'forbidden', 'the undo')
        ensureEqual(await titles(client), [], 'the undo changes nothing')
        expectStatus(await change(client, 'ada', 'undos', entry), 201, 'the undo of Ada')
        expectError(await change(client, 'bob', 'redos', entry), 403, 'forbidden', 'the redo')
        ensureEqual((await titles(client)).length, 3, 'the redo changes nothing')
      },
    },
    {
      name: 'gives the context of the run of another user to the policy hook of an undo',
      async run(client) {
        for (const note of ['2', '3']) {
          const headers = { [HEADERS.clientId]: uuid(Number(note)) }
          await runInTeam(client, 'note.delete', { note, headers })
        }
        const [third, second] = (await read(client, 'bob', TEAM)).entries
        const refused = await change(client, 'bob', 'undos', third)
        expectError(refused, 403, 'forbidden', 'the undo of the delete of note 3')
        const permitted = await change(client, 'bob', 'undos', second)
        expectStatus(permitted, 201, 'the undo of the delete of note 2')
        ensureEqual(await titles(client), ['Alpha', 'Beta'], 'only note 2 is back')
      },
    },
    {
      name: 'names the last writer in a stale error only to a user that may read the write',
      async run(client) {
        await run(client, 'note.rename', { title: 'B1' }, { note: '1' }, { user: 'bob' })
        const [own] = (await read(client, 'bob', SCOPE)).entries
        await run(client, 'note.rename', { title: 'A1' }, { note: '1' })
        const hidden = { actor: null, seq: null, version: 3 }
        const undo = expectError(await change(client, 'bob', 'undos', own), 409, 'stale', 'undo')
        ensureEqual(at(undo[0], 'meta'), hidden, 'the meta of the undo')
        const write = await run(
          client,
          'note.rename',
          { title: 'B2' },
          { note: '1' },
          { headers: { [HEADERS.ifMatch]: '2' }, user: 'bob' },
        )
        const errors = expectError(write, 409, 'stale', 'a rename at an old version')
        ensureEqual(at(errors[0], 'meta'), hidden, 'the meta of the rename')
        const last = await runInTeam(client, 'note.rename', { args: { title: 'A2' }, note: '1' })
        const again = await run(
          client,
          'note.rename',
          { title: 'B2' },
          { note: '1' },
          { headers: { [HEADERS.ifMatch]: '3' }, user: 'bob' },
        )
        ensureEqual(
          at(expectError(again, 409, 'stale', 'a rename after a write of the team')[0], 'meta'),
          { actor: { id: 'ada' }, seq: Number(last.headers.get(HEADERS.seq)), version: 4 },
          'the meta after a write that Bob may read',
        )
      },
    },
  ]
}
