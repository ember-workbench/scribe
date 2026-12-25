---
'@scribe-ts/server': patch
---

Fixes from a polish round.

- A hybrid query with facets works on Postgres. Before, each such query gave 422.
- The write wrapper passes an answer with no body (204). Before, it gave 500 after the commit.
- Two requests with one `X-Command-Client-Id` at the same time apply the write only once. `saveReplay` of a `CommandStore` must throw when another request already kept a reply.
- A job starts after the commit. The status in the 202 answer is always `queued`.
- `postgresStore` gives its client back when `BEGIN` fails, and gives it back only once.
- `sendWebResponse` sends each `Set-Cookie` header.
- A security fix for the policy filter of a Typesense token.
- A filter, a semantic part, a cursor or a path with a wrong shape gives 422, the first page or 404, and not 500.
