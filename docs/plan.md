# Scribe plan

Scribe is the Ember Workbench tool for search and a command palette. It has one search
component with providers that you can change, a command palette, and command servers for
Rails, Django, FastAPI, Next.js, Node and Laravel. It also ships indexers, scoped-key
minting, a server command log with undo and redo, a marketing site and a guide.

A scribe is a sharp tool that marks the line on a board. Before you cut, you find the line.

The user made the decisions below through 30 questions on 2026-12-03. Each decision group
has an ADR in `docs/adr/`.

## Examples that this plan follows

| Example                                 | Where                                                     | What Scribe takes from it                                                                                         |
| --------------------------------------- | --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Meridian provider layer                 | `~/dev/meridian`, ADRs 0006, 0007, 0008, 0013             | One interface for each capability, one package for each provider, a `define…()` object, `raw`, key or `baseUrl`.  |
| Casefleet command palette (design only) | `~/dev/product__commands/frontend/app/components/command` | States, section rank, steps with paged options, preview pane, cheatsheet, key rules. New code, no domain names.   |
| Casefleet command log (design only)     | `~/dev/product__commands/cf_api/commands/README.md`       | `X-Command`, `X-Command-Group`, `X-Command-Client-Id`, `If-Match`, change rows with before and after, `Reverter`. |
| Benchdog polyglot repo                  | `~/dev/benchdog`                                          | `packages/`, `ruby/`, `python/` layout, one conformance suite for all servers, Node host adapters.                |
| Dovetail                                | `~/dev/dovetail/docs/plan.md`                             | Plan shape, quality bar, Joinery components, site and guide milestones, `workbench` CLI work.                     |
| cmdk / command-score                    | npm `cmdk`                                                | The idea of the fuzzy scorer. Scribe writes its own scorer.                                                       |

## Decisions

| #   | Topic             | Decision                                                                                                                          |
| --- | ----------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Repo              | One polyglot monorepo `joegaudet/scribe` for search, palette and servers. One site, one guide.                                    |
| 2   | Name              | Scribe. npm `@scribe-ts/*`, gem `scribe-rails`, PyPI `scribe-django` and `scribe-fastapi`, Packagist `joegaudet/scribe-laravel`.  |
| 3   | Coupling          | Search feeds the palette: the Search section and the options of command steps. Each part also works alone.                        |
| 4   | Ember             | 6.12 and later. Stories live in `app/`.                                                                                           |
| 5   | Providers         | Typesense, Meilisearch, Algolia, Postgres, Elasticsearch/OpenSearch, in-browser (Orama, MiniSearch), pgvector and Pinecone.       |
| 6   | Postgres access   | Two adapters: `postgres` (calls the Scribe server endpoint) and `postgrest` (Neon Data API, Supabase, PostgREST RPC).             |
| 7   | Keys              | The server packages mint scoped keys. Every adapter also accepts a `baseUrl` proxy.                                               |
| 8   | Search features   | Read only: query, filters, facets, highlights, sort, pages, typo settings, `raw`.                                                 |
| 9   | Indexing          | The server packages ship model hooks, a reindex task and a background job for each engine.                                        |
| 10  | Vectors           | pgvector with a host `embed(text)` function, and Pinecone. Typesense, Meilisearch and Elastic use their own hybrid modes.         |
| 11  | Postgres strategy | tsvector + pg_trgm, BM25 (ParadeDB `pg_search`, and Neon `lakebase_text`; see ADR 0003), pgvector hybrid with RRF.                |
| 12  | Adapter tests     | One conformance suite. Unit tests use fixtures. CI runs the suite against real engines in Docker. Algolia and Pinecone: fixtures. |
| 13  | Search UI         | One yielding `<Search>` on Joinery, and a headless resource.                                                                      |
| 14  | Results           | Plain `Hit<T>` objects with `raw`. An optional helper pushes hits into the WarpDrive store.                                       |
| 15  | URL state         | An optional helper links query, filters and page to query params.                                                                 |
| 16  | Types             | `search<Doc>()` and a `defineIndex()` schema that gives the hit type and facet names.                                             |
| 17  | Palette features  | Steps with paged options and a preview pane, a cheatsheet, a context key registry, recents and ranking.                           |
| 18  | Registry          | A `{{command-context}}` modifier gives context from the DOM. Commands are defined in modules with `defineCommand()`.              |
| 19  | Matching          | A built-in fuzzy scorer, with recents and aliases. No dependency.                                                                 |
| 20  | Undo              | In 1.0: a client undo stack, a server command log, a history panel and an undo refusal UI.                                        |
| 21  | Command backend   | Catalog, step options, run, job and log.                                                                                          |
| 22  | Protocol          | JSON:API. One OpenAPI file and one conformance suite.                                                                             |
| 23  | Servers           | Rails, Django, FastAPI, Next.js, Node (Express, Fastify, Hono) and Laravel.                                                       |
| 24  | Auth              | Host policy hooks: `allowed(user, context)` for each command. Adapters for Pundit, Django permissions and a plain function.       |
| 25  | Demo host         | A free Neon project: Postgres, the Data API and one Neon Function for the command server. The site is static on GitHub Pages.     |
| 26  | Server DSL        | Idiomatic for each stack: a Rails class, a Python decorator, `defineCommand()` in Node and Next, a Laravel class.                 |
| 27  | Arguments         | JSON Schema. The client builds steps from it. Each server checks it.                                                              |
| 28  | Long runs         | Run returns a job resource, and the palette polls it. With Dovetail, the server pushes job and history updates.                   |
| 29  | Dogfood           | The guide uses the Scribe palette (Cmd+K) and the in-browser index. The marketing page shows the Neon demo.                       |
| 30  | Mode              | Autonomous to release. Draft PRs. I return with the one release command.                                                          |
| 31  | Quality bar       | Each component has a harness test and Jig stories. The project has a marketing site and a guide like the other projects.          |
| 32  | Duo rail          | A `<PaletteTrigger>` opens the palette by touch. On the iPhone Duo outer screen it goes into the Joinery shell rail (ADR 0018).   |

