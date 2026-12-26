# @scribe-ts/hono

The Hono adapter of `@scribe-ts/server`.

```ts
import { scribe, scribeWrites } from '@scribe-ts/hono'

app.all('/scribe/*', scribe(server)) // the Scribe routes
app.patch('/notes/:id', scribeWrites(server), updateNote) // a logged write
```

Part of [Scribe](https://ember-workbench.dev/scribe/). Not released yet.
