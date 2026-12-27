<?php

declare(strict_types=1);

use Illuminate\Support\Facades\Gate;
use Scribe\Laravel\Command;
use Scribe\Laravel\Facades\Scribe;
use Scribe\Laravel\Invocation;
use Scribe\Laravel\Search\SearchIndex;
use Scribe\Laravel\Tokens;
use Workbench\App\Note;

// What a policy hook says with each kind of answer (ADR 0012): of a command, a search index and
// the tokens.

/** Each closure hook of the app gives `$answer`. */
function hooksGive(mixed $answer): void
{
    Scribe::authorize(fn () => $answer);
    Scribe::searchIndex('titles', new SearchIndex(table: 'books', searchable: ['title'], allowed: fn () => $answer));
    Scribe::tokens(new Tokens(keys: ['typesense' => 'key'], indexes: ['books'], filter: fn () => ['owner' => 'ada'], allowed: fn () => $answer));
}

it('refuses with an empty answer', function (mixed $answer) {
    $this->postJson('/scribe/command-runs', runBody('note.create', ['title' => 'Delta']), api())->assertStatus(201);
    $entry = history()[0]['id'];
    hooksGive($answer);

    expect($this->get('/scribe/commands', api())->json('data'))->toBe([]);
    $this->postJson('/scribe/command-runs', runBody('note.create', ['title' => 'Echo']), api())->assertStatus(403);
    undo($entry)->assertStatus(403);
    expect(Note::query()->count())->toBe(4);
    mint('typesense')->assertStatus(403);
    search([['titles', ['q' => 'x']]])->assertStatus(403);
})->with([
    'null' => [null],
    'false' => [false],
    'zero' => [0],
    'an empty text' => [''],
    'an empty array' => [[]],
]);

it('permits with true, and with a value that counts as true', function (mixed $answer) {
    hooksGive($answer);

    $this->postJson('/scribe/command-runs', runBody('note.create', ['title' => 'Delta']), api())->assertStatus(201);
    undo(history()[0]['id'])->assertStatus(201);
    mint('typesense')->assertStatus(201);
    // The check of the query comes after the hook, and SQLite cannot run the search.
    search([['titles', []]])->assertStatus(422);
})->with([
    'true' => [true],
    'a role' => ['admin'],
    'a record' => [(object) ['id' => 1]],
]);

it('refuses when the Gate ability gives null', function () {
    Gate::define('admin-purge', fn ($user) => null);

    $this->postJson('/scribe/command-runs', runBody('admin.purge'), api())->assertStatus(403);
    expect(Note::query()->count())->toBe(3);
});

it('permits nothing when allowed() of a command gives no boolean', function () {
    Scribe::commands([new class extends Command
    {
        public string $id = 'note.open_all';

        public string $title = 'Open all notes';

        public mixed $answer = null;

        public function allowed(mixed $user, array $context): bool
        {
            return $this->answer;
        }

        public function handle(Invocation $run): mixed
        {
            return 'ok';
        }
    }]);

    $this->postJson('/scribe/command-runs', runBody('note.open_all'), api())->assertStatus(500);
});

it('refuses a hook that is not a closure', function (mixed $hook) {
    expect(fn () => Scribe::authorize($hook))->toThrow(TypeError::class);
    expect(fn () => new SearchIndex(table: 'books', searchable: ['title'], allowed: $hook))->toThrow(TypeError::class);
    expect(fn () => new Tokens(keys: [], indexes: [], filter: fn () => [], allowed: $hook))->toThrow(TypeError::class);
})->with([
    'false' => [false],
    'zero' => [0],
    'an empty text' => [''],
]);
