import { HEADERS, MEDIA_TYPE } from '@scribe-ts/protocol'
import { accessCases } from './access-cases'
import { ensure, ensureEqual } from './check'
import type { ConformanceClient } from './client'
import {
  SCOPE,
  at,
  expectError,
  expectStatus,
  history,
  ids,
  list,
  openOptions,
  run,
  titles,
  uuid,
} from './command-requests'
import { policyCases } from './policy-cases'

/**
 * One case of the command suite. The runner calls `POST /test/reset` before each case, so the
 * cases do not depend on each other. docs/protocol.md defines the conformance app.
 */
export interface CommandCase {
  name: string
  run(client: ConformanceClient): Promise<void>
}

const ALL_COMMANDS = [
  'admin.purge',
  'nav.home',
  'note.create',
  'note.delete',
  'note.export',
  'note.open',
  'note.rename',
]
export function commandCases(): CommandCase[] {
  return [
    {
      name: 'answers with the JSON:API media type',
      async run(client) {
        const response = await client.request('GET', '/commands')
        expectStatus(response, 200, 'GET /commands')
        ensure(
          (response.headers.get('content-type') ?? '').startsWith(MEDIA_TYPE),
          `GET /commands: content type is ${MEDIA_TYPE}`,
        )
      },
    },
    {
      name: 'lists every command for Ada, with its attributes',
      async run(client) {
        const response = await client.request('GET', '/commands?filter[context]=note')
        ensureEqual(ids(response).sort(), ALL_COMMANDS, 'the catalog')
        const rename = list(at(response.body, 'data')).find(
          item => at(item, 'id') === 'note.rename',
        )
        ensureEqual(at(rename, 'type'), 'commands', 'note.rename type')
        ensureEqual(at(rename, 'attributes', 'needs'), ['note'], 'note.rename needs')
        ensureEqual(at(rename, 'attributes', 'undoable'), true, 'note.rename undoable')
        ensureEqual(
          at(rename, 'attributes', 'arguments', 'required'),
          ['title'],
          'note.rename arguments schema: required',
        )
        const open = list(at(response.body, 'data')).find(item => at(item, 'id') === 'note.open')
        ensureEqual(
          at(open, 'attributes', 'steps'),
          [
            {
              name: 'note',
              title: at(open, 'attributes', 'steps', 0, 'title'),
              source: 'server',
              preview: true,
            },
          ],
          'note.open steps',
        )
      },
    },
    {
      name: 'hides a command that the policy refuses',
      async run(client) {
        const response = await client.request('GET', '/commands?filter[context]=note', {
          user: 'bob',
        })
        ensureEqual(
          ids(response).sort(),
          ALL_COMMANDS.filter(id => id !== 'admin.purge'),
          "Bob's catalog",
        )
      },
    },
    {
      name: 'hides a command whose context the client does not have',
      async run(client) {
        const response = await client.request('GET', '/commands?filter[context]=')
        const listed = ids(response)
        ensure(!listed.includes('note.rename'), 'note.rename needs `note`, so it is not listed')
        ensure(!listed.includes('note.delete'), 'note.delete needs `note`, so it is not listed')
        ensure(listed.includes('note.create'), 'note.create needs nothing, so it is listed')
      },
    },
    {
      name: 'gives step options that match the typed text, with previews',
      async run(client) {
        ensureEqual(await openOptions(client, 'ph'), ['Alpha'], 'options for "ph"')
        ensureEqual(await openOptions(client, 'A'), ['Alpha', 'Beta', 'Gamma'], 'options for "A"')
        const response = await client.request(
          'GET',
          '/commands/note.open/options?filter[step]=note&filter[q]=beta',
        )
        ensureEqual(
          at(response.body, 'data', 0),
          {
            type: 'command-options',
            id: at(response.body, 'data', 0, 'id') ?? null,
            attributes: { label: 'Beta', value: '2', kind: 'Note', preview: { body: 'two' } },
          },
          'the option for "beta"',
        )
      },
    },
    {
      name: 'gives step options in pages, with a next link',
      async run(client) {
        const first = await client.request(
          'GET',
          '/commands/note.open/options?filter[step]=note&page[size]=2',
        )
        expectStatus(first, 200, 'page 1')
        ensureEqual(list(at(first.body, 'data')).length, 2, 'page 1 size')
        const next = at(first.body, 'links', 'next')
        ensure(typeof next === 'string', 'page 1 has links.next')
        const cursor = new URL(next, 'http://x').searchParams.get('page[cursor]')
        ensure(cursor, 'links.next has page[cursor]')
        const second = await client.request(
          'GET',
          `/commands/note.open/options?filter[step]=note&page[size]=2&page[cursor]=${encodeURIComponent(cursor)}`,
        )
        ensureEqual(
          list(at(second.body, 'data')).map(item => at(item, 'attributes', 'label')),
          ['Gamma'],
          'page 2',
        )
        ensureEqual(at(second.body, 'links', 'next') ?? null, null, 'page 2 has no next link')
      },
    },
    {
      name: 'refuses options of a command that does not exist',
      async run(client) {
        const response = await client.request('GET', '/commands/nope.nope/options?filter[step]=x')
        expectError(response, 404, 'not-found', 'options of nope.nope')
      },
    },
    {
      name: 'runs a command and answers 201 with the result',
      async run(client) {
        const response = await run(client, 'nav.home')
        expectStatus(response, 201, 'nav.home')
        ensureEqual(at(response.body, 'data', 'type'), 'command-runs', 'run type')
        ensureEqual(at(response.body, 'data', 'attributes', 'status'), 'done', 'run status')
        ensureEqual(at(response.body, 'data', 'attributes', 'result'), { href: '/' }, 'run result')
      },
    },
    {
      name: 'refuses a run of a command that does not exist',
      async run(client) {
        expectError(await run(client, 'nope.nope'), 404, 'not-found', 'run nope.nope')
      },
    },
    {
      name: 'refuses a run that the policy refuses',
      async run(client) {
        expectError(
          await run(client, 'admin.purge', {}, undefined, { user: 'bob' }),
          403,
          'forbidden',
          'Bob runs admin.purge',
        )
        ensureEqual((await titles(client)).length, 3, 'no note was deleted')
      },
    },
    {
      name: 'refuses a run without the context that the command needs',
      async run(client) {
        const errors = expectError(
          await run(client, 'note.rename', { title: 'X' }),
          422,
          'invalid-arguments',
          'note.rename without context',
        )
        ensureEqual(at(errors[0], 'source', 'pointer'), '/data/attributes/context', 'error pointer')
      },
    },
    {
      name: 'refuses arguments that do not match the schema, and points at the field',
      async run(client) {
        const missing = expectError(
          await run(client, 'note.create', {}),
          422,
          'invalid-arguments',
          'no title',
        )
        ensureEqual(
          at(missing[0], 'source', 'pointer'),
          '/data/attributes/arguments/title',
          'pointer of no title',
        )
        const long = expectError(
          await run(client, 'note.create', { title: 'x'.repeat(81) }),
          422,
          'invalid-arguments',
          'a title of 81 characters',
        )
        ensureEqual(
          at(long[0], 'source', 'pointer'),
          '/data/attributes/arguments/title',
          'pointer of a long title',
        )
        ensureEqual((await titles(client)).length, 3, 'no note was made')
      },
    },
    {
      name: 'refuses a malformed header with 400',
      async run(client) {
        const response = await run(client, 'note.create', { title: 'X' }, undefined, {
          headers: { [HEADERS.group]: 'not-a-uuid' },
        })
        const errors = expectError(response, 400, 'bad-header', 'a bad group header')
        ensureEqual(
          at(errors[0], 'source', 'header'),
          HEADERS.group,
          'the header named in the error',
        )
      },
    },
    {
      name: 'logs a write: X-Command-Seq and a history entry with the change',
      async run(client) {
        const response = await run(client, 'note.create', { title: 'Delta' })
        expectStatus(response, 201, 'note.create')
        ensureEqual(at(response.body, 'data', 'attributes', 'result'), { id: '4' }, 'the new id')
        const seq = response.headers.get(HEADERS.seq)
        ensure(seq !== null && /^\d+$/.test(seq), `${HEADERS.seq} is a number`)
        const [entry] = await history(client)
        ensureEqual(at(entry, 'type'), 'history-entries', 'entry type')
        ensureEqual(at(entry, 'attributes', 'command'), 'note.create', 'entry command')
        ensureEqual(at(entry, 'attributes', 'seq'), Number(seq), 'entry seq')
        ensureEqual(at(entry, 'attributes', 'undone'), false, 'entry undone')
        ensureEqual(at(entry, 'attributes', 'undoable'), true, 'entry undoable')
        ensureEqual(at(entry, 'attributes', 'actor', 'id'), 'ada', 'entry actor')
        const [change] = list(at(entry, 'attributes', 'changes'))
        ensureEqual(at(change, 'model'), 'note', 'change model')
        ensureEqual(at(change, 'objectId'), '4', 'change object id')
        ensureEqual(at(change, 'op'), 'create', 'change op')
        ensureEqual(at(change, 'after', 'title'), 'Delta', 'change after.title')
      },
    },
    {
      name: 'does not log a command that writes nothing',
      async run(client) {
        await run(client, 'nav.home')
        ensureEqual(await history(client), [], 'history after nav.home')
      },
    },
    {
      name: 'checks If-Match, and answers 409 stale with the actor, seq and version',
      async run(client) {
        const first = await run(
          client,
          'note.rename',
          { title: 'Alpha 2' },
          { note: '1' },
          { headers: { [HEADERS.ifMatch]: '1' }, user: 'bob' },
        )
        expectStatus(first, 201, 'the first rename')
        const seq = Number(first.headers.get(HEADERS.seq))
        const second = await run(
          client,
          'note.rename',
          { title: 'Alpha 3' },
          { note: '1' },
          { headers: { [HEADERS.ifMatch]: 'W/"1"' } },
        )
        const errors = expectError(second, 409, 'stale', 'a rename at an old version')
        ensureEqual(at(errors[0], 'meta'), { actor: { id: 'bob' }, seq, version: 2 }, 'stale meta')
        ensureEqual(
          (await openOptions(client, 'alpha'))[0],
          'Alpha 2',
          'the title after the refused rename',
        )
      },
    },
    {
      name: 'applies a retry with the same client id only once',
      async run(client) {
        const headers = { [HEADERS.clientId]: uuid(1) }
        const first = await run(client, 'note.create', { title: 'Once' }, undefined, { headers })
        expectStatus(first, 201, 'the first try')
        const retry = await run(client, 'note.create', { title: 'Once' }, undefined, { headers })
        expectStatus(retry, 200, 'the retry')
        ensureEqual(
          at(retry.body, 'data', 'id'),
          at(first.body, 'data', 'id'),
          'the retry gives the first run',
        )
        ensureEqual(
          retry.headers.get(HEADERS.seq),
          first.headers.get(HEADERS.seq),
          'the retry gives the first seq',
        )
        ensureEqual((await titles(client)).filter(t => t === 'Once').length, 1, 'one note "Once"')
      },
    },
    {
      name: 'joins commands with the same group into one history entry',
      async run(client) {
        const headers = { [HEADERS.group]: uuid(2) }
        await run(client, 'note.rename', { title: 'A2' }, { note: '1' }, { headers })
        await run(client, 'note.rename', { title: 'B2' }, { note: '2' }, { headers })
        const entries = await history(client)
        ensureEqual(entries.length, 1, 'one entry')
        ensureEqual(at(entries[0], 'attributes', 'group'), uuid(2), 'the group')
        ensureEqual(list(at(entries[0], 'attributes', 'changes')).length, 2, 'two changes')
      },
    },
    {
      name: 'gives history newest first, in pages',
      async run(client) {
        for (const title of ['N1', 'N2', 'N3']) await run(client, 'note.create', { title })
        const first = await client.request(
          'GET',
          `/history-entries?filter[scope]=${SCOPE}&page[size]=2`,
        )
        const seqs = list(at(first.body, 'data')).map(entry =>
          Number(at(entry, 'attributes', 'seq')),
        )
        ensureEqual(seqs.length, 2, 'page 1 size')
        ensure((seqs[0] ?? 0) > (seqs[1] ?? 0), 'newest first')
        const next = at(first.body, 'links', 'next')
        ensure(typeof next === 'string', 'page 1 has links.next')
        const cursor = new URL(next, 'http://x').searchParams.get('page[cursor]') ?? ''
        const second = await client.request(
          'GET',
          `/history-entries?filter[scope]=${SCOPE}&page[size]=2&page[cursor]=${encodeURIComponent(cursor)}`,
        )
        ensureEqual(list(at(second.body, 'data')).length, 1, 'page 2 size')
      },
    },
    {
      name: 'undoes and redoes a create',
      async run(client) {
        await run(client, 'note.create', { title: 'Delta' })
        const [entry] = await history(client)
        const undo = await client.request('POST', '/undos', {
          body: { data: { type: 'undos', attributes: { entry: at(entry, 'id') } } },
        })
        expectStatus(undo, 201, 'the undo')
        ensureEqual(at(undo.body, 'data', 'attributes', 'undone'), true, 'the entry is undone')
        ensure(!(await titles(client)).includes('Delta'), 'Delta is gone')
        const redo = await client.request('POST', '/redos', {
          body: { data: { type: 'redos', attributes: { entry: at(entry, 'id') } } },
        })
        expectStatus(redo, 201, 'the redo')
        ensureEqual(at(redo.body, 'data', 'attributes', 'undone'), false, 'the entry is not undone')
        ensure((await titles(client)).includes('Delta'), 'Delta is back')
      },
    },
    {
      name: 'undoes a delete: the row comes back with its id',
      async run(client) {
        await run(client, 'note.delete', {}, { note: '2' })
        ensureEqual(await titles(client), ['Alpha', 'Gamma'], 'after the delete')
        const [entry] = await history(client)
        await client.request('POST', '/undos', {
          body: { data: { type: 'undos', attributes: { entry: at(entry, 'id') } } },
        })
        const options = await client.request(
          'GET',
          '/commands/note.open/options?filter[step]=note&filter[q]=beta',
        )
        ensureEqual(at(options.body, 'data', 0, 'attributes', 'value'), '2', 'Beta has id 2 again')
      },
    },
    {
      name: 'undoes a group in one step',
      async run(client) {
        const headers = { [HEADERS.group]: uuid(3) }
        await run(client, 'note.rename', { title: 'A2' }, { note: '1' }, { headers })
        await run(client, 'note.rename', { title: 'B2' }, { note: '2' }, { headers })
        const [entry] = await history(client)
        const undo = await client.request('POST', '/undos', {
          body: { data: { type: 'undos', attributes: { entry: at(entry, 'id') } } },
        })
        expectStatus(undo, 201, 'the group undo')
        ensureEqual(await titles(client), ['Alpha', 'Beta', 'Gamma'], 'both renames are undone')
      },
    },
    {
      name: 'refuses an undo when a record changed after the entry',
      async run(client) {
        await run(client, 'note.rename', { title: 'A2' }, { note: '1' })
        const [old] = await history(client)
        await run(client, 'note.rename', { title: 'A3' }, { note: '1' }, { user: 'bob' })
        const entries = await history(client)
        ensureEqual(
          at(
            entries.find(e => at(e, 'id') === at(old, 'id')),
            'attributes',
            'undoable',
          ),
          false,
          'the old entry is not undoable now',
        )
        const undo = await client.request('POST', '/undos', {
          body: { data: { type: 'undos', attributes: { entry: at(old, 'id') } } },
        })
        expectError(undo, 409, 'stale', 'the undo of the old entry')
        ensureEqual((await openOptions(client, 'a3'))[0], 'A3', 'the title did not change')
      },
    },
    {
      name: 'refuses to undo an entry twice, and to redo an entry that is not undone',
      async run(client) {
        await run(client, 'note.create', { title: 'Delta' })
        const [entry] = await history(client)
        const body = { data: { type: 'undos', attributes: { entry: at(entry, 'id') } } }
        const redo = await client.request('POST', '/redos', {
          body: { data: { type: 'redos', attributes: { entry: at(entry, 'id') } } },
        })
        expectError(redo, 409, 'not-writable', 'a redo of an entry that is not undone')
        await client.request('POST', '/undos', { body })
        expectError(
          await client.request('POST', '/undos', { body }),
          409,
          'not-writable',
          'a second undo',
        )
      },
    },
    {
      name: 'runs a long command as a job that the client polls',
      async run(client) {
        const start = await run(client, 'note.export')
        expectStatus(start, 202, 'note.export')
        const status = at(start.body, 'data', 'attributes', 'status')
        ensure(
          status === 'queued' || status === 'running',
          `the first status is queued or running, not ${String(status)}`,
        )
        const id = String(at(start.body, 'data', 'id'))
        const poll1 = await client.request('GET', `/command-runs/${id}`)
        ensureEqual(at(poll1.body, 'data', 'attributes', 'status'), 'running', 'poll 1 status')
        ensureEqual(at(poll1.body, 'data', 'attributes', 'progress'), 0.5, 'poll 1 progress')
        const poll2 = await client.request('GET', `/command-runs/${id}`)
        ensureEqual(at(poll2.body, 'data', 'attributes', 'status'), 'done', 'poll 2 status')
        ensureEqual(at(poll2.body, 'data', 'attributes', 'result'), { count: 3 }, 'poll 2 result')
      },
    },
    {
      name: 'answers 404 for a run that does not exist',
      async run(client) {
        expectError(
          await client.request('GET', '/command-runs/nope'),
          404,
          'not-found',
          'GET a missing run',
        )
      },
    },
    ...accessCases(),
    ...policyCases(),
  ]
}
