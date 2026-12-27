# FastAPI

`scribe-fastapi` is the Scribe command server for FastAPI. The log uses SQLAlchemy. It needs
Python 3.11 or later, `fastapi`, `sqlalchemy` 2 or later and `jsonschema`.

## Install

Make the log tables, create a `Scribe` object, and mount it:

```python
from scribe_fastapi import Scribe
from scribe_fastapi.models import metadata

metadata.create_all(engine)  # or add `metadata` to the target metadata of Alembic

scribe = Scribe(session_factory=SessionLocal, get_user=current_user)
scribe.mount(app, prefix="/scribe")
```

| Argument            | Meaning                                                                    |
| ------------------- | -------------------------------------------------------------------------- |
| `session_factory`   | Makes a SQLAlchemy `Session`.                                              |
| `get_user`          | A FastAPI dependency that gives the current user. Scribe ships no auth.    |
| `actor`             | Gives the user id for the log. The default is `str(user.id)`.              |
| `registry`          | The commands. The default is the registry that `@registry.register` fills. |
| `tokens`            | A `TokenConfig`, for `POST /search-tokens`.                                |
| `jobs`              | A job backend. The default runs each job in a background task of FastAPI.  |
| `search`            | The indexes of `POST /search-results`, by name.                            |
| `reads_all_history` | Who reads the history of a scope. See [Policy hooks](#policy-hooks).       |

`mount()` adds the routes of the [command protocol](protocol.md) and the error handlers of the
write wrapper.

## Commands

A command is a subclass of `Command`. Its class attributes give its catalog entry, and its `run`
method does the work. `@registry.register` adds the class to the registry. The arguments are a
JSON Schema. The server checks them before the command runs. `ctx.session` is the session of
the run.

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
        check_version(note)
        before = snapshot(note)
        note.title = ctx.args["title"]
        note.version += 1
        ctx.session.flush()
        record(note, before, snapshot(note))
```

The class attributes are `id`, `title`, `needs`, `arguments`, `steps`, `undoable`, `section`,
`aliases`, `keys` and `scope`. `id` and `title` are required. The methods are `run`, `allowed`,
`options` and `scope_for`. Override `scope_for(ctx)` for a scope that comes from the context.
A parent class can hold the attributes that its subclasses share.

The registry refuses an id that the protocol does not allow, a second class with the same id, a
class with no title and a class with no `run`. The server makes a new instance for each call.

A step asks for one argument. The `options(ctx, step, q)` method gives a list of dictionaries with
`label` and `value`, and optional `kind` and `preview`. The server cuts the list into pages.

```python
@registry.register
class OpenNote(Command):
    id = "note.open"
    title = "Open a note"
    arguments = {"type": "object", "properties": {"note": {"type": "string"}}, "required": ["note"]}
    steps = [{"name": "note", "title": "Choose a note", "source": "server", "preview": True}]

    def options(self, ctx: RunContext, step: str, q: str) -> list[dict]:
        return [
            {"label": n.title, "value": str(n.id), "kind": "Note", "preview": {"body": n.body}}
            for n in ctx.session.scalars(select(Note).where(Note.title.icontains(q)).order_by(Note.id))
        ]

    def run(self, ctx: RunContext) -> dict:
        return {"href": f"/notes/{ctx.args['note']}"}
```

## The write wrapper and `record()`

Each logged model has a `version` column. Each write adds one to it. Call
`record(instance, before, after)` after a flush. `before` is `None` for a create, and `after`
is `None` for a delete. Scribe does not use ORM events for the log, because bulk updates skip
them.

`record()` adds a change only while a command is open: in a run, or in a host write with the
`X-Command` header. In a job or a console task, it does nothing.

For host writes outside the Scribe routes, use the dependency `scribe.write`. It reads the
protocol headers and opens a command. It commits the session when the endpoint returns, and
rolls back when the endpoint raises an error.

```python
from scribe_fastapi import Write


@app.patch("/notes/{id}")
def rename_note(id: int, title: str = Body(embed=True), write: Write = scribe.write):
    note = write.session.get(Note, id)
    before = snapshot(note)
    note.title = title
    note.version += 1
    write.session.flush()
    record(note, before, snapshot(note))
```

Use `write.session` for the writes of the endpoint. The dependency sets `X-Command-Seq` on the
answer. A retry applies nothing. It answers 200 with `{"meta": {"seq": n, "retry": true}}`.

## The log tables and the migration

`metadata.create_all(engine)` makes these tables. In Alembic, add `metadata` to the target
metadata of your migration environment.

| Table                   | Content                                                |
| ----------------------- | ------------------------------------------------------ |
| `scribe_command_log`    | One row for each logged command.                       |
| `scribe_command_change` | One row for each change, with before and after values. |
| `scribe_command_run`    | The runs of the commands, with status and progress.    |

The log finds a model by `module:QualifiedName`. Do not move a logged model to another module.

## Undo and reverters

The default reverter writes the mapped object through the session, and sets `version` itself.
To write through your own code, register a reverter. Its methods get the session. Each method
gives the new version, or `None`.

```python
from scribe_fastapi.store import register_reverter

register_reverter(Note, MyNoteReverter())  # version(session, id), revert(session, change), reapply(session, change)
```

## Jobs

A command with a generator `run` method is a job. The run answers 202. The job yields its
progress (0 to 1) and returns the result.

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

## Policy hooks

The [policy hook](protocol.md) of a command is its `allowed(user, context)` method. The `user`
is the result of your `get_user` dependency. The server also checks the hook on undo and redo.

An empty answer refuses, such as `False` or `None`. The hook can be an `async def`: the server waits
for its answer, on the event loop of your app. The same rules apply to the `allowed` hook of a
`TokenConfig` and of a `SearchIndex`, and their `filter` can also be an `async def`. The other methods
of a command, and `actor`, are plain functions.

Put a mixin with an `allowed` before the command class, `class Purge(AdminOnly, Command)`. After it, its
hook does not run.

Keep an `async` hook short. While a request waits for it, the request has a thread and can have a
database connection. The requests to Scribe have as many threads as the thread pool of your app.

```python
@registry.register
class PurgeNotes(Command):
    id = "admin.purge"
    title = "Delete all notes"

    def allowed(self, user, context: dict[str, str]) -> bool:
        return user.is_admin

    def run(self, ctx: RunContext) -> None: ...
```

The argument `reads_all_history` decides who reads
[the history of a scope](protocol.md#the-history-of-a-scope). It is a function of the user and the
scope. Without it, and when it does not give `True`, a user reads only the own entries. It can also
be an `async def`.

```python
def reads_all_history(user, scope: str) -> bool:
    return user.is_manager_of(scope)


scribe = Scribe(
    session_factory=SessionLocal,
    get_user=current_user,
    reads_all_history=reads_all_history,
)
```

## The search endpoint

`POST /search-results` runs the search SQL on the Postgres database of `session_factory`. The
strategies are `fts`, `vector` and `hybrid`. The BM25 strategies are only in the Node server.
The database needs the extension `pg_trgm`, and `vector` for vectors. The driver is psycopg 3.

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
            facets=["genre", "owner"],
            sortable=["year"],
            vector="embedding",
            allowed=lambda user: user is not None,
            filter=lambda user: {"field": "owner", "op": "eq", "value": str(user.id)},
        )
    },
)
```

`allowed` gives 403 when its answer is empty, such as `False` or `None`. The server joins the `filter` of the user to the
query filter with `and`. The column of a policy filter must be in `searchable`, `facets` or
`sortable`, so `owner` is in `facets`.

`tsvector_column_sql(table, fields)` gives the SQL of a stored tsvector column and its GIN
index. Run it in a migration. Then give the column as `tsvector="search"`.

## Scoped search tokens

Give a `TokenConfig` to `Scribe(tokens=...)` to enable `POST /search-tokens` for Typesense,
Meilisearch or Algolia. The [protocol page](protocol.md) gives the options.

```python
from scribe_fastapi import TokenConfig

tokens = TokenConfig(
    keys={"typesense": "<search key>", "algolia": "<search key>"},
    indexes=["books"],
    filter=lambda user: {"field": "owner", "op": "eq", "value": str(user.id)},
    allowed=lambda user, provider, index: user is not None,
)
```

## Indexers

An indexer sends the documents of a model to a search engine. The engines are
`TypesenseEngine`, `MeilisearchEngine`, `AlgoliaEngine`, `ElasticsearchEngine` (also
OpenSearch) and `PineconeEngine` (with your `embed(text)`). Keep their admin keys on the
server.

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

`books.reindex(source)` yields its progress, so it can also be the job of a command:
`return (yield from books.reindex(source))`.

## Test the server

`tests/conformance` is the conformance app. See [conformance](../testing/conformance.md).