## Quality bar for every component

Each component task is done only when all of these items are true. This is an acceptance
criterion, not a note.

1. The component has a harness that extends `ComponentHarness` from `@harnessed-ts/*`. The
   harness ships in `@scribe-ts/test-support`.
2. All tests of the component use the harness and `@harnessed-ts/should` matchers
   (`await h.results.count.should.equal(3)`). Tests do not use `assert.*`, `expect(...)` or
   raw DOM queries.
3. Each guide sample, README sample and demo test uses the same harnesses and matchers.
4. The component has Jig stories. The stories are live at `ember-workbench.dev/scribe/stories/`,
   and the Jig homepage links to them.
5. The component uses Joinery components and tokens. Demos and stories use Joinery too.

The TDD rhythm applies to every behavior task. Write the test first, see it fail, then make
it pass. No test calls a paid service. Live tests against hosted engines are opt-in.

## Packages

### Client (npm, `packages/`)

| Package                                         | Contents                                                                                      |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `@scribe-ts/core`                               | The `SearchProvider` interface, `defineScribe()`, `defineIndex()`, `Hit<T>`, the query model. |
| `@scribe-ts/typesense`                          | Typesense adapter. REST with `fetch`. Native hybrid search.                                   |
| `@scribe-ts/meilisearch`                        | Meilisearch adapter. Native hybrid search.                                                    |
| `@scribe-ts/algolia`                            | Algolia adapter.                                                                              |
| `@scribe-ts/elasticsearch`                      | Elasticsearch and OpenSearch adapter. One package, a `flavor` option.                         |
| `@scribe-ts/postgres`                           | Calls the Scribe server search endpoint (JSON:API).                                           |
| `@scribe-ts/postgrest`                          | Calls PostgREST RPC search functions (Neon Data API, Supabase). Ships the SQL functions.      |
| `@scribe-ts/local`                              | In-browser index: Orama or MiniSearch engine, chosen by an option.                            |
| `@scribe-ts/pinecone`                           | Pinecone vector adapter, with a host `embed()`.                                               |
| `@scribe-ts/ember`                              | `<Search>` and its parts, the search resource, the URL helper, the WarpDrive helper.          |
| `@scribe-ts/palette`                            | The palette, the key registry, `defineCommand()`, the scorer, the undo stack, history panel.  |
| `@scribe-ts/commands-client`                    | The JSON:API client for the command protocol: catalog, options, run, jobs, history, undo.     |
| `@scribe-ts/test-support`                       | Harnesses, the fake search provider, the fake command server, fixtures.                       |
| `@scribe-ts/conformance`                        | The search adapter suite and the command server suite (HTTP, any language).                   |
| `@scribe-ts/server`                             | The framework-free Node command server, search endpoint, key minting and indexers.            |
| `@scribe-ts/express`, `fastify`, `hono`, `next` | Host adapters for `@scribe-ts/server`.                                                        |

