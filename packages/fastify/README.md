# @scribe-ts/fastify

The Fastify adapter of `@scribe-ts/server`.

```ts
import { scribe, scribeWrites } from '@scribe-ts/fastify'

await app.register(scribe, { server }) // the Scribe routes below /scribe
await app.register(async scope => {
  await scope.register(scribeWrites, { server }) // the write wrapper for this scope
  scope.patch('/notes/:id', updateNote)
})
```

`scribe` adds a body parser for `application/vnd.api+json` in its own scope.

Part of [Scribe](https://ember-workbench.dev/scribe/). Not released yet.
