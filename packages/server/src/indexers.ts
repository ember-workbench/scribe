// Indexers (plan decision 9): a document mapper, upsert and delete in batches, and a reindex
// task that is also a job of a command. Each engine calls its REST API with `fetch`.
//
// - Typesense documents: https://typesense.org/docs/latest/api/documents.html
// - Meilisearch add or replace documents:
//   https://www.meilisearch.com/docs/reference/api/documents/add-or-replace-documents
// - Meilisearch delete documents by batch:
//   https://www.meilisearch.com/docs/reference/api/documents/delete-documents-by-batch
// - Meilisearch get task: https://www.meilisearch.com/docs/reference/api/async-task-management/get-task
// - Algolia batch: https://www.algolia.com/doc/rest-api/search/batch/
// - Algolia get task: https://www.algolia.com/doc/rest-api/search/get-task/
// - Algolia delete a record: https://www.algolia.com/doc/rest-api/search/delete-object/
// - Elasticsearch bulk: https://www.elastic.co/docs/api/doc/elasticsearch/operation/operation-bulk
// - OpenSearch bulk: https://docs.opensearch.org/latest/api-reference/document-apis/bulk/
// - Pinecone upsert: https://docs.pinecone.io/reference/api/latest/data-plane/upsert
// - Pinecone delete: https://docs.pinecone.io/reference/api/latest/data-plane/delete
import type { Doc } from '@scribe-ts/core'

/** A document of an index: an `id` and the fields that the engine stores. */
export type IndexDocument = Doc & Record<string, unknown>

type Fetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>

/** One search engine of an indexer. */
export interface IndexEngine {
  readonly name: string
  /** Inserts the documents, or replaces the documents with the same ids. */
  upsert(docs: IndexDocument[]): Promise<void>
  delete(ids: string[]): Promise<void>
}

/** Where a reindex reads the records of the host. */
export interface IndexSource<R> {
  count(): Promise<number>
  batches(size: number): AsyncIterable<R[]>
}

export interface IndexerOptions<R> {
  engine: IndexEngine
  /** Makes the document of a record. Leave out each field that a user may not find. */
  map(record: R): IndexDocument | Promise<IndexDocument>
  /** The number of documents in one request. The default is 100. */
  batchSize?: number
}

export interface Indexer<R> {
  upsert(records: R[]): Promise<void>
  delete(ids: string[]): Promise<void>
  /**
   * Sends all records of the source again. It yields the progress from 0 to 1, so it is also
   * the job of a command: `job() { return indexer.reindex(source) }` (ADR 0013, ADR 0018).
   */
  reindex(source: IndexSource<R>): AsyncGenerator<number, { count: number }, void>
}

function* chunks<T>(items: T[], size: number): Generator<T[]> {
  for (let i = 0; i < items.length; i += size) yield items.slice(i, i + size)
}

/** Defines an indexer for the records of one model of the host. */
export function defineIndexer<R>(options: IndexerOptions<R>): Indexer<R> {
  const size = options.batchSize ?? 100
  const map = (records: R[]) => Promise.all(records.map(record => options.map(record)))
  return {
    async upsert(records) {
      for (const batch of chunks(records, size)) await options.engine.upsert(await map(batch))
    },
    async delete(ids) {
      for (const batch of chunks(ids, size)) await options.engine.delete(batch)
    },
    async *reindex(source) {
      const total = await source.count()
      let count = 0
      for await (const batch of source.batches(size)) {
        await options.engine.upsert(await map(batch))
        count += batch.length
        yield total === 0 ? 1 : Math.min(1, count / total)
      }
      return { count }
    },
  }
}

async function failed(engine: string, response: Response): Promise<Error> {
  return new Error(`${engine}: HTTP ${response.status} ${await response.text()}`)
}

export interface TypesenseEngineOptions {
  /** For example `http://localhost:8108`. */
  url: string
  /** An admin key: an indexer writes. Keep it on the server. */
  apiKey: string
  collection: string
  fetch?: Fetch
}

// Typesense: "To delete multiple documents by ID, you can use filter_by=id: [id1, id2, id3]".
const TYPESENSE_ID = /^[A-Za-z0-9_-]+$/