### Servers (other languages)

| Package                    | Where                   | Contents                                                                                             |
| -------------------------- | ----------------------- | ---------------------------------------------------------------------------------------------------- |
| `scribe-rails` (gem)       | `ruby/scribe-rails`     | Engine, `Scribe::Command`, log, reverters, search endpoint, key minting, indexers, Pundit adapter.   |
| `scribe-django` (PyPI)     | `python/scribe-django`  | App, `@command`, log, reverters, search view, key minting, indexers, Django permission adapter.      |
| `scribe-fastapi` (PyPI)    | `python/scribe-fastapi` | Router, `@command`, log (SQLAlchemy), search route, key minting, indexers.                           |
| `joegaudet/scribe-laravel` | `php/scribe-laravel`    | Service provider, command class, log, search route, key minting, Scout-style indexers, Gate adapter. |

## Server feature matrix

Every cell is in 1.0. "Conf." means the command conformance suite checks it.

| Feature                    | Node + Next | Rails       | Django      | FastAPI     | Laravel     | Conf.              |
| -------------------------- | ----------- | ----------- | ----------- | ----------- | ----------- | ------------------ |
| Command catalog            | yes         | yes         | yes         | yes         | yes         | yes                |
| Step options (paged)       | yes         | yes         | yes         | yes         | yes         | yes                |
| Run                        | yes         | yes         | yes         | yes         | yes         | yes                |
| Jobs and polling           | yes         | yes         | yes         | yes         | yes         | yes                |
| Command log                | yes         | yes         | yes         | yes         | yes         | yes                |
| Write wrapper + `record()` | middleware  | concern     | mixin       | dependency  | middleware  | yes                |
| Undo and redo              | yes         | yes         | yes         | yes         | yes         | yes                |
| History                    | yes         | yes         | yes         | yes         | yes         | yes                |
| Policy hooks               | fn          | Pundit, fn  | perms, fn   | fn          | Gate, fn    | yes                |
| Postgres search endpoint   | yes         | yes         | yes         | yes         | yes         | yes                |
| Scoped key minting         | yes         | yes         | yes         | yes         | yes         | yes                |
| Indexers                   | all engines | all engines | all engines | all engines | all engines | no (engine suites) |

"All engines" means Typesense, Meilisearch, Algolia, Elasticsearch/OpenSearch, Postgres
(tsvector columns and triggers) and Pinecone (with the host `embed()`).

## Milestones

Each milestone is one branch and one draft PR, stacked on the one before it. Each milestone
ends with the full gate green: lint, types, unit tests, browser tests and conformance.

The first four milestones make one vertical slice: core, one provider, the palette and one
server, all checked by the conformance suites. The later milestones fan out.

### M0: Scaffold, protocol and test support

- Make the monorepo from the Millwork template: pnpm, changesets, Vitest, the tag-triggered
  `release.yml` and `scripts/publish.mjs`. Add `ruby/`, `python/` and `php/` on the Benchdog
  layout.
- Write the command protocol in `docs/protocol.md` (ADR 0009): resource types, headers,
  errors and the conformance app.
- Build `@scribe-ts/test-support`: the fake search provider, the fake command server (in
  memory, speaks the protocol), the first harness base.
- Build the two conformance suites as empty runners that load fixtures.

### M1: Search core and the in-browser provider

- `@scribe-ts/core`: the `SearchProvider` interface, `defineScribe()`, `defineIndex()`,
  `Hit<T>`, the query model, highlight segments, facet shape, error types.
- `@scribe-ts/local` with Orama and MiniSearch. It is the reference adapter for the suite.

### M2: Search UI

