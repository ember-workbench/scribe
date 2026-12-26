# @scribe-ts/next

The Next.js adapter of `@scribe-ts/server`. It uses only the Web `Request` and `Response` of
route handlers, so it does not depend on `next`. Use the Node.js runtime: `record()` uses
`AsyncLocalStorage`.

```ts
// app/scribe/[...path]/route.ts
import { scribeRoutes } from '@scribe-ts/next'
export const { GET, POST } = scribeRoutes(server)

// app/notes/[id]/route.ts: a logged write
import { logged } from '@scribe-ts/next'
export const PATCH = logged(server, async request => updateNote(request))
```

Part of [Scribe](https://ember-workbench.dev/scribe/). Not released yet.
