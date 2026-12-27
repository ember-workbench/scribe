# Django

`scribe-django` is the Scribe command server for Django. It needs Python 3.11 or later, Django
4.2 or later and `jsonschema`.

## Install

Add the app, and mount the routes of the [command protocol](protocol.md):

```python
INSTALLED_APPS = [..., "scribe_django"]

urlpatterns = [..., path("scribe/", include("scribe_django.urls"))]
```

Run `python manage.py migrate` to make the log tables.

The views keep the CSRF check of Django, so a browser client must send the CSRF token. Give it
with the `headers` option of the commands client.

## Commands

A command is a subclass of `Command`. Its class attributes give its catalog entry, and its `run`
method does the work. `@registry.register` adds the class to the registry. The arguments are a
JSON Schema. The server checks them before the command runs.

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
        check_version(note)
        before = snapshot(note)
        note.title = ctx.args["title"]
        note.version += 1
        note.save()
        record(note, before, snapshot(note))
```

Import the module of your commands in the `ready()` method of an app.

The class attributes are `id`, `title`, `needs`, `arguments`, `steps`, `undoable`, `section`,
`aliases`, `keys` and `scope`. `id` and `title` are required. The methods are `run`, `allowed`,
`options` and `scope_for`. Override `scope_for(ctx)` for a scope that comes from the context.
A parent class can hold the attributes that its subclasses share.

The registry refuses an id that the protocol does not allow, a second class with the same id, a
class with no title and a class with no `run`. The server makes a new instance for each call.

| `RunContext` field        | Meaning                 |
| ------------------------- | ----------------------- |
| `ctx.args`, `ctx.context` | Dictionaries.           |
| `ctx.user`                | The request user.       |
| `ctx.actor`               | The user id in the log. |

A step asks for one argument. The `options(ctx, step, q)` method gives its options: a list, or a
sliceable query, of dictionaries with `label` and `value`, and optional `kind` and `preview`.
The server cuts it into pages.

```python
@registry.register
class OpenNote(Command):
    id = "note.open"
    title = "Open a note"
    arguments = {"type": "object", "properties": {"note": {"type": "string"}}, "required": ["note"]}
    steps = [{"name": "note", "title": "Choose a note", "source": "server", "preview": True}]

    def options(self, ctx: RunContext, step: str, q: str) -> list[dict]:
        return [
            {"label": n.title, "value": str(n.pk), "kind": "Note", "preview": {"body": n.body}}
            for n in Note.objects.filter(title__icontains=q).order_by("pk")
        ]

    def run(self, ctx: RunContext) -> dict:
        return {"href": f"/notes/{ctx.args['note']}"}
```

## The write wrapper and `record()`

Each logged model has a `version` field. Each write adds one to it. Call
`record(instance, before, after)` next to each write. `before` is `None` for a create, and
`after` is `None` for a delete. Scribe does not use Django signals, because bulk updates skip
them.

`record()` adds a change only while a command is open: in a run, or in a host write with the
`X-Command` header. In a job or a console task, it does nothing.

For host writes outside the Scribe routes, use the write wrapper. It reads the protocol
headers, opens a command and runs the view in one transaction. A status of 400 or more rolls
back the transaction.

```python
from scribe_django.writes import CommandWriteMixin, logged_write


@logged_write
def rename_note(request, id): ...


class NoteViewSet(CommandWriteMixin, viewsets.ModelViewSet): ...
```

The Django REST framework mixin gets the user after the DRF authentication. DRF is not a
dependency of this package. A retry applies nothing. It answers 200 with
`{"meta": {"seq": n, "retry": true}}` and the `X-Command-Seq` of the first write.

## The log tables and the migration

The app has the label `scribe`. The migration `0001_initial` makes these tables:

| Table                  | Content                                                |
| ---------------------- | ------------------------------------------------------ |
| `scribe_commandlog`    | One row for each logged command.                       |
| `scribe_commandchange` | One row for each change, with before and after values. |
| `scribe_commandrun`    | The runs of the commands, with status and progress.    |

## Undo and reverters

The default reverter of a model writes through `save()` and `delete()`, and sets `version`
itself. Thus, the `save()` method of a logged model must not change `version`. To write through
your own code, register a reverter. Each method gives the new version, or `None`.

```python
from scribe_django.store import register_reverter

register_reverter(Note, MyNoteReverter())  # version(object_id), revert(change), reapply(change)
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
        return {"count": Note.objects.count()}