- `@scribe-ts/ember`: the search resource (debounce, cancel, stale results), `<Search>` with
  its yielded parts (input, results, hit, highlight, facets, pagination, empty, error), the
  URL helper and the WarpDrive helper.
- A harness for each part. Jig stories for each part on the fake provider.

### M3: Palette

- The palette statechart on Switchyard: Closed, Commands, Loading, Ready, LoadingMore,
  Running (ADR 0007).
- Sections and rank: Recent, Page, Go to, Search, App. The host can add sections.
- `defineCommand()`, the `{{command-context}}` modifier, the key registry with the
  Casefleet precedence rules (ADR 0008), the cheatsheet, the fuzzy scorer, recents.
- Steps with paged options from a search provider or from the server, and the preview pane.
- Harnesses and Jig stories for the palette, the cheatsheet, the preview pane and a menu item.

### M4: Node command server and the command client

- `@scribe-ts/server`: catalog, options, run, jobs, log, undo, redo, history, policy hooks,
  JSON Schema checks (Ajv). A storage interface with an in-memory store and a Postgres store.
- Host adapters: Express, Fastify, Hono, Next.js (route handlers).
- `@scribe-ts/commands-client` and the palette link to it: server commands show in the
  catalog, steps load server options, Run shows job progress.
- The command conformance suite runs against the Node server on each host adapter.

### M5: Undo, redo and history

- The client undo stack: local commands give `undo()`, server commands use the log.
- The history panel, the undo refusal UI (stale record, not writable), group undo.
- Server: change rows with before and after, `Reverter` registry, version checks.
- Optional Dovetail link: job and history push. Polling stays the default.

### M6: Hosted search adapters

- Typesense, Meilisearch, Algolia, Elasticsearch/OpenSearch, Pinecone.
- The search conformance suite runs each adapter on fixtures. CI runs Typesense,
  Meilisearch, Elasticsearch, OpenSearch and Postgres in Docker (`docker compose`).

### M7: Postgres search

- The SQL strategies: tsvector + pg_trgm, ParadeDB `pg_search` BM25, Neon `lakebase_text`
  BM25, pgvector with RRF hybrid (ADR 0003).
- The search endpoint in `@scribe-ts/server`. The `postgres` and `postgrest` adapters. The
  `postgrest` package ships the RPC SQL functions and a migration.
- CI: a ParadeDB image for `pg_search` and a pgvector image. `lakebase_text` runs only in an
  opt-in live test against Neon.

### M8: Scoped keys and indexers (Node)

- Key minting: Algolia secured keys, Typesense scoped keys, Meilisearch tenant tokens, each
  with filters from the host policy. A token route in each host adapter.
- Indexers: a document mapper, upsert and delete, a reindex task, batch sizes, a job hook.

### M9: Rails

- `scribe-rails`: the engine, `Scribe::Command`, the log with Active Record, reverters,
  jobs with Active Job, the Pundit adapter, the search endpoint, key minting, indexers with
  model callbacks and a rake task. RSpec. It passes the command conformance suite.

### M10: Django and FastAPI

- `scribe-django`: the app, `@command`, the log models, reverters, jobs (a Celery hook and a
  thread fallback), Django permissions, the search view, key minting, indexers with signals
  and a management command. pytest.
- `scribe-fastapi`: the router, `@command`, the log with SQLAlchemy, background jobs, the
  search route, key minting, indexers. Both pass the conformance suite.

### M11: Laravel

- `scribe-laravel`: the service provider, the command class, the log with Eloquent,
  reverters, queued jobs, the Gate adapter, the search route, key minting, indexers with
  model observers and an Artisan command. Pest. It passes the conformance suite.

### M12: Neon demo backend

- Create one free Neon project (`scribe-demo`) in `aws-us-east-2`, where Neon Functions run.
- Load the demo data set: a public-domain book catalog (Project Gutenberg metadata) with
  precomputed embeddings.
- Turn on the Data API with RPC search functions and CORS for `https://joegaudet.com`.
- Deploy one Neon Function: the Node command server on Hono with the Postgres store, and the
  Postgres search endpoint.
- A nightly reset of the demo log (a scheduled Function Trigger).

### M13: Site, marketing page, guide and stories