export function typesenseEngine(options: TypesenseEngineOptions): IndexEngine {
  const fetchFn = options.fetch ?? ((input, init) => fetch(input, init))
  const base = `${options.url.replace(/\/$/, '')}/collections/${encodeURIComponent(options.collection)}/documents`
  const headers = { 'X-TYPESENSE-API-KEY': options.apiKey }
  return {
    name: 'typesense',
    async upsert(docs) {
      const response = await fetchFn(`${base}/import?action=upsert`, {
        method: 'POST',
        headers: { ...headers, 'content-type': 'text/plain' },
        body: docs.map(doc => JSON.stringify(doc)).join('\n'),
      })
      if (!response.ok) throw await failed('typesense', response)
      // The import answers 200 even when a line fails, so each line is checked.
      const errors = (await response.text())
        .split('\n')
        .filter(line => line.trim())
        .map(line => JSON.parse(line) as { success: boolean; error?: string })
        .filter(line => !line.success)
      if (errors.length > 0)
        throw new Error(`typesense: ${errors.length} documents failed: ${errors[0]?.error ?? ''}`)
    },
    async delete(ids) {
      const bad = ids.find(id => !TYPESENSE_ID.test(id))
      if (bad !== undefined)
        throw new Error(`typesense: the id ${JSON.stringify(bad)} cannot go in a filter`)
      const params = new URLSearchParams({
        filter_by: `id: [${ids.join(', ')}]`,
        batch_size: String(ids.length),
      })
      const response = await fetchFn(`${base}?${params}`, { method: 'DELETE', headers })
      if (!response.ok) throw await failed('typesense', response)
    },
  }
}

export interface MeilisearchEngineOptions {
  /** For example `http://localhost:7700`. */
  url: string
  /** A key that can add and delete documents. Keep it on the server. */
  apiKey: string
  index: string
  /** The primary key of the index. The default is `id`. */
  primaryKey?: string
  /** True (the default): wait until the task of each request is done, and throw if it failed. */
  wait?: boolean
  /** The time between two checks of a task, in milliseconds. The default is 100. */
  pollMs?: number
  fetch?: Fetch
}

interface MeiliTask {
  taskUid?: number
  uid?: number
  status: 'enqueued' | 'processing' | 'succeeded' | 'failed' | 'canceled'
  error?: { message: string; code: string } | null
}

/** True when the task is done. Throws when it failed. */
function taskDone(uid: number | undefined, { status, error }: MeiliTask): boolean {
  if (status === 'failed' || status === 'canceled')
    throw new Error(`meilisearch: task ${uid} ${status}: ${error?.message ?? ''}`)
  return status === 'succeeded'
}

export function meilisearchEngine(options: MeilisearchEngineOptions): IndexEngine {
  const fetchFn = options.fetch ?? ((input, init) => fetch(input, init))
  const root = options.url.replace(/\/$/, '')
  const base = `${root}/indexes/${encodeURIComponent(options.index)}/documents`
  const headers = { Authorization: `Bearer ${options.apiKey}`, 'content-type': 'application/json' }

  async function send(url: string, body: unknown) {
    const response = await fetchFn(url, { method: 'POST', headers, body: JSON.stringify(body) })
    if (!response.ok) throw await failed('meilisearch', response)
    const task = (await response.json()) as MeiliTask
    if (options.wait !== false) await settle(task.taskUid)
  }

  /** Waits until the task is done. */
  async function settle(uid: number | undefined) {
    for (;;) {
      const poll = await fetchFn(`${root}/tasks/${uid}`, { headers })
      if (!poll.ok) throw await failed('meilisearch', poll)
      if (taskDone(uid, (await poll.json()) as MeiliTask)) return
      await wait(options.pollMs ?? 100)
    }
  }

  return {
    name: 'meilisearch',
    upsert: docs =>
      send(`${base}?${new URLSearchParams({ primaryKey: options.primaryKey ?? 'id' })}`, docs),
    delete: ids => send(`${base}/delete-batch`, ids),
  }
}

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

export interface AlgoliaEngineOptions {
  appId: string
  /** A key with the ACL addObject and deleteObject. Keep it on the server. */
  apiKey: string
  index: string
  /** True (the default): wait until each task is published. */
  wait?: boolean
  /** The time between two checks of a task, in milliseconds. The default is 100. */
  pollMs?: number
  fetch?: Fetch
}

export function algoliaEngine(options: AlgoliaEngineOptions): IndexEngine {
  const fetchFn = options.fetch ?? ((input, init) => fetch(input, init))
  const base = `https://${options.appId}.algolia.net/1/indexes/${encodeURIComponent(options.index)}`
  const headers = {
    'x-algolia-application-id': options.appId,
    'x-algolia-api-key': options.apiKey,
    'content-type': 'application/json',
  }
  async function settle(taskID: number) {
    if (options.wait === false) return
    for (;;) {
      const poll = await fetchFn(`${base}/task/${taskID}`, { headers })
      if (!poll.ok) throw await failed('algolia', poll)
      if (((await poll.json()) as { status: string }).status === 'published') return
      await wait(options.pollMs ?? 100)
    }
  }
  return {
    name: 'algolia',
    async upsert(docs) {
      // addObject replaces the record with the same objectID.
      const requests = docs.map(({ id, ...rest }) => ({
        action: 'addObject',
        body: { objectID: id, ...rest },
      }))
      const response = await fetchFn(`${base}/batch`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ requests }),
      })
      if (!response.ok) throw await failed('algolia', response)
      await settle(((await response.json()) as { taskID: number }).taskID)
    },
    async delete(ids) {
      // The batch page does not document the body of deleteObject, so each id has a request.
      for (const id of ids) {
        const response = await fetchFn(`${base}/${encodeURIComponent(id)}`, {
          method: 'DELETE',
          headers,
        })
        if (!response.ok) throw await failed('algolia', response)
        await settle(((await response.json()) as { taskID: number }).taskID)
      }
    },
  }
}

