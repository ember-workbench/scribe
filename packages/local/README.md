# @scribe-ts/local

An in-browser search index for Scribe, on Orama or MiniSearch. It is the reference adapter of
the search suite of `@scribe-ts/conformance`.

Part of [Scribe](https://ember-workbench.dev/scribe/). Not released yet.

```ts
import { defineIndex, defineScribe } from '@scribe-ts/core'
import { local } from '@scribe-ts/local'

const books = defineIndex<Book>()({
  name: 'books',
  searchable: ['title', 'author'],
  facets: ['genre'],
})

export const scribe = defineScribe({
  docs: local({ engine: 'orama', indexes: { books: { schema: books, docs: BOOKS } } }),
})
```

## The engines

| Feature                                    | `orama` | `minisearch` |
| ------------------------------------------ | ------- | ------------ |
| Text, typo, highlight                      | yes     | yes          |
| Filters, facets, sort, pages               | yes     | yes          |
| Vector (`semantic.vector`, or `embed`)     | yes     | no           |
| Hybrid (typed words and `semantic.vector`) | yes     | no           |

The engine matches and ranks the typed words (and the vector, on Orama). The provider then
applies the filter, counts the facets, sorts and cuts the page in JavaScript, so both engines
give the same answer for the same filter (ADR 0040).

- Typo tolerance is one edit. MiniSearch allows it only on words of more than three letters.
- Each typed word must match. The last word also matches as a prefix (Orama: each word).
- The provider indexes the documents on the first search of an index. It does not change them.
- A vector search keeps the documents whose cosine similarity is 0 or more.