```

A job starts after the transaction commits. By default, it runs in a thread of the server
process. To use Celery, set `SCRIBE["JOBS"] = "scribe_django.jobs.CELERY"`. Celery is not a
dependency of this package. In a job, `ctx.user` is `None` and `ctx.actor` is the user id.

## Policy hooks

The [policy hook](protocol.md) of a command is its `allowed(user, context)` method. The server
also checks it on undo and redo. An empty answer refuses, such as `False` or `None`. The hook must be
a plain function: an `async def` hook gives an error when you register the command. The same rules
apply to the `allowed` hook of a `TokenConfig` and of a `SearchIndex`, and their `filter` must also be
a plain function.

Put a mixin with an `allowed` before the command class, `class Purge(AdminOnly, Command)`. After it, its
hook does not run.

`scribe_django.permissions.permissions("app.perm")` makes a hook from Django permissions. Set it as a
class attribute:

```python
from scribe_django.permissions import permissions


@registry.register
class DeleteNote(Command):
    id = "note.delete"
    title = "Delete the note"
    needs = ["note"]
    allowed = permissions("notes.delete_note")

    def run(self, ctx: RunContext) -> None: ...
```

The setting `READS_ALL_HISTORY` decides who reads
[the history of a scope](protocol.md#the-history-of-a-scope). It is a function of the user and the
scope. Without it, and when it does not give `True`, a user reads only the own entries. It cannot
be an `async` function.

```python
def reads_all_history(user, scope: str) -> bool:
    return user.has_perm("projects.manage", Project.of_scope(scope))
```

## Settings

The setting `SCRIBE` is a dictionary. Each value is an object, or the dotted path of the object.

```python
SCRIBE = {
    "REGISTRY": "scribe_django.registry",  # the commands (this is the default)
    "ACTOR": "myapp.scribe.actor",  # actor(user) -> str, default str(user.pk)
    "TOKENS": "myapp.scribe.TOKENS",  # a TokenConfig, for POST /search-tokens
    "JOBS": "scribe_django.jobs.THREADS",  # THREADS (the default) or CELERY
    "SEARCH": "myapp.scribe.INDEXES",  # {name: SearchIndex}, for POST /search-results
    "INDEXERS": {"books": books},  # for the command scribe_reindex
    "READS_ALL_HISTORY": "myapp.scribe.reads_all_history",  # (user, scope) -> bool
}
```

## The search endpoint

`POST /search-results` runs the search SQL on Postgres tables. The strategies are `fts`,
`vector` and `hybrid`. The BM25 strategies are only in the Node server. The database needs the
extension `pg_trgm`, and `vector` for vectors. The driver is psycopg 3.

```python
from scribe_django import SearchIndex

INDEXES = {
    "books": SearchIndex(
        table="books",
        strategy="hybrid",
        searchable=["title", "author"],
        facets=["genre", "owner"],
        sortable=["year"],
        vector="embedding",
        allowed=lambda user: user.is_authenticated,
        filter=lambda user: {"field": "owner", "op": "eq", "value": str(user.pk)},
    )
}
```

`allowed` gives 403 when its answer is empty, such as `False` or `None`. The server joins the `filter` of the user to the
query filter with `and`. The column of a policy filter must be in `searchable`, `facets` or
`sortable`, so `owner` is in `facets`.

`tsvector_column_sql(table, fields)` gives the SQL of a stored tsvector column and its GIN
index. Put it in a `RunSQL` migration. Then give the column as `tsvector="search"`.

## Scoped search tokens

`POST /search-tokens` makes a scoped key for Typesense, Meilisearch or Algolia. The
[protocol page](protocol.md) gives the options.

```python
from scribe_django import TokenConfig

TOKENS = TokenConfig(
    keys={"typesense": "<search key>", "meilisearch": {"key": "<key>", "uid": "<key uid>"}},
    indexes=["books"],
    filter=lambda user: {"field": "owner", "op": "eq", "value": str(user.pk)},
    allowed=lambda user, provider, index: user.is_authenticated,
)
```

## Indexers

An indexer sends the documents of a model to a search engine. The engines are
`TypesenseEngine`, `MeilisearchEngine`, `AlgoliaEngine`, `ElasticsearchEngine` (also
OpenSearch) and `PineconeEngine` (with your `embed(text)`). Keep their admin keys on the
server.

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

Run `python manage.py scribe_reindex books` to send all records again. `books.reindex()` yields
its progress, so it can also be the job of a command: `return (yield from books.reindex())`.

## Test the server

`tests/conformance` is the conformance app. See [conformance](../testing/conformance.md).
