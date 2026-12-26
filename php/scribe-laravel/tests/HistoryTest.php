<?php

declare(strict_types=1);

use Workbench\App\Note;

function history(): array
{
    return test()->get('/scribe/history-entries?filter[scope]=notes:1', api())->json('data');
}

function undo(string $entry, string $route = 'undos', string $user = 'ada')
{
    return test()->postJson("/scribe/{$route}", ['data' => ['type' => $route, 'attributes' => ['entry' => $entry]]], api(['X-Test-User' => $user]));
}

const GROUP = '00000000-0000-4000-8000-000000000002';

it('needs filter[scope]', function () {
    $this->get('/scribe/history-entries', api())->assertStatus(422)->assertJsonPath('errors.0.source.parameter', 'filter[scope]');
});

it('joins commands with the same group into one entry', function () {
    $this->postJson('/scribe/command-runs', runBody('note.rename', ['title' => 'A2'], ['note' => '1']), api(['X-Command-Group' => GROUP]));
    $this->postJson('/scribe/command-runs', runBody('note.rename', ['title' => 'B2'], ['note' => '2']), api(['X-Command-Group' => GROUP]));

    expect(history())->toHaveCount(1);
    expect(history()[0]['id'])->toBe(GROUP);
    expect(history()[0]['attributes']['group'])->toBe(GROUP);
    expect(history()[0]['attributes']['changes'])->toHaveCount(2);
});

it('gives history newest first, in pages', function () {
    foreach (['N1', 'N2', 'N3'] as $title) {
        $this->postJson('/scribe/command-runs', runBody('note.create', ['title' => $title]), api());
    }
    $first = $this->get('/scribe/history-entries?filter[scope]=notes:1&page[size]=2', api());

    expect(collect($first->json('data'))->pluck('attributes.seq')->all())->toBe([3, 2]);
    parse_str(parse_url($first->json('links.next'), PHP_URL_QUERY), $query);
    $second = $this->get('/scribe/history-entries?filter[scope]=notes:1&page[size]=2&page[cursor]='.$query['page']['cursor'], api());
    expect(collect($second->json('data'))->pluck('attributes.seq')->all())->toBe([1]);
    expect($second->json('links.next'))->toBeNull();
});

it('keeps only the changed fields of an update', function () {
    $this->postJson('/scribe/command-runs', runBody('note.rename', ['title' => 'A2'], ['note' => '1']), api());

    expect(history()[0]['attributes']['changes'][0])->toBe([
        'model' => 'note', 'objectId' => '1', 'op' => 'update',
        'before' => ['title' => 'Alpha'], 'after' => ['title' => 'A2'],
        'versionBefore' => 1, 'versionAfter' => 2,
    ]);
});

it('undoes and redoes a create', function () {
    $this->postJson('/scribe/command-runs', runBody('note.create', ['title' => 'Delta']), api());
    $entry = history()[0]['id'];

    undo($entry)->assertStatus(201)->assertJsonPath('data.attributes.undone', true);
    expect(Note::query()->where('title', 'Delta')->exists())->toBeFalse();
    undo($entry, 'redos')->assertStatus(201)->assertJsonPath('data.attributes.undone', false);
    expect(Note::query()->where('title', 'Delta')->first()->version)->toBe(1);
});

it('undoes a delete: the row comes back with its id', function () {
    $this->postJson('/scribe/command-runs', runBody('note.delete', [], ['note' => '2']), api());
    undo(history()[0]['id'])->assertStatus(201);

    expect(Note::query()->find(2))->title->toBe('Beta')->version->toBe(2);
});

it('undoes a group in one step, and undoes admin.purge', function () {
    $this->postJson('/scribe/command-runs', runBody('note.rename', ['title' => 'A2'], ['note' => '1']), api(['X-Command-Group' => GROUP]));
    $this->postJson('/scribe/command-runs', runBody('admin.purge'), api(['X-Command-Group' => GROUP]));
    expect(Note::query()->count())->toBe(0);

    undo(GROUP)->assertStatus(201);
    expect(Note::query()->orderBy('id')->pluck('title')->all())->toBe(['Alpha', 'Beta', 'Gamma']);
});

it('refuses an undo when a record changed after the entry', function () {
    $this->postJson('/scribe/command-runs', runBody('note.rename', ['title' => 'A2'], ['note' => '1']), api());
    $old = history()[0]['id'];
    $this->postJson('/scribe/command-runs', runBody('note.rename', ['title' => 'A3'], ['note' => '1']), api(['X-Test-User' => 'bob']));

    expect(collect(history())->firstWhere('id', $old)['attributes']['undoable'])->toBeFalse();
    undo($old)->assertStatus(409)
        ->assertJsonPath('errors.0.code', 'stale')
        ->assertJsonPath('errors.0.meta', ['actor' => ['id' => 'bob'], 'seq' => 2, 'version' => 3]);
    expect(Note::query()->find(1)->title)->toBe('A3');
});

it('refuses a redo when a record changed after the undo', function () {
    $this->postJson('/scribe/command-runs', runBody('note.rename', ['title' => 'A2'], ['note' => '1']), api());
    $entry = history()[0]['id'];
    undo($entry);
    Note::query()->find(1)->update(['title' => 'Outside']);

    undo($entry, 'redos')->assertStatus(409)->assertJsonPath('errors.0.code', 'stale');
});

it('refuses to undo an entry twice, and to redo an entry that is not undone', function () {
    $this->postJson('/scribe/command-runs', runBody('note.create', ['title' => 'Delta']), api());
    $entry = history()[0]['id'];

    undo($entry, 'redos')->assertStatus(409)->assertJsonPath('errors.0.code', 'not-writable');
    undo($entry)->assertStatus(201);
    undo($entry)->assertStatus(409)->assertJsonPath('errors.0.code', 'not-writable');
});

it('refuses an undo and a redo of a command that the user may not run', function () {
    $this->postJson('/scribe/command-runs', runBody('admin.purge'), api());
    $entry = history()[0]['id'];

    undo($entry, user: 'bob')->assertStatus(403)->assertJsonPath('errors.0.code', 'forbidden');
    expect(Note::query()->count())->toBe(0);
    undo($entry)->assertStatus(201);
    undo($entry, 'redos', 'bob')->assertStatus(403);
    expect(Note::query()->count())->toBe(3);
});

it('checks the policy hooks of each command of a group', function () {
    $this->postJson('/scribe/command-runs', runBody('admin.purge'), api(['X-Command-Group' => GROUP]));
    $this->postJson('/scribe/command-runs', runBody('note.create', ['title' => 'Delta']), api(['X-Command-Group' => GROUP]));

    undo(GROUP, user: 'bob')->assertStatus(403);
    undo(GROUP)->assertStatus(201);
});

it('answers 404 for an entry that does not exist', function () {
    undo('nope')->assertStatus(404)->assertJsonPath('errors.0.code', 'not-found');
});
