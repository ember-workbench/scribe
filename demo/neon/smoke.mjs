// A smoke test of a running demo backend: the catalog, three kinds of search, a shelf write with
// undo, the token, and the limits. It stops at the first failure.
//
//   node demo/neon/smoke.mjs <function URL> [<Data API URL>]
import { readFileSync } from 'node:fs'

const [base = '', dataApi = ''] = process.argv.slice(2)
if (!base) throw new Error('Usage: node demo/neon/smoke.mjs <function URL> [<Data API URL>]')
const root = base.replace(/\/$/, '')
const visitor = String(Math.floor(Math.random() * 1e11))
const headers = {
  'content-type': 'application/vnd.api+json',
  origin: 'https://joegaudet.com',
  'x-demo-visitor': visitor,
}
const books = JSON.parse(readFileSync(new URL('data/books.json', import.meta.url), 'utf8'))

function check(condition, message) {
  if (!condition) throw new Error(`FAIL: ${message}`)
  console.log(`ok: ${message}`)
}

async function call(method, path, body, extra = {}) {
  const response = await fetch(`${root}/scribe${path}`, {
    method,
    headers: { ...headers, ...extra },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })
  const text = await response.text()
  return {
    status: response.status,
    headers: response.headers,
    body: text ? JSON.parse(text) : null,
  }
}

const search = async (index, query) => {
  const r = await call('POST', '/search-results', {
    data: [{ type: 'searches', attributes: { index, query } }],
  })
  if (r.status !== 200) throw new Error(`search ${index}: ${r.status} ${JSON.stringify(r.body)}`)
  return r.body.data[0].attributes
}
const titles = result => result.hits.map(hit => hit.document.title)
const run = (command, args = {}, extra = {}) =>
  call(
    'POST',
    '/command-runs',
    {
      data: {
        type: 'command-runs',
        attributes: { command, arguments: args, context: { visitor } },
      },
    },
    extra,
  )

const catalog = await call('GET', '/commands?filter[context]=visitor')
const ids = catalog.body.data.map(c => c.id)
check(ids.includes('shelf.add') && ids.includes('book.open'), `the catalog: ${ids.join(', ')}`)
check(
  catalog.headers.get('access-control-allow-origin') === 'https://joegaudet.com',
  'CORS allows joegaudet.com',
)

const holmes = await search('books', { q: 'sherlock holmes', perPage: 5, facets: ['genre'] })
check(
  titles(holmes).some(t => /sherlock|baskervilles|scarlet/i.test(t)),
  `hybrid (Neon BM25 + vector) keyword: ${titles(holmes).slice(0, 3).join(' | ')}`,
)
check((holmes.facets.genre ?? []).length > 0, 'facet counts')

const moby = books.find(book => book.title.startsWith('Moby'))
const near = await search('books', { q: '', perPage: 3, semantic: { vector: moby.embedding } })
check(titles(near)[0]?.startsWith('Moby'), `vector: ${titles(near).join(' | ')}`)

const typo = await search('books-fts', { q: 'frankenstien', perPage: 3 })
check(
  titles(typo).some(t => /frankenstein/i.test(t)),
  `fts with a typo: ${titles(typo).join(' | ')}`,
)

const added = await run('shelf.add', { book: moby.id })
check(
  added.status === 201 && added.headers.get('x-command-seq'),
  `shelf.add logs a write (${added.status})`,
)
const history = await call('GET', `/history-entries?filter[scope]=visitor:${visitor}`)
const entry = history.body.data[0]
check(entry?.attributes.command === 'shelf.add', 'the history entry')
const undo = await call('POST', '/undos', {
  data: { type: 'undos', attributes: { entry: entry.id } },
})
check(undo.status === 201 && undo.body.data.attributes.undone, 'the undo')
const options = await call('GET', '/commands/shelf.remove/options?filter[step]=item')
check(options.body.data.length === 0, 'the shelf is empty after the undo')

const other = await call('GET', `/history-entries?filter[scope]=visitor:${visitor}`, null, {
  'x-demo-visitor': '1',
})
check(
  other.status === 200 && other.body.data.length === 0,
  'the history of another visitor has only the own entries',
)

const token = await fetch(`${root}/demo/data-api-token`).then(r => r.json())
check(typeof token.token === 'string' && token.token.split('.').length === 3, 'a Data API token')
const jwks = await fetch(`${root}/.well-known/jwks.json`).then(r => r.json())
check(jwks.keys?.[0]?.kty === 'EC' && !('d' in jwks.keys[0]), 'the JWKS has only the public key')

if (dataApi) {
  const rpc = await fetch(`${dataApi.replace(/\/$/, '')}/rpc/scribe_search`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token.token}` },
    body: JSON.stringify({ request: { index: 'books', query: { q: 'dracula', perPage: 3 } } }),
  })
  const result = await rpc.json()
  check(
    rpc.status === 200,
    `the Data API search (${rpc.status} ${rpc.status === 200 ? '' : JSON.stringify(result)})`,
  )
  const shelf = await fetch(`${dataApi.replace(/\/$/, '')}/shelf_items`, {
    headers: { authorization: `Bearer ${token.token}` },
  })
  check(shelf.status !== 200, `the Data API refuses the shelves (${shelf.status})`)
}
console.log('smoke: all checks pass')
