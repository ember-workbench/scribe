// The command log in Postgres (ADR 0010). The tables are in `LOG_MIGRATION`.
// node-postgres: https://node-postgres.com/features/transactions
import type { Change } from '@scribe-ts/protocol'
import { replayExists, type CommandStore } from './store'
import type { Actor, GroupState, LoggedCommand } from './types'

/** A client that runs one SQL statement: a `pg` Pool, a `pg` Client, or PGlite. */
export interface Queryable {
  // A row of SQL can have any column, so the rows are untyped here and read with care below.
  query(text: string, params?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>
}

/** A pool that gives one client for each transaction, as `pg.Pool#connect()` does. */
export interface Pool extends Queryable {
  connect(): Promise<Queryable & { release(): void }>
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/** The SQL condition and the parameters of the commands of one history entry. */
function entryWhere(key: string): { where: string; params: unknown[] } {
  if (UUID.test(key)) return { where: 'group_id = $1', params: [key] }
  const at = key.lastIndexOf('/')
  const seq = Number(key.slice(at + 1))
  if (at < 0 || !Number.isSafeInteger(seq)) return { where: 'false', params: [] }
  return { where: 'group_id IS NULL AND scope = $1 AND seq = $2', params: [key.slice(0, at), seq] }
}

const iso = (value: unknown) =>
  value instanceof Date ? value.toISOString() : new Date(String(value)).toISOString()

/** The JSON text of a value for a `jsonb` column. Null is an SQL null. */
const jsonOf = (value: unknown) => (value === null ? null : JSON.stringify(value))

/** Writes one change row of the log row `id`. */
const insertChange = (client: Queryable, id: unknown, change: Change) =>
  client.query(
    `INSERT INTO scribe_changes
       (command_pk, model, object_id, op, before, after, version_before, version_after)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [
      id,
      change.model,
      change.objectId,
      change.op,
      jsonOf(change.before),
      jsonOf(change.after),
      change.versionBefore,
      change.versionAfter,
    ],
  )

/**
 * The command log in Postgres. `pool` is a `pg.Pool` (a peer dependency) or any client with
 * `query` and `connect`. The host writes its own rows with `StoreTransaction.client`, so the
 * log row and the host rows commit or roll back together.
 */
export function postgresStore(pool: Pool): CommandStore {
  async function commands(where: string, params: unknown[]): Promise<LoggedCommand[]> {
    const { rows } = await pool.query(
      `SELECT c.id, c.scope, c.seq, c.command_id, c.actor, c.client_id, c.group_id, c.created_at,
              coalesce(json_agg(json_build_object(
                'model', ch.model, 'objectId', ch.object_id, 'op', ch.op,
                'before', ch.before, 'after', ch.after,
                'versionBefore', ch.version_before, 'versionAfter', ch.version_after
              ) ORDER BY ch.id) FILTER (WHERE ch.id IS NOT NULL), '[]') AS changes
         FROM scribe_commands c
         LEFT JOIN scribe_changes ch ON ch.command_pk = c.id
        WHERE ${where}
        GROUP BY c.id
        ORDER BY c.id`,
      params,
    )
    return rows.map(row => ({
      seq: Number(row['seq']),
      command: String(row['command_id']),
      scope: String(row['scope']),
      group: row['group_id'] === null ? null : String(row['group_id']),
      actor: (row['actor'] as Actor | null) ?? null,
      clientId: row['client_id'] === null ? null : String(row['client_id']),
      createdAt: iso(row['created_at']),
      changes: (typeof row['changes'] === 'string'
        ? JSON.parse(row['changes'])
        : row['changes']) as Change[],
    }))
  }

  return {
    transactional: true,
    async open() {
      const client = await pool.connect()
      try {
        await client.query('BEGIN')
      } catch (caught) {
        client.release()
        throw caught
      }
      // After a commit that failed, the server also calls rollback(). The client is then in the
      // pool again, and another request can have it.
      let ended = false
      const end = async (sql: string) => {
        if (ended) return
        ended = true
        try {
          await client.query(sql)
        } finally {
          client.release()
        }
      }
      return {
        client,
        async append(command) {
          const { rows } = await client.query(
            `INSERT INTO scribe_scopes (scope, seq) VALUES ($1, 1)
             ON CONFLICT (scope) DO UPDATE SET seq = scribe_scopes.seq + 1
             RETURNING seq`,
            [command.scope],
          )
          const seq = Number(rows[0]?.['seq'])
          const inserted = await client.query(
            `INSERT INTO scribe_commands (scope, seq, command_id, actor, client_id, group_id)
             VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
            [
              command.scope,
              seq,
              command.command,
              jsonOf(command.actor),
              command.clientId,
              command.group,
            ],
          )
          const id = inserted.rows[0]?.['id']
          for (const change of command.changes) await insertChange(client, id, change)
          return seq
        },
        async saveReplay(actor, clientId, replay) {
          const { rows } = await client.query(
            `INSERT INTO scribe_replays (actor, client_id, status, body, content_type, seq)
             VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (actor, client_id) DO NOTHING
             RETURNING client_id`,
            [actor, clientId, replay.status, replay.body, replay.contentType, replay.seq],
          )
          if (rows.length === 0) throw replayExists()
        },
        async setGroupState(key, state) {
          await client.query(
            `INSERT INTO scribe_entries (entry, undone, undo_versions) VALUES ($1, $2, $3)
             ON CONFLICT (entry) DO UPDATE SET undone = $2, undo_versions = $3`,
            [key, state.undone, JSON.stringify(state.undoVersions)],
          )
        },
        commit: () => end('COMMIT'),
        rollback: () => end('ROLLBACK'),
      }
    },
    async replay(actor, clientId) {
      const { rows } = await pool.query(
        'SELECT status, body, content_type, seq FROM scribe_replays WHERE actor = $1 AND client_id = $2',
        [actor, clientId],
      )
      const row = rows[0]
      if (!row) return null
      return {
        status: Number(row['status']),
        body: String(row['body']),
        contentType: row['content_type'] === null ? null : String(row['content_type']),
        seq: row['seq'] === null ? null : Number(row['seq']),
      }
    },
    async historyPage(scope, offset, size, actor) {
      const { rows } = await pool.query(
        `SELECT coalesce(group_id::text, scope || '/' || seq) AS entry, max(seq) AS last
           FROM scribe_commands WHERE scope = $1 AND ($4::text IS NULL OR actor->>'id' = $4)
          GROUP BY 1 ORDER BY last DESC LIMIT $2 OFFSET $3`,
        [scope, size + 1, offset, actor ?? null],
      )
      return {
        keys: rows.slice(0, size).map(row => String(row['entry'])),
        more: rows.length > size,
      }
    },
    members(key) {
      const { where, params } = entryWhere(key)
      return commands(where, params)
    },
    async groupState(key): Promise<GroupState> {
      const { rows } = await pool.query(
        'SELECT undone, undo_versions FROM scribe_entries WHERE entry = $1',
        [key],
      )
      const row = rows[0]
      if (!row) return { undone: false, undoVersions: {} }
      return {
        undone: Boolean(row['undone']),
        undoVersions: row['undo_versions'] as GroupState['undoVersions'],
      }
    },
    async lastWrite(model, objectId) {
      const { rows } = await pool.query(
        `SELECT c.actor, c.seq, c.scope FROM scribe_changes ch
           JOIN scribe_commands c ON c.id = ch.command_pk
          WHERE ch.model = $1 AND ch.object_id = $2
          ORDER BY ch.command_pk DESC LIMIT 1`,
        [model, objectId],
      )
      const row = rows[0]
      if (!row) return null
      return {
        actor: (row['actor'] as Actor | null) ?? null,
        seq: Number(row['seq']),
        scope: String(row['scope']),
      }
    },
  }
}
