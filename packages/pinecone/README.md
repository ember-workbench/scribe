# @scribe-ts/pinecone

The Pinecone vector adapter for Scribe. It calls the Pinecone data plane REST API with `fetch`.
It does not use the Pinecone client.

Part of [Scribe](https://ember-workbench.dev/scribe/). Not released yet.

## Use it through a proxy only

Pinecone has no key that is safe in a browser (ADR 0002). The adapter sends no key. It sends
`POST {baseUrl}/{index}/query` with the body of the Pinecone `query` operation. The proxy on
your server must:

1. Find the host of the index. Give a 404 for an index that the user may not read.
2. Add the `Api-Key` header, and add the metadata filter of the user to the `filter`.
3. Send the body to `https://{index_host}/query`, and give back the answer.

```ts
import { defineScribe } from '@scribe-ts/core'
import { pinecone } from '@scribe-ts/pinecone'

export const scribe = defineScribe({
  books: pinecone({ baseUrl: '/pinecone', embed: text => myModel.embed(text) }),
})
```

## Options

| Option       | Description                                                            |
| ------------ | ---------------------------------------------------------------------- |
| `baseUrl`    | The URL of the proxy.                                                  |
| `embed`      | Gives the vector of the typed words (ADR 0004). Scribe ships no model. |
| `apiVersion` | The `X-Pinecone-Api-Version` header. The default is `2026-07`.         |
| `fetch`      | The `fetch` function. The tests give one that replays answers.         |

## Features

`vector` and `filters` only. Pinecone is a vector index, so the provider does not declare
`text`.

- A query with `semantic.vector` uses that vector. A query with typed words and no vector calls
  `embed()`. A query with neither gets an `unsupported` error.
- Facets and sort get an `unsupported` error. Hits have no highlights.
- Each document is the `metadata` of the match, with the match `id` as `id`.
- Pinecone has no offset. Page `n` asks for `n × perPage` matches (`topK`, at most 10000), and
  gives the last page of them. `total` is the number of matches, and `totalExact` is false.
- `multiSearch()` sends the searches at the same time. Pinecone has no multi-search.
- The filter `not` moves down to the fields (`$eq` becomes `$ne`, `$lt` becomes `$gte`).

## Tests

Pinecone has no Docker image (ADR 0005). The fixtures follow the documented response schema,
and their matches come from the vectors of the suite books. The test file cites the pages.
