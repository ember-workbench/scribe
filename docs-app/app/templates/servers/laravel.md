# Laravel

`joegaudet/scribe-laravel` is the Scribe command server for Laravel. It needs PHP 8.2 or later
and Laravel 11 or 12.

Do not confuse it with `knuckleswtf/scribe`, a Laravel package that writes API documentation.
Make sure that you have the correct name before you run `composer require`.

## Install

```bash
composer require joegaudet/scribe-laravel
php artisan migrate
```

The service provider loads itself. It adds the routes of the [command protocol](protocol.md)
below `/scribe`, and the migration of the log tables.

| Config key          | Default   | Meaning                       |
| ------------------- | --------- | ----------------------------- |
| `scribe.path`       | `scribe`  | The mount path of the routes. |
| `scribe.middleware` | `['api']` | The middleware of the routes. |

Scribe has no authentication. It gets the user from `$request->user()`. To change this, call
`Scribe::resolveUserUsing(fn (Request $request) => ...)`.

## Commands

A command is a class that extends `Scribe\Laravel\Command`. Register each class in a service
provider with `Scribe::commands()`. `Scribe::commands()` refuses an id that the protocol does not
allow, a second class with the same id and a class with no title.

```php
use Scribe\Laravel\Command;
use Scribe\Laravel\Facades\Scribe;
use Scribe\Laravel\Invocation;

final class RenameNote extends Command
{
    public string $id = 'note.rename';
    public string $title = 'Rename the note';
    public array $needs = ['note'];
    public bool $undoable = true;

    public function arguments(): array
    {
        return ['type' => 'object', 'properties' => ['title' => ['type' => 'string', 'maxLength' => 80]], 'required' => ['title']];
    }

    public function scope(array $context): ?string
    {
        return 'notes:1';
    }

    public function handle(Invocation $run): mixed
    {
        $note = Note::findOrFail($run->context['note']);
        Scribe::ifMatch($note);
        $before = $note->getAttributes();
        $note->update(['title' => $run->arguments['title']]);
        Scribe::record($note, $before, $note->getAttributes());

        return null;
    }
}

Scribe::commands([RenameNote::class]);
```

A command class has the members `$id`, `$title`, `$section`, `$aliases`, `$keys`, `$needs`,
`$steps`, `$undoable` and `$ability`. It has the methods `arguments()`, `allowed()`,
`scope()`, `options()` and `handle()`.

- `arguments()` is a JSON Schema. Scribe checks each run against it with `opis/json-schema`.
- `handle()` gives the result of the run, or a queued job for a long command.
- `$steps` is a list of steps, for example `['name' => ..., 'title' => ..., 'source' => 'server',
'preview' => true]`. For the source `server`, `options($step, $q, $user)` gives the options.
  Scribe cuts them into pages.

```php
public array $steps = [['name' => 'note', 'title' => 'Choose a note', 'source' => 'server', 'preview' => true]];

public function options(string $step, string $q, mixed $user): iterable
{
    return Note::where('title', 'ilike', "%{$q}%")->orderBy('id')->get()->map(fn (Note $note) => [
        'label' => $note->title,
        'value' => (string) $note->id,
        'kind' => 'Note',
        'preview' => ['body' => $note->body],
    ]);
}
```

## The write wrapper and `record()`

Use the trait `Scribe\Laravel\Versioned` on a logged model. Each save adds one to `version`.

Call `Scribe::record($model, $before, $after)` next to each write. `$before` is null for a
create, and `$after` is null for a delete. The `version` field of each side gives the versions.
Scribe does not use Eloquent observers for the log, because bulk updates skip them. With no
open command, for example in a job or a console task, `record()` does nothing.

`Scribe::ifMatch($model)` compares the version of the model with `If-Match`. A different
version gives 409 `stale`.

The middleware `scribe.command` is the write wrapper. Put it on the write routes of your app.
It reads the protocol headers and runs the route in one transaction. A 2xx answer writes the
log row and sets `X-Command-Seq`. Another answer rolls back the writes and the log.

```php
Route::patch('notes/{note}', UpdateNote::class)->middleware('scribe.command');
```

## The log tables and the migration

`php artisan migrate` runs the migration of the package:

| Table             | Content                                                |
| ----------------- | ------------------------------------------------------ |
| `scribe_commands` | One row for each logged command.                       |
| `scribe_changes`  | One row for each change, with before and after values. |
| `scribe_runs`     | The runs of the commands, with status and progress.    |

## Undo and reverters

Undo writes each record back through a reverter. A model of the morph map, or a class that is
an Eloquent model, gets an `EloquentReverter`. To write through your own code, register a
reverter. It implements `Scribe\Laravel\Reverter` with three methods: `version($id)`,
`put($id, $fields, $version)` and `remove($id)`.