- The marketing page at `ember-workbench.dev/scribe/`. Above the fold: the palette and a live
  search box over the Neon demo. A provider switch shows each adapter (see ADR 0014 for
  which are live).
- The guide at `ember-workbench.dev/scribe/guide/`: a tutorial (a book catalog with search and a
  palette), one page for each provider, each server, indexers, keys, undo, testing on the
  fake provider and the fake server. The guide's own search uses the Scribe palette (Cmd+K)
  and the in-browser index.
- Jig stories at `ember-workbench.dev/scribe/stories/`, with a link from the Jig homepage.
- A bench card on the Workbench page in `joegaudet.github.io`, with a gem in the gem motif.

### M14: Release tooling

- `release.sh` has no Packagist support. Add it to the `oss-release` skill: split
  `php/scribe-laravel` into the `joegaudet/scribe-laravel` repo with `git subtree split`,
  tag it, and tell Packagist to update. Test it with a dry run.
- The `workbench` CLI: find wheels under `python/*/pyproject.toml` and the Laravel package,
  next to the npm packages and gems. Show their versions in `workbench status`.
- Add `joegaudet/scribe:~/dev/scribe` to `repos.txt` when the GitHub repo exists.

### M15: The palette on the iPhone Duo (ADR 0018, proposed)

Starts when Joinery releases the shell rail (joegaudet/ember-joinery#60).

1. The maintainer moves Scribe to that Joinery release and runs `pnpm gate`.
2. `<PaletteTrigger>` in `@scribe-ts/palette`, with its harness, render tests and stories.
3. `@rail`: the button in `<ShellToolbarItems>`. Tests with `setupSystemRail(hooks)`.
4. The dialog keeps clear of the rail. A Duo story with `@toolbar="on"`.
5. The rail button of the standalone build, from `isRailInset()`.
6. A guide page ("The iPhone Duo"), the rail button in the guide shell, a line on the
   marketing page, and a changeset for `@scribe-ts/palette` and `@scribe-ts/test-support`.
7. A check on a real Duo, then the release.

## Toolchain checks

Do each check at the start of the milestone that needs it.

- M6: `docker info` (the daemon must run, not only the CLI).
- M10: Python 3.11 or later through `uv python install`. The system `python3` is 3.9.6.
- M11: update Composer. Its E_STRICT notice shows that it is older than PHP 8.4 expects.
- M14: the `workbench` CLI gem support comes from Dovetail M10. If Dovetail M10 is not done,
  Scribe M14 does that work too.

## The end state

The work stops when all milestones are on draft PRs with CI green. Then I give the user one
command for the release. Nobody merges, tags or publishes by hand.

## Open risks and items

- **pg_search is not on Neon.** Neon lists ParadeDB `pg_search` as unavailable. Neon offers
  BM25 through its own `lakebase_text` extension. Scribe supports both as BM25 strategies.
  The user did not choose `lakebase_text`; I added it so the Neon demo can show BM25.
- **Live demo scope.** A free Neon project cannot run Typesense, Meilisearch, Algolia,
  Elastic or Pinecone. On the marketing page these providers replay recorded responses, with
  a clear "recorded" label. Live: in-browser, Postgres endpoint, PostgREST and pgvector.
- **Query embeddings in a static site.** The demo has no paid embedder. The semantic demo
  uses a small in-browser model (`Xenova/all-MiniLM-L6-v2` through transformers.js), and the
  data set has vectors from the same model.
- **Neon Functions regions.** Functions run in some AWS regions only. The demo project uses
  `aws-us-east-2`.
- **Name clash.** `knuckleswtf/scribe` is a well-known Laravel API-docs package on
  Packagist. `joegaudet/scribe-laravel` can confuse Laravel users. The Laravel guide page says
  so at the top. If this is a problem, the PHP package can use a different name later.
- **npm scope.** The packages `@scribe-ts/core` and `scribe-ts` are free. The `scribe-ts` npm
  org is not confirmed. If the org is taken at release, the fallback is `@scribe-wb/*`.
- **Casefleet is a private repo.** Scribe copies the design only. No source is copied. Domain
  names (Casey, facts, sources, the waffle flag, PRD item numbers) do not appear.
- **Six servers are a lot of surface.** The conformance suite is the contract. A server is
  done only when it passes the whole suite.
