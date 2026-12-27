// The cases of the command suite on the answers of the policy hooks (docs/protocol.md, "The policy
// hooks"). A hook permits only when it says yes. In the conformance app, the hook of `policy.none`
// gives nothing. For Bob, the hook of `note.delete` gives nothing for the note 1 and `false` for the
// note 3.
import { HEADERS } from '@scribe-ts/protocol'
import { change, read, runInTeam, TEAM, written } from './access-cases'
import { ensure, ensureEqual } from './check'
import type { CommandCase } from './command-cases'
import { expectError, expectStatus, ids, run, titles, uuid } from './command-requests'

/** The scope for which the hook of the history gives Bob a text. */
const TEXT = 'text:1'

export function policyCases(): CommandCase[] {
  return [
    {
      name: 'hides and refuses a command whose policy hook gives nothing',
      async run(client) {
        for (const user of ['ada', 'bob'] as const) {
          const catalog = await client.request('GET', '/commands', { user })
          expectStatus(catalog, 200, `the catalog of ${user}`)
          ensure(!ids(catalog).includes('policy.none'), `the catalog of ${user} has policy.none`)
          const options = '/commands/policy.none/options?filter[step]=note'
          expectError(await client.request('GET', options, { user }), 403, 'forbidden', 'options')
          const answer = await run(client, 'policy.none', {}, undefined, { user })
          expectError(answer, 403, 'forbidden', `the run of ${user}`)
        }
      },
    },
    {
      name: 'refuses a run when the policy hook gives nothing or false for its context',
      async run(client) {
        for (const note of ['1', '3']) {
          const answer = await run(client, 'note.delete', {}, { note }, { user: 'bob' })
          expectError(answer, 403, 'forbidden', `Bob deletes note ${note}`)
        }
        ensureEqual(await titles(client), ['Alpha', 'Beta', 'Gamma'], 'the runs change nothing')
        const permitted = await run(client, 'note.delete', {}, { note: '2' }, { user: 'bob' })
        expectStatus(permitted, 201, 'Bob deletes note 2')
      },
    },
    {
      name: 'refuses an undo and a redo when the policy hook gives nothing',
      async run(client) {
        const headers = { [HEADERS.clientId]: uuid(1) }
        await runInTeam(client, 'note.delete', { note: '1', headers })
        const [entry] = (await read(client, 'bob', TEAM)).entries
        expectError(await change(client, 'bob', 'undos', entry), 403, 'forbidden', 'the undo')
        ensureEqual(await titles(client), ['Beta', 'Gamma'], 'the undo changes nothing')
        expectStatus(await change(client, 'ada', 'undos', entry), 201, 'the undo of Ada')
        expectError(await change(client, 'bob', 'redos', entry), 403, 'forbidden', 'the redo')
        ensureEqual(await titles(client), ['Alpha', 'Beta', 'Gamma'], 'the redo changes nothing')
      },
    },
    {
      name: 'takes only true from the hook of the history',
      async run(client) {
        const headers = { [HEADERS.command]: `note.create; scope=${TEXT}` }
        for (const user of ['ada', 'bob'] as const) {
          const write = await run(client, 'note.create', { title: user }, undefined, {
            headers,
            user,
          })
          expectStatus(write, 201, `the write of ${user}`)
        }
        const own = (await read(client, 'bob', TEXT)).entries
        ensureEqual(own.map(written), [['bob']], 'Bob reads only the own entry')
        const all = (await read(client, 'ada', TEXT)).entries
        ensureEqual(all.map(written), [['bob'], ['ada']], 'Ada reads the entries of all users')
      },
    },
  ]
}