export interface ElasticsearchEngineOptions {
  /** The cluster URL of Elasticsearch or OpenSearch, for example `http://localhost:9200`. */
  url: string
  index: string
  /** For example `authorization: ApiKey <key>`. */
  headers?: Record<string, string>
  /** The `refresh` parameter of the bulk API. The default is the engine default (false). */
  refresh?: 'true' | 'false' | 'wait_for'
  fetch?: Fetch
}

interface BulkAnswer {
  errors: boolean
  items: Record<string, { status: number; error?: { reason?: string } }>[]
}

export function elasticsearchEngine(options: ElasticsearchEngineOptions): IndexEngine {
  const fetchFn = options.fetch ?? ((input, init) => fetch(input, init))
  const query = options.refresh ? `?${new URLSearchParams({ refresh: options.refresh })}` : ''
  const url = `${options.url.replace(/\/$/, '')}/${encodeURIComponent(options.index)}/_bulk${query}`
  async function bulk(lines: unknown[]) {
    const response = await fetchFn(url, {
      method: 'POST',
      headers: { ...options.headers, 'content-type': 'application/x-ndjson' },
      // The last line must end with a newline.
      body: lines.map(line => `${JSON.stringify(line)}\n`).join(''),
    })
    if (!response.ok) throw await failed('elasticsearch', response)
    const answer = (await response.json()) as BulkAnswer
    if (!answer.errors) return
    // A delete of a missing document gives 404: the document is not in the index, as wanted.
    const error = answer.items
      .flatMap(item => Object.entries(item))
      .find(([action, result]) => result.error && !(action === 'delete' && result.status === 404))
    if (error) throw new Error(`elasticsearch: ${error[1].error?.reason ?? 'a bulk action failed'}`)
  }
  return {
    name: 'elasticsearch',
    // An index action adds or replaces the document with the same _id.
    upsert: docs => bulk(docs.flatMap(doc => [{ index: { _id: doc.id } }, doc])),
    delete: ids => bulk(ids.map(id => ({ delete: { _id: id } }))),
  }
}

export interface PineconeEngineOptions {
  /** The host of the index, for example `https://books-abc.svc.pinecone.io`. */
  host: string
  apiKey: string
  namespace?: string
  /** The embedder of the host (ADR 0004). Scribe ships no model. */
  embed(text: string): Promise<number[]>
  /** The text of a document to embed. */
  text(doc: IndexDocument): string
  fetch?: Fetch
}

const PINECONE_VERSION = '2026-07'

/** Pinecone metadata: a string, a number, a boolean, or a list of strings. */
function metadataOf(doc: IndexDocument): Record<string, unknown> {
  const metadata: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(doc)) {
    if (key === 'id' || key.startsWith('$')) continue
    const plain = ['string', 'number', 'boolean'].includes(typeof value)
    const strings = Array.isArray(value) && value.every(item => typeof item === 'string')
    if (plain || strings) metadata[key] = value
  }
  return metadata
}

export function pineconeEngine(options: PineconeEngineOptions): IndexEngine {
  const fetchFn = options.fetch ?? ((input, init) => fetch(input, init))
  const host = options.host.replace(/\/$/, '')
  const namespace = options.namespace ? { namespace: options.namespace } : {}
  async function post(path: string, body: unknown) {
    const response = await fetchFn(`${host}${path}`, {
      method: 'POST',
      headers: {
        'Api-Key': options.apiKey,
        'X-Pinecone-Api-Version': PINECONE_VERSION,
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
    })
    if (!response.ok) throw await failed('pinecone', response)
  }
  return {
    name: 'pinecone',
    async upsert(docs) {
      // One request takes 1000 vectors at most: keep the batch size of the indexer below it.
      const vectors = await Promise.all(
        docs.map(async doc => ({
          id: doc.id,
          values: await options.embed(options.text(doc)),
          metadata: metadataOf(doc),
        })),
      )
      await post('/vectors/upsert', { ...namespace, vectors })
    },
    delete: ids => post('/vectors/delete', { ...namespace, ids }),
  }
}