```php
Scribe::reverter('note', new NoteReverter);
```

## Jobs

`handle()` can give a queued job that uses the trait `Scribe\Laravel\Jobs\TracksRun`. The run
answers 202 with the status `queued`, and Scribe dispatches the job on the queue of your app.
The job calls `$this->progress(0.5)` and `$this->finish($result)`. A failed job sets the run to
`failed`.

## Policy hooks

A command is allowed when each of these [policy hooks](protocol.md) allows the user:

1. The Gate ability in `$ability`, if the command has one. The Gate gets the command and the
   context.
2. Each closure of `Scribe::authorize(fn ($user, Command $command, array $context) => ...)`.
3. The method `allowed($user, $context)` of the command.

An empty answer of a closure, such as `false` or `null`, refuses.

The server also checks them on undo and redo.

`Scribe::readsAllHistory()` decides who reads
[the history of a scope](protocol.md#the-history-of-a-scope). The closure gets the user and the
scope. Without it, and when it does not give `true`, a user reads only the own entries.

```php
Scribe::readsAllHistory(fn ($user, string $scope): bool => Gate::forUser($user)->allows('read-history', $scope));
```

## The search endpoint

`POST /search-results` runs the search SQL on the tables that you register. The strategies are
`fts`, `vector` and `hybrid`. The BM25 strategies are only in the Node server. It needs
Postgres with `pg_trgm`, and `vector` (pgvector) for the `vector` and `hybrid` strategies.

```php
use Scribe\Laravel\Search\SearchIndex;

Scribe::searchIndex('books', new SearchIndex(
    table: 'books',
    searchable: ['title', 'author'],
    facets: ['genre', 'owner'],
    sortable: ['year', 'pages'],
    strategy: 'hybrid',
    vector: 'embedding',
    ability: 'search-books',
    allowed: fn ($user) => $user !== null,
    filter: fn ($user) => ['field' => 'owner', 'op' => 'eq', 'value' => $user->getAuthIdentifier()],
));
```

| Argument     | Meaning                                                                      |
| ------------ | ---------------------------------------------------------------------------- |
| `searchable` | The searchable fields, with the most important field first.                  |
| `allowed`    | An empty answer, such as `false` or `null`, gives 403.                       |
| `ability`    | A Gate ability. The Gate gets the index name. A refusal gives 403.           |
| `filter`     | A filter for the user. Scribe joins it to the query filter with `and`.       |
| `connection` | The database connection of the index. The default is the default connection. |

`SearchIndex::tsvectorColumnSql('books', ['title', 'author'])` gives the SQL of a stored
tsvector column with a GIN index. Give its name as `tsvector: 'search'`. It needs no indexer.

## Scoped search tokens

`POST /search-tokens` makes keys for Typesense, Meilisearch and Algolia. The
[protocol page](protocol.md) gives the options.

```php
use Scribe\Laravel\Tokens;

Scribe::tokens(new Tokens(
    keys: ['typesense' => env('TYPESENSE_SEARCH_KEY'), 'meilisearch' => ['key' => '...', 'uid' => '...'], 'algolia' => '...'],
    indexes: ['books'],
    filter: fn ($user) => ['owner' => $user->getAuthIdentifier()],
    allowed: fn ($user, string $provider, string $index) => true,
));
```

The token `filter` is a list of `field => value` terms, joined with `and`. It is not the same
form as the filter of a search index.

## Indexers

An indexer sends the records of one model to a search engine. It calls the REST API of the
engine with the HTTP client of Laravel.

```php
use Scribe\Laravel\Indexing\Indexer;
use Scribe\Laravel\Indexing\TypesenseEngine;

Scribe::indexer('books', new Indexer(
    model: Book::class,
    engine: new TypesenseEngine(url: env('TYPESENSE_URL'), apiKey: env('TYPESENSE_ADMIN_KEY'), collection: 'books'),
    map: fn (Book $book) => ['id' => (string) $book->id, 'title' => $book->title, 'year' => $book->year],
    batchSize: 100,
));
```

- `Scribe::indexer()` adds model hooks. After the commit, a save upserts the document and a
  delete deletes it.
- The undo and redo of Scribe write through Eloquent, so they also update the index.
- `php artisan scribe:reindex [books]` sends all records again, in batches.
- `reindex()` gives its progress to a closure. In a queued job of a command, use
  `$indexer->reindex(fn (float $p) => $this->progress($p))`.
- The engines are `TypesenseEngine`, `MeilisearchEngine`, `AlgoliaEngine`,
  `ElasticsearchEngine` (also for OpenSearch) and `PineconeEngine`.
- `PineconeEngine` takes an `embed` closure of your app. Scribe has no model.

## Test the server

The `workbench/` folder of the package is the conformance app. See
[conformance](../testing/conformance.md).
