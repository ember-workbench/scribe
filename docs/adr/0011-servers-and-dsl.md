# 0011: Six servers, one idiomatic DSL each, JSON Schema arguments

## Status

Proposed (plan, 2026-12-03). ADR 0018 replaces the Node, Next.js and Python lines.

## Decision

- Node and Next.js: `defineCommand()` in `@scribe-ts/server`, with Express, Fastify, Hono
  and Next adapters.
- Rails: a `Scribe::Command` class in the `scribe-rails` engine.
- Django and FastAPI: a `@command` decorator.
- Laravel: a command class and a service provider.
- Arguments are JSON Schema in every stack. The client builds steps from the schema. Each
  server checks the schema before it runs a command.
- Each server passes the command conformance suite. A server is done only when the whole
  suite is green.
