# @scribe-ts/express

The Express adapter of `@scribe-ts/server`.

```ts
import express from 'express'
import { scribe, scribeErrors, scribeWrites } from '@scribe-ts/express'

app.use('/scribe', scribe(server)) // the Scribe routes
app.patch('/notes/:id', express.json(), scribeWrites(server), updateNote) // a logged write
app.use(scribeErrors(server)) // a StaleError of a route gives 409 stale
```

`scribeWrites` writes the log row before the answer goes out. So the route must send its
answer with one `res.end()`. `res.json()` and `res.send()` do this.

Part of [Scribe](https://ember-workbench.dev/scribe/). Not released yet.
