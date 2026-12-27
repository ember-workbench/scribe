# The command protocol

This document is the contract of ADR 0009 and ADR 0010. `@scribe-ts/protocol` has the same
types, and `@scribe-ts/conformance` checks each server against this document over HTTP.

All bodies are JSON:API documents with the media type `application/vnd.api+json`. All routes
are below a mount path that the host chooses, for example `/scribe`.

## Routes

| Method | Route                    | Answer                                          |
| ------ | ------------------------ | ----------------------------------------------- |
| GET    | `/commands`              | 200, the commands that the user may run         |
| GET    | `/commands/{id}/options` | 200, one page of options for one step           |
| POST   | `/command-runs`          | 201 (done or failed) or 202 (queued or running) |
| GET    | `/command-runs/{id}`     | 200, the run                                    |
| GET    | `/history-entries`       | 200, one page of history, newest first          |
| POST   | `/undos`                 | 201, the history entry after the undo           |
| POST   | `/redos`                 | 201, the history entry after the redo           |
| POST   | `/search-tokens`         | 201, a scoped search key (ADR 0002)             |

### Query parameters

- `GET /commands`: `filter[context]` is a comma-separated list of the context keys that the
  client has, for example `filter[context]=note`. The server lists a command only when the
  client has each key in its `needs`. With no filter, the server lists all allowed commands.
- `GET /commands/{id}/options`: `filter[step]` (required), `filter[q]` (the typed text),
  `page[size]` (default 20, max 100), `page[cursor]`. The answer has `links.next`, or null on
  the last page.
- `GET /history-entries`: `filter[scope]` (required), `page[size]`, `page[cursor]`.

### Run

The request body:

```json
{
  "data": {
    "type": "command-runs",
    "attributes": {
      "command": "note.rename",
      "arguments": { "title": "New title" },
      "context": { "note": "1" }
    }
  }
}
```

The server checks, in this order:

