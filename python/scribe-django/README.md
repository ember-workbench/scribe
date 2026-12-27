# scribe-django

Scribe for Django: the command server, the command log with undo, the search view, scoped
search keys and indexers.

Part of [Scribe](https://ember-workbench.dev/scribe/). This version has the command
server and scoped search keys. The search view and the indexers come in a later version.

## Install

Add the app and mount the routes of the command protocol:

```python
INSTALLED_APPS = [..., "scribe_django"]

urlpatterns = [..., path("scribe/", include("scribe_django.urls"))]
```

Run `python manage.py migrate`. The migration makes the log tables `scribe_commandlog`,
`scribe_commandchange` and `scribe_commandrun`.

The views keep the CSRF check of Django. A browser client must send the CSRF token.

## Commands

A command is a subclass of `Command`. Its class attributes give its catalog entry, and its `run`
method does the work. `@registry.register` adds the class to the registry. The registry refuses
a bad id, a second class with the same id, a class with no title and a class with no `run`. The
arguments are JSON Schema. The server checks them before the command runs.

```python
from scribe_django import Command, RunContext, registry
from scribe_django.writes import check_version, record, snapshot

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
        note = Note.objects.get(pk=ctx.context["note"])
        check_version(note)  # 409 stale when If-Match names another version
        before = snapshot(note)
        note.title = ctx.args["title"]
        note.version += 1
        note.save()
        record(note, before, snapshot(note))
```

Import the module of your commands in the `ready()` method of an app.

- `ctx.args`, `ctx.context`, `ctx.user` (the request user) and `ctx.actor` (the user id in the
  log).
- `options(ctx, step, q)` gives the options of a step: a list (or a sliceable query) of
  `{"label", "value", "kind", "preview"}`. The server cuts it into pages.
- `allowed(user, context)` is the policy hook. An empty answer refuses, such as `False` or `None`. It
  is a plain function: an `async def` gives an error when you register the command. The catalog lists only allowed
  commands, and a run checks the hook again. `allowed = permissions("app.perm")` (from
  `scribe_django.permissions`) makes a hook from Django permissions.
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
        return {"count": Note.objects.count()}
```

A job starts after the transaction commits. By default, it runs in a thread of the server
process. To use Celery, set `SCRIBE["JOBS"] = "scribe_django.jobs.CELERY"`. Celery is not a
dependency of this package. In a job, `ctx.user` is `None` and `ctx.actor` is the user id.

## The command log

Each logged model has a `version` field. Each write moves it up by one. The host code calls
`record(instance, before, after)` next to each write: `before` is `None` for a create, and
`after` is `None` for a delete. Scribe does not use Django signals, because bulk updates skip
them.

`record()` adds a change only while a command is open: in a run, or in a host write with the
`X-Command` header. In a job or a console task, it does nothing.

### The write wrapper

Host writes that do not go through a Scribe route use the write wrapper. It reads the headers
of the protocol, opens a command, and runs the view in one transaction. An answer with a status
of 400 or more rolls back the transaction.

```python
from scribe_django.writes import CommandWriteMixin, logged_write


@logged_write
def rename_note(request, id): ...


class NoteViewSet(CommandWriteMixin, viewsets.ModelViewSet): ...
```

The mixin of Django REST framework takes the user after the authentication of DRF. DRF is not
a dependency of this package.

A retry with the same `X-Command-Client-Id` and user applies nothing. It answers `200` with
`{"meta": {"seq": n, "retry": true}}` and the `X-Command-Seq` of the first write.

### Undo and redo

The default reverter of a model writes through `save()` and `delete()`, and sets `version`
itself. So the `save()` of a logged model must not change `version`. To write through your
own code, register a reverter:

```python
from scribe_django.store import register_reverter

register_reverter(Note, MyNoteReverter())  # version(), revert(change), reapply(change)
```

## Settings

```python
SCRIBE = {
    "REGISTRY": "scribe_django.registry",  # the commands (this is the default)
    "ACTOR": "myapp.scribe.actor",  # actor(user) -> str, default str(user.pk)
    "TOKENS": "myapp.scribe.TOKENS",  # a TokenConfig, for POST /search-tokens
    "JOBS": "scribe_django.jobs.THREADS",  # THREADS (the default) or CELERY
    "SEARCH": "myapp.scribe.INDEXES",  # {name: SearchIndex}, for POST /search-results
    "READS_ALL_HISTORY": "myapp.scribe.reads_all_history",  # (user, scope) -> bool
}
```

`READS_ALL_HISTORY` decides who reads the history of a scope (ADR 0019). It gives `True` when the
user may read the entries of all users in the scope. Else, and with no setting, a user reads only
the own entries, and can undo and redo only these.

### Scoped search keys

`POST /search-tokens` mints a scoped key for Typesense, Meilisearch or Algolia (ADR 0002):

```python
from scribe_django import TokenConfig

TOKENS = TokenConfig(
    keys={"typesense": "<search key>", "meilisearch": {"key": "<key>", "uid": "<key uid>"}},
    indexes=["books"],
    filter=lambda user: {"field": "owner", "op": "eq", "value": str(user.pk)},
    allowed=lambda user, provider, index: user.is_authenticated,
)
```

### Search on Postgres

`POST /search-results` runs the search SQL of ADR 0003 on Postgres tables. The strategies are
`fts` (tsvector, `ts_rank_cd` and pg_trgm for typos), `vector` (pgvector) and `hybrid`
(reciprocal rank fusion). The database needs the extensions `pg_trgm` and, for vectors,
`vector`. The driver is psycopg 3.

```python
from scribe_django import SearchIndex

INDEXES = {
    "books": SearchIndex(
        table="books",
        strategy="hybrid",
        searchable=["title", "author"],
        facets=["genre"],
        sortable=["year"],
        vector="embedding",
        allowed=lambda user: user.is_authenticated,  # False gives 403
        filter=lambda user: {"field": "owner", "op": "eq", "value": str(user.pk)},
    )
}
```

`filter(user)` gives a filter that the server joins to the query filter with `and`.
`tsvector_column_sql(table, fields)` gives the SQL of a stored tsvector column and its GIN
index. Give its column as `tsvector="search"`, and the search uses it.

### Indexers

An indexer sends the documents of a model to a search engine (ADR 0072). The engines are
`TypesenseEngine`, `MeilisearchEngine`, `AlgoliaEngine`, `ElasticsearchEngine` (also
OpenSearch) and `PineconeEngine` (with your `embed(text)`). They use the REST API of the
engine. Keep their admin keys on the server.

```python
from scribe_django import Indexer, TypesenseEngine
from scribe_django.indexing import QuerySetSource, connect

books = Indexer(
    TypesenseEngine(url="http://localhost:8108", api_key="<admin key>", collection="books"),
    map=lambda book: {"id": str(book.pk), "title": book.title},
    batch_size=100,
    source=lambda: QuerySetSource(Book.objects.all()),
)
connect(books, Book)  # post_save and post_delete, sent after the commit
```

Add `"INDEXERS": {"books": books}` to `SCRIBE`, and run `manage.py scribe_reindex books`.
`books.reindex()` yields its progress, so it is also the job of a command:
`return (yield from books.reindex())`. For Postgres, put the SQL of
`tsvector_column_sql("books", ["title", "author"])` in a `RunSQL` migration.

## Tests

`uv run pytest` runs the unit tests. The conformance app of `docs/protocol.md` is in
`tests/conformance`. `pnpm conformance` starts it on port 4102. With
`SCRIBE_DJANGO_PG_URL` set, it also starts it on Postgres on port 4112, with the `books` index.
The tests in `tests/core/test_search_postgres.py` run only when that variable is set.
