# Installation

All Scribe packages have the same version and release together. Install only the packages that
your app uses.

## The npm packages

The npm packages need Ember 6.12 or later and `@glimmer/component` 2 or later.

| Package                      | Use it for                                                                   |
| ---------------------------- | ---------------------------------------------------------------------------- |
| `@scribe-ts/core`            | `defineScribe`, `defineIndex`, the query model and the types.                |
| `@scribe-ts/ember`           | `<Search>`, `searchResource`, `searchQueryParams` and `pushHits`.            |
| `@scribe-ts/palette`         | The palette, `Command`, `CommandRegistry`, `commandContext`, the undo stack. |
| `@scribe-ts/commands-client` | The client of the command protocol. The palette needs it for a server.       |
| `@scribe-ts/protocol`        | The types and the header names of the protocol.                              |
| `@scribe-ts/test-support`    | The harnesses, `FakeSearchProvider` and `FakeCommandServer`.                 |
| `@scribe-ts/conformance`     | The test suites for new adapters and servers. Most apps do not need it.      |
| `@scribe-ts/cli`             | The `scribe` CLI. It copies the source into your app. Use it with `npx`.     |

```bash
pnpm add @scribe-ts/core @scribe-ts/ember @scribe-ts/palette
pnpm add -D @scribe-ts/test-support
```

Or copy the source into your app, so that you can change it
([Copy the source](copy.md)):

```bash
npx @scribe-ts/cli add search palette
```

`@warp-drive/core` 5.9 or later is an optional peer dependency of `@scribe-ts/ember`.
`pushHits` works with any store that has a `push()` method. Both Ember packages use `@ember-joinery/ember` for their parts.

Add one package for each search provider:

| Provider                  | Package                    | Part to copy    |
| ------------------------- | -------------------------- | --------------- |
| Typesense                 | `@scribe-ts/typesense`     | `typesense`     |
| Meilisearch               | `@scribe-ts/meilisearch`   | `meilisearch`   |
| Algolia                   | `@scribe-ts/algolia`       | `algolia`       |
| Elasticsearch, OpenSearch | `@scribe-ts/elasticsearch` | `elasticsearch` |
| Postgres (server route)   | `@scribe-ts/postgres`      | `postgres`      |
| Postgres (PostgREST)      | `@scribe-ts/postgrest`     | `postgrest`     |
| In-browser index          | `@scribe-ts/local`         | `local`         |
| Pinecone                  | `@scribe-ts/pinecone`      | `pinecone`      |

To copy a provider instead, give its part to the CLI:

```bash
npx @scribe-ts/cli add typesense
```

## The Node server

`@scribe-ts/server` is the command server for Node. It needs no web framework. Add the host
adapter for your framework:

| Framework | Package              | Peer dependency |
| --------- | -------------------- | --------------- |
| Express   | `@scribe-ts/express` | `express` 4.21+ |
| Fastify   | `@scribe-ts/fastify` | `fastify` 5+    |
| Hono      | `@scribe-ts/hono`    | `hono` 4+       |
| Next.js   | `@scribe-ts/next`    | `next` 15+      |

```bash
pnpm add @scribe-ts/server @scribe-ts/express
```

For `postgresStore` or `postgresSearch`, add `pg` 8 or later. It is an optional peer dependency.

## The Rails gem

`scribe-rails` needs Ruby 3.3 or later, and Rails 7.1 or later (below 9).

```ruby
# Gemfile
gem "scribe-rails"
```

## The Python wheels

Both wheels need Python 3.11 or later.

| Wheel            | Needs                                           |
| ---------------- | ----------------------------------------------- |
| `scribe-django`  | `django` 4.2+, `jsonschema` 4.21+               |
| `scribe-fastapi` | `fastapi` 0.121+, `jsonschema`, `sqlalchemy` 2+ |

```bash
pip install scribe-django
pip install scribe-fastapi
```

For Postgres search, install the `psycopg` 3 driver in your app.

## The Composer package

`joegaudet/scribe-laravel` needs PHP 8.2 or later and Laravel 11 or 12. It is not
`knuckleswtf/scribe`.

```bash
composer require joegaudet/scribe-laravel
```

## The next step

Build a search box and a palette in the [quick start](quick-start.md).