1. The command exists. Else 404 `not-found`.
2. The [policy hook](#the-policy-hooks) allows the user. Else 403 `forbidden`.
3. Each key in `needs` is in `context`. Else 422 `invalid-arguments` with
   `source.pointer` `/data/attributes/context`.
4. The arguments match the JSON Schema. Else 422 `invalid-arguments`, one error for each
   problem, with `source.pointer` `/data/attributes/arguments/<field>`.
5. The headers (below) are well formed. Else 400 `bad-header`.

A run is only for the user that started it. For another user, `GET /command-runs/{id}` gives
404 `not-found`, as for a run that does not exist. A server that moves a job on at each GET does
not do it for another user. A request with no user gets only a run that a request with no user
started.

### The policy hooks

The app decides with hooks what a user may do (ADR 0012). There is a hook for a command, for a search
index, for the search tokens and for the history (see "What a user may read"). A hook permits only when
it says yes:

| The hook            | A command, an index or the tokens                    | The history                         |
| ------------------- | ---------------------------------------------------- | ----------------------------------- |
| gives `true`        | Permits.                                             | Permits all log rows of the scope.  |
| gives `false`       | Refuses with 403 `forbidden`.                        | Permits only the own log rows.      |
| gives nothing       | Refuses, as `false` does.                            | Permits only the own log rows.      |
| gives another value | The server decides: see below.                       | Permits only the own log rows.      |
| fails with an error | Refuses. The server gives an error and does no work. | Refuses. The server gives an error. |
| is not there        | Permits.                                             | Permits only the own log rows.      |

- "Nothing" is the empty value of the language: `undefined`, `null`, `nil` or `None`. A function that
  ends with no answer gives it.
- The language can make nothing impossible, for example with the type `bool` of a method in PHP. Then
  it is an error, and an error refuses.
- A server must take `true`, and it must refuse `false` and nothing. For another value, the languages
  are different. A server can permit a value that its language counts as true, for example a record.
  It can also permit only `true`, as Rails does for a command. So an app that uses more than one
  server gives `true` or `false`.
- In a language with asynchronous functions, a promise or a coroutine is not an answer. The server waits
  for the answer, or it gives an error.
- Something that is not a function is not a hook, for example `false`. It is an error, and it does not
  mean "no hook".

A command that its hook refuses is not in the catalog. The options of its steps and a run give 403
`forbidden`, and so do an undo and a redo of its entry.

### What a user may read

The app decides who reads the history of a scope (ADR 0019). A server has one hook for it. The
hook gets the user and the scope.

- `true`: the user may read the log rows of all users in the scope.
- Another answer, or an app with no hook: the user may read only the own log rows. A value that
  counts as true is another answer too, for example `1` or a text. The own log rows are the
  rows whose actor has the id of the user. A request with no user has no own log rows.

A server applies this rule to each answer that has data of the log:

- `GET /history-entries` gives the entries that have a log row in the scope that the user may
  read. The pages, the cursors and the order count only these log rows.
- A history entry has only the log rows that the user may read. `changes` has their changes. The
  other attributes come from the newest of them. When the entry has a log row that the user may
  not read, `undoable` is false.
- An undo and a redo need an entry whose log rows the user may read, all of them. Else the answer
  is 403 `forbidden`.
- The `meta` of a 409 `stale` error has the `actor` and the `seq` of the last write only when the
  user may read that log row. Else both are null. `version` is always the version of the record.

A page can have fewer entries than `page[size]`. Only `links.next` shows that there is a next
page.

### Undo and redo

The body is `{ "data": { "type": "undos", "attributes": { "entry": "<history entry id>" } } }`.
An undo reverts all commands of the group of the entry, newest change first. It is refused
with 409 `stale` when a record is not at its logged `versionAfter`, and with 409
`not-writable` when the entry is already undone (or, for a redo, not undone).

The server checks, in this order:

1. The entry exists. Else 404 `not-found`.
2. The user may read each log row of the entry. Else 403 `forbidden`.
3. The policy hook of each command of the entry allows the user. Else 403 `forbidden`, and nothing
   changes. A command that is not in the catalog of the server has no hook.
4. The entry is not undone (or, for a redo, it is undone). Else 409 `not-writable`.
5. Each record is at its logged version (or, for a redo, at the version that the undo wrote). Else
   409 `stale`.

For a run of another user, the policy hook gets the context of that run. The server finds the
context with the `X-Command-Client-Id` of the run. The hook gets an empty context, as for the
catalog, for a run of the same user, for a run with no `X-Command-Client-Id`, for a run whose
answer the server no longer has, and for a write of the host.

## Headers

| Header                | Where    | Rule                                                                |
| --------------------- | -------- | ------------------------------------------------------------------- |
| `X-Command`           | request  | `<id>` or `<id>; scope=<kind>:<number>`. Malformed: 400.            |
| `X-Command-Group`     | request  | A UUID. Commands with the same group are one history entry.         |
| `X-Command-Client-Id` | request  | A UUID. A retry with the same id and user answers the first result. |
| `If-Match`            | request  | `2`, `"2"`, `W/"2"`, or `*`. A newer record: 409 `stale`.           |
| `X-Command-Seq`       | response | The sequence number of the log row of a logged write.               |

The run route reads the same headers. The command id comes from the body there, so `X-Command`
gives only the scope.

A 409 `stale` error has `meta`: `{ "actor": { "id": "…" } | null, "seq": n | null,
"version": n | null }`. `actor` and `seq` are null when no log row has the record, and when the
user may not read the log row (see "What a user may read").

## The conformance app

Each server ships a small app for the conformance suite. It has the commands below, on one
model, `note` (`id`, `title`, `body`, `version`), in a store that starts with these rows:

| id  | title   | body    | version |
| --- | ------- | ------- | ------- |
| `1` | `Alpha` | `one`   | 1       |
| `2` | `Beta`  | `two`   | 1       |
| `3` | `Gamma` | `three` | 1       |

The app has two users. A request with the header `X-Test-User: ada` is Ada. A request with
`X-Test-User: bob` is Bob. A request without the header is Ada. The policy hooks give these answers:

| The hook                                  | Ada     | Bob                                                                                               |
| ----------------------------------------- | ------- | ------------------------------------------------------------------------------------------------- |
| `admin.purge`                             | `true`  | `false`                                                                                           |
| `note.delete`                             | `true`  | Nothing for the context `{ "note": "1" }`, `false` for the context `{ "note": "3" }`, else `true` |
| `policy.none`                             | Nothing | Nothing                                                                                           |
| The history                               | `true`  | `true` for the scope `team:1`, the text `yes` for the scope `text:1`, else `false`                |
| The [search tokens](#post-search-tokens)  | `true`  | `false` for `algolia`, nothing for `meilisearch`, else `true`                                     |
| The search index `books`, if there is one | `true`  | Nothing                                                                                           |

The other commands have no hook.

`POST /test/reset` puts the store and the log back to the start rows. Only the conformance app
has this route.

| Command       | Needs  | Arguments (JSON Schema)                  | Steps                                 | Undoable | Behavior                                                                                                                                                                                                            |
| ------------- | ------ | ---------------------------------------- | ------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `nav.home`    |        | `{}`                                     |                                       | no       | Result `{ "href": "/" }`.                                                                                                                                                                                           |
| `note.create` |        | `title`: string, 1 to 80 chars, required |                                       | yes      | Makes a note with the next free id. Result `{ "id": "<id>" }`.                                                                                                                                                      |
| `note.rename` | `note` | `title`: string, 1 to 80 chars, required |                                       | yes      | Sets the title of the context note. Checks `If-Match` against `version`.                                                                                                                                            |
| `note.delete` | `note` | `{}`                                     |                                       | yes      | Deletes the context note.                                                                                                                                                                                           |
| `note.open`   |        | `note`: string, required                 | `note`, source `server`, preview true | no       | Result `{ "href": "/notes/<id>" }`. Options: the notes whose title has `q`, case-insensitive, ordered by id. Option `label` is the title, `value` is the id, `kind` is `Note`, `preview` is `{ "body": "<body>" }`. |
| `note.export` |        | `{}`                                     |                                       | no       | A job. The first GET answers `running` with progress 0.5. The second GET answers `done` with result `{ "count": <number of notes> }`.                                                                               |
| `policy.none` |        | `{}`                                     |                                       | no       | Its policy hook gives nothing, so no user may run it.                                                                                                                                                               |
| `admin.purge` |        | `{}`                                     |                                       | yes      | Only Ada. Deletes all notes.                                                                                                                                                                                        |

The scope of each write is `notes:1`, unless `X-Command` gives another scope. The suite uses
`team:1` for the writes whose history Bob may read.

## Search

The `postgres` adapter of `@scribe-ts/postgres` calls this route. Each server serves it for
the indexes that the host configures (ADR 0003).

### `POST /search-results`

The body has one or more searches. The answer has one result for each search, in the same
order. One search is a list of one.

```json
{
  "data": [
    {
      "type": "searches",
      "attributes": {
        "index": "books",
        "query": {
          "q": "dune",
          "filter": { "field": "genre", "op": "eq", "value": "science-fiction" },
          "facets": ["genre"],
          "sort": [{ "field": "year", "direction": "asc" }],
          "highlight": ["title"],
          "page": 1,
          "perPage": 20,
          "typo": true
        }
      }
    }
  ]
}
```

`query` is the `SearchQuery` of `@scribe-ts/core` without `signal`. The `Filter` tree goes
as it is. `semantic.vector` is a list of numbers.

The answer (200):

```json
{
  "data": [
    {
      "type": "search-results",
      "id": "0",
      "attributes": {
        "hits": [
          {
            "id": "1",
            "document": { "id": "1", "title": "Dune" },
            "score": 0.92,
            "highlights": { "title": [{ "text": "Dune", "match": true }] }
          }
        ],
        "total": 1,
        "totalExact": true,
        "page": 1,
        "perPage": 20,
        "facets": { "genre": [{ "value": "science-fiction", "count": 1 }] },
        "tookMs": 3
      }
    }
  ]
}
```

The `id` of a result is its position in the request, as a string. The adapter puts the hit
object in `Hit.raw` and the result object in `SearchResult.raw`.

Errors:

| Status | Code                | When                                                                       |
| ------ | ------------------- | -------------------------------------------------------------------------- |
| 404    | `not-found`         | No index with that name. `source.pointer` is `/data/<n>/attributes/index`. |
| 403    | `forbidden`         | The [policy hook](#the-policy-hooks) refuses the user for that index.      |
| 422    | `invalid-arguments` | A field that the index does not have, or a bad filter, sort or page.       |
| 422    | `unsupported`       | The query needs a feature that the index strategy does not have.           |

The policy hook of an index can add a filter for the user (for example `owner = <user>`).
The server joins it to the query filter with `and`. The client cannot remove it.

### `POST /search-tokens`

Mints a scoped key for a hosted engine (ADR 0002). The body:

```json
{ "data": { "type": "search-tokens", "attributes": { "provider": "typesense", "index": "books" } } }
```

The answer (201):

```json
{
  "data": {
    "type": "search-tokens",
    "id": "typesense:books:<user>",
    "attributes": {
      "provider": "typesense",
      "index": "books",
      "token": "<scoped key>",
      "expiresAt": "2026-12-03T12:00:00Z"
    }
  }
}
```

`provider` is `algolia`, `typesense` or `meilisearch`. A provider or index that the host did
not configure gives 404 `not-found`. A user that the policy refuses gives 403 `forbidden`.
`expiresAt` is in the future. The token has the filter of the policy hook in it. The `id` is
`<provider>:<index>:<user id>`.

The token formats. The suite decodes each token and checks its signature with the key:

| Provider    | Token                                                                                                                                                                          | Policy filter `owner = ada` |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------- |
| Typesense   | `base64(digest + key[0:4] + json)`. `json` is `{"filter_by": …, "expires_at": <seconds>}`. `digest` is `base64(HMAC-SHA256(key, json))`.                                       | `` owner:=`ada` ``          |
| Meilisearch | A JWT, HS256, signed with the key. Payload: `{"searchRules": {"<index>": {"filter": …}}, "apiKeyUid": "<uid>", "exp": <seconds>}`. Base64url, no padding.                      | `owner = "ada"`             |
| Algolia     | `base64(hex(HMAC-SHA256(key, query)) + query)`. `query` is the URL-encoded `filters`, `validUntil` (seconds) and `restrictIndices`. The HMAC uses the query bytes as they are. | `owner:"ada"`               |

Sources: [Typesense](https://typesense.org/docs/latest/api/api-keys.html#generate-scoped-search-key),
[Meilisearch](https://www.meilisearch.com/docs/learn/security/generate_tenant_token_scratch),
[Algolia](https://www.algolia.com/doc/libraries/sdk/methods/search/generate-secured-api-key).
The fake server of `@scribe-ts/test-support` is the reference (`fake-command-server/tokens.ts`).

### The search part of the conformance app

The conformance app has one search index, `books`, with the `BOOKS` data set of
`@scribe-ts/conformance` and the schema `BOOKS_SCHEMA`. A server in another language reads
both from `packages/conformance/fixtures/books.json`. Each book has a vector `embedding` (64
numbers, from the test embedder `embedText` of `@scribe-ts/conformance`), so a server does not
compute vectors.

A query on a field that the index does not have gives 422 `invalid-arguments`. The fields of
the index are `id`, the searchable fields, the facets and the sortable fields. A sort is only
on `id` or a sortable field. It needs Postgres, so it runs only when
the server entry of the suite gives a Postgres URL (see `packages/conformance/README.md`).

The conformance app also configures token minting for `typesense` (search key
`conformance-typesense-key`), `meilisearch` (key `conformance-meili-key`, key uid
`00000000-0000-4000-8000-000000000001`) and `algolia` (search key
`conformance-algolia-key`), on the index `books`. The policy filter is `owner = <user>`. Bob
may not get a token for `algolia` or `meilisearch`.
