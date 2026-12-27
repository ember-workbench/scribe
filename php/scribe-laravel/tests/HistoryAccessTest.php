<?php

declare(strict_types=1);

use Illuminate\Auth\GenericUser;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Route;
use Scribe\Laravel\Facades\Scribe;
use Scribe\Laravel\HistoryReader;
use Scribe\Laravel\Models\LoggedCommand;
use Workbench\App\Note;

// Who reads which rows of the log (ADR 0019): the history, an undo and the `stale` error.
const HIDDEN = ['actor' => null, 'seq' => null];
const JOINED = '00000000-0000-4000-8000-000000000005';

/** Renames a note as a user. */
function renameNote(string $note, string $title, string $user = 'ada', array $headers = [])
{
    return test()->postJson('/scribe/command-runs', runBody('note.rename', ['title' => $title], ['note' => $note]), api(['X-Test-User' => $user, ...$headers]));
}

/** The titles that the changes of each entry wrote. */
function written(array $entries): array
{
    return array_map(fn (array $entry) => array_map(fn (array $change) => $change['after']['title'], $entry['attributes']['changes']), $entries);
}

it('gives each user only the own entries when the hook does not give true', function (mixed $answer) {
    Scribe::readsAllHistory(fn () => $answer);
    renameNote('1', 'A2')->assertStatus(201);
    renameNote('2', 'B2', 'bob')->assertStatus(201);

    expect(written(history()))->toBe([['A2']]);
    expect(written(history('bob')))->toBe([['B2']]);
    undo(history()[0]['id'], user: 'bob')->assertStatus(403)->assertJsonPath('errors.0.code', 'forbidden');
    expect(Note::query()->find(1)->title)->toBe('A2');
    undo(history('bob')[0]['id'], user: 'bob')->assertStatus(201);
})->with([false, null, 1, 'yes']);

it('permits only the own rows with no hook', function () {
    $ada = new HistoryReader(new GenericUser(['id' => 'ada']), 'ada', null);

    expect([$ada->reads('ada', 'a:1'), $ada->reads('bob', 'a:1'), $ada->reads(null, 'a:1')])->toBe([true, false, false]);
    foreach ([null, ''] as $actor) {
        expect((new HistoryReader(null, $actor, null))->reads($actor, 'a:1'))->toBeFalse();
    }
});

it('counts only the own rows of a user in the pages', function () {
    foreach (['ada', 'bob', 'ada', 'bob', 'bob'] as $n => $user) {
        $this->postJson('/scribe/command-runs', runBody('note.create', ['title' => "N{$n}"]), api(['X-Test-User' => $user]))->assertStatus(201);
    }
    $first = $this->get('/scribe/history-entries?filter[scope]=notes:1&page[size]=2', api(['X-Test-User' => 'bob']));

    expect(collect($first->json('data'))->pluck('attributes.seq')->all())->toBe([5, 4]);
    parse_str(parse_url($first->json('links.next'), PHP_URL_QUERY), $query);
    $second = $this->get('/scribe/history-entries?filter[scope]=notes:1&page[size]=2&page[cursor]='.$query['page']['cursor'], api(['X-Test-User' => 'bob']));
    expect(collect($second->json('data'))->pluck('attributes.seq')->all())->toBe([2]);
    expect($second->json('links.next'))->toBeNull();
});

it('gives the user and the scope to the hook, one time for each scope of a request', function () {
    $calls = new ArrayObject;
    Scribe::readsAllHistory(function ($user, string $scope) use ($calls) {
        $calls[] = [$user->getAuthIdentifier(), $scope];

        return true;
    });
    renameNote('1', 'A2', headers: ['X-Command-Group' => JOINED]);
    renameNote('2', 'B2', headers: ['X-Command-Group' => JOINED, 'X-Command' => 'note.rename; scope=team:1']);
    $calls->exchangeArray([]);

    expect(written(history('bob')))->toBe([['A2', 'B2']]);
    expect($calls->getArrayCopy())->toBe([['bob', 'notes:1'], ['bob', 'team:1']]);
});

it('leaves out of an entry the changes that the user may not read', function () {
    renameNote('1', 'A2', headers: ['X-Command-Group' => JOINED]);
    renameNote('2', 'B2', headers: ['X-Command-Group' => JOINED, 'X-Command' => 'note.rename; scope=team:1']);

    $entries = history('bob', 'team:1');
    expect(written($entries))->toBe([['B2']]);
    expect($entries[0]['attributes'])->toMatchArray(['scope' => 'team:1', 'undoable' => false]);
    undo(JOINED, user: 'bob')->assertStatus(403);
    undo(JOINED)->assertStatus(201);
});

it('gives a request with no user no entry, also not one of a request with no user', function () {
    Scribe::readsAllHistory(fn () => false);
    Scribe::resolveUserUsing(fn () => null);
    renameNote('1', 'A2')->assertStatus(201);

    expect(history())->toBe([]);
    expect(LoggedCommand::query()->first()->actor)->toBeNull();
    undo(LoggedCommand::query()->first()->entry)->assertStatus(403);
    renameNote('1', 'A3', headers: ['If-Match' => '1'])->assertStatus(409)->assertJsonPath('errors.0.meta', [...HIDDEN, 'version' => 2]);
});

it('does not ask the hook before the check of filter[scope]', function () {
    Scribe::readsAllHistory(fn () => throw new LogicException('not asked'));

    $this->get('/scribe/history-entries', api())->assertStatus(422);
});

it('names the writer in the stale error of a run and of an undo only to a user that may read the write', function () {
    renameNote('1', 'B2', 'bob');
    $entry = history('bob')[0]['id'];
    renameNote('1', 'A3');

    renameNote('1', 'B4', 'bob', ['If-Match' => '2'])->assertStatus(409)->assertJsonPath('errors.0.meta', [...HIDDEN, 'version' => 3]);
    undo($entry, user: 'bob')->assertStatus(409)->assertJsonPath('errors.0.meta', [...HIDDEN, 'version' => 3]);
    undo($entry)->assertStatus(409)->assertJsonPath('errors.0.meta', ['actor' => ['id' => 'ada'], 'seq' => 2, 'version' => 3]);
});

it('names the writer in the stale error of a host route only to a user that may read the write', function () {
    Route::middleware(['api', 'scribe.command'])->patch('notes/{note}', function (Request $request, Note $note) {
        Scribe::ifMatch($note);

        return response()->noContent();
    });
    renameNote('1', 'A2');
    $patch = fn (string $user) => $this->patchJson('/notes/1', [], ['X-Test-User' => $user, 'X-Command' => 'note.rename; scope=notes:1', 'If-Match' => '1'])->assertStatus(409);

    $patch('bob')->assertJsonPath('errors.0.meta', [...HIDDEN, 'version' => 2]);
    $patch('ada')->assertJsonPath('errors.0.meta', ['actor' => ['id' => 'ada'], 'seq' => 1, 'version' => 2]);
});
