# scribe-fastapi

Scribe for FastAPI: the command router, the command log with undo, the search route, scoped
search keys and indexers.

Part of [Scribe](https://ember-workbench.dev/scribe/). This version has the command
router and scoped search keys. The search route and the indexers come in a later version.

## Install

```python
from scribe_fastapi import Scribe
from scribe_fastapi.models import metadata

metadata.create_all(engine)  # or add `metadata` to the target metadata of Alembic

scribe = Scribe(session_factory=SessionLocal, get_user=current_user)
scribe.mount(app, prefix="/scribe")
```

- `session_factory` makes a SQLAlchemy `Session`. The log tables are `scribe_command_log`,
  `scribe_command_change` and `scribe_command_run`.
- `get_user` is a FastAPI dependency that gives the current user. Scribe ships no auth.
- `actor(user)` gives the user id in the log. The default is `str(user.id)`.
- `tokens` is a `TokenConfig`, for `POST /search-tokens`.
- `jobs` is a job backend. The default runs each job in a background task of FastAPI.
- `reads_all_history(user, scope)` decides who reads the history of a scope (ADR 0019). It gives
  `True` when the user may read the entries of all users in the scope. Else, and with no function, a
  user reads only the own entries, and can undo and redo only these.

`mount()` adds the routes and the error handlers of the write wrapper.

## Commands

A command is a subclass of `Command`. Its class attributes give its catalog entry, and its `run`
method does the work. `@registry.register` adds the class to the registry. The registry refuses
a bad id, a second class with the same id, a class with no title and a class with no `run`. The
arguments are JSON Schema. The server checks them before the command runs. `ctx.session` is the
session of the run.

```python
from scribe_fastapi import Command, RunContext, registry
from scribe_fastapi.writes import check_version, record, snapshot

TITLE = {"type": "string", "minLength": 1, "maxLength": 80}


@registry.register
class RenameNote(Command):
    id = "note.rename"
    title = "Rename the note"
    needs = ["note"]
    arguments = {"type": "object", "properties": {"title": TITLE}, "required": ["title"]}
    undoable = True
    scope = "notes:1"

    def run(self, ctx: RunContext) -> None:
        note = ctx.session.get(Note, int(ctx.context["note"]))
        check_version(note)  # 409 stale when If-Match names another version
        before = snapshot(note)
        note.title = ctx.args["title"]
        note.version += 1
        ctx.session.flush()
        record(note, before, snapshot(note))
```

- `options(ctx, step, q)` gives the options of a step: a list of
  `{"label", "value", "kind", "preview"}`. The server cuts it into pages.
- `allowed(user, context)` is the policy hook. An empty answer refuses, such as `False` or `None`. It
  can be an `async def`: the server waits for the answer. The catalog lists only allowed commands, and a
  run checks the hook again.
- `scope` is a class attribute. Override `scope_for(ctx)` for a scope that comes from the
  context. A scope in the `X-Command` header has priority.
- The server makes a new instance for each call.

### Jobs

A command with a generator `run` method is a job. The run answers `202`, and the client polls
it. The job yields its progress (0 to 1) and returns the result:

```python
@registry.register
class ExportNotes(Command):
    id = "note.export"
    title = "Export the notes"

    def run(self, ctx: RunContext):
        yield 0.5
        return {"count": ctx.session.scalar(select(func.count()).select_from(Note))}
```

The job starts after the response. In a job, `ctx.user` is `None` and `ctx.actor` is the user
id.

## The command log

Each logged model has a `version` column. Each write moves it up by one. The host code calls
`record(instance, before, after)` after a flush: `before` is `None` for a create, and `after`
is `None` for a delete. Scribe does not use ORM events, because bulk updates skip them.

`record()` adds a change only while a command is open: in a run, or in a host write with the
`X-Command` header. In a job or a console task, it does nothing.

### The write wrapper

Host writes that do not go through a Scribe route use the `scribe.write` dependency. It reads
the headers of the protocol and opens a command. It commits the session when the endpoint
returns, and rolls back when the endpoint raises an error.

```python
@app.patch("/notes/{id}")
def rename_note(id: int, title: str = Body(embed=True), write: Write = scribe.write):
    note = write.session.get(Note, id)
    ...
```

Use `write.session` for the writes of the endpoint. The dependency sets `X-Command-Seq` on the
answer. A retry with the same `X-Command-Client-Id` and user applies nothing. It answers `200`
with `{"meta": {"seq": n, "retry": true}}`.

### Undo and redo

The default reverter writes the mapped object through the session, and sets `version` itself.
To write through your own code, register a reverter:

```python
from scribe_fastapi.store import register_reverter

register_reverter(Note, MyNoteReverter())  # version(), revert(), reapply() with the session
```

The log finds a model by `module:QualifiedName`, so do not move a logged model to another
module.

## Search on Postgres

`POST /search-results` runs, on the database of `session_factory`, the search SQL of ADR 0003 on Postgres tables. The strategies are
`fts` (tsvector, `ts_rank_cd` and pg_trgm for typos), `vector` (pgvector) and `hybrid`
(reciprocal rank fusion). The database needs the extensions `pg_trgm` and, for vectors,
`vector`. The driver is psycopg 3.

```python
from scribe_fastapi import Scribe, SearchIndex

scribe = Scribe(
    session_factory=SessionLocal,
    get_user=current_user,
    search={
        "books": SearchIndex(
            table="books",
            strategy="hybrid",
            searchable=["title", "author"],
            facets=["genre"],
            sortable=["year"],
            vector="embedding",
            allowed=lambda user: user is not None,  # False gives 403
            filter=lambda user: {"field": "owner", "op": "eq", "value": str(user.pk)},
        )
    },
)
```

`filter(user)` gives a filter that the server joins to the query filter with `and`.
`tsvector_column_sql(table, fields)` gives the SQL of a stored tsvector column and its GIN
index. Give its column as `tsvector="search"`, and the search uses it.

## Indexers

An indexer sends the documents of a model to a search engine (ADR 0072). The engines are
`TypesenseEngine`, `MeilisearchEngine`, `AlgoliaEngine`, `ElasticsearchEngine` (also
OpenSearch) and `PineconeEngine` (with your `embed(text)`). They use the REST API of the
engine. Keep their admin keys on the server.

```python
from sqlalchemy import select

from scribe_fastapi import Indexer, TypesenseEngine
from scribe_fastapi.indexing import SelectSource, reindex, watch

books = Indexer(
    TypesenseEngine(url="http://localhost:8108", api_key="<admin key>", collection="books"),
    map=lambda book: {"id": str(book.id), "title": book.title},
    batch_size=100,
)
watch(books, Book, SessionLocal)  # sent after each commit
reindex(books, SelectSource(SessionLocal, select(Book).order_by(Book.id)))
```

`books.reindex(source)` yields its progress, so it is also the job of a command:
`return (yield from books.reindex(source))`. For Postgres, run the SQL of
`tsvector_column_sql("books", ["title", "author"])` in a migration.

## Tests

`uv run pytest` runs the unit tests. The conformance app of `docs/protocol.md` is in
`tests/conformance`. `pnpm conformance` starts it on port 4103. With
`SCRIBE_FASTAPI_PG_URL` set, it also starts it on Postgres on port 4113, with the `books`
index.
