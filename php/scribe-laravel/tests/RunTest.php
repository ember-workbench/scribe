<?php

declare(strict_types=1);

use Scribe\Laravel\Command;
use Scribe\Laravel\Facades\Scribe;
use Scribe\Laravel\Invocation;
use Workbench\App\ConformanceApp;
use Workbench\App\Note;

it('runs a command and answers 201 with the result', function () {
    $response = $this->postJson('/scribe/command-runs', runBody('nav.home'), api());

    $response->assertStatus(201);
    expect($response->json('data.type'))->toBe('command-runs');
    expect($response->json('data.attributes'))->toMatchArray(['status' => 'done', 'result' => ['href' => '/']]);
    expect($response->getContent())->toContain('"arguments":{}');
});

it('refuses a command that does not exist with 404', function () {
    $this->postJson('/scribe/command-runs', runBody('nope.nope'), api())
        ->assertStatus(404)->assertJsonPath('errors.0.code', 'not-found')->assertJsonPath('errors.0.status', '404');
});

it('refuses a run that the Gate refuses with 403', function () {
    $this->postJson('/scribe/command-runs', runBody('admin.purge'), api(['X-Test-User' => 'bob']))
        ->assertStatus(403)->assertJsonPath('errors.0.code', 'forbidden');
    expect(Note::query()->count())->toBe(3);
});

it('refuses a run without the context that the command needs', function () {
    $this->postJson('/scribe/command-runs', runBody('note.rename', ['title' => 'X']), api())
        ->assertStatus(422)->assertJsonPath('errors.0.source.pointer', '/data/attributes/context');
});

it('refuses arguments that do not match the schema, and points at the field', function (array $arguments) {
    $this->postJson('/scribe/command-runs', runBody('note.create', $arguments), api())
        ->assertStatus(422)
        ->assertJsonPath('errors.0.code', 'invalid-arguments')
        ->assertJsonPath('errors.0.source.pointer', '/data/attributes/arguments/title');
    expect(Note::query()->count())->toBe(3);
})->with([
    'no title' => [[]],
    'a long title' => [['title' => str_repeat('x', 81)]],
    'a number' => [['title' => 3]],
]);

it('checks the headers after the arguments, and names the bad header', function () {
    $this->postJson('/scribe/command-runs', runBody('note.create', ['title' => 'X']), api(['X-Command-Group' => 'not-a-uuid']))
        ->assertStatus(400)
        ->assertJsonPath('errors.0.code', 'bad-header')
        ->assertJsonPath('errors.0.source.header', 'X-Command-Group');
});

it('logs a write with X-Command-Seq and a history entry', function () {
    $response = $this->postJson('/scribe/command-runs', runBody('note.create', ['title' => 'Delta']), api());

    $response->assertStatus(201)->assertJsonPath('data.attributes.result', ['id' => '4']);
    $seq = $response->headers->get('X-Command-Seq');
    expect($seq)->toBe('1');
    $entry = $this->get('/scribe/history-entries?filter[scope]=notes:1', api())->json('data.0');
    expect($entry['attributes'])->toMatchArray(['command' => 'note.create', 'seq' => 1, 'undone' => false, 'undoable' => true, 'actor' => ['id' => 'ada']]);
    expect($entry['attributes']['changes'][0])->toMatchArray(['model' => 'note', 'objectId' => '4', 'op' => 'create']);
    expect($entry['attributes']['changes'][0]['after']['title'])->toBe('Delta');
});

it('does not log a command that writes nothing', function () {
    $this->postJson('/scribe/command-runs', runBody('nav.home'), api());

    expect($this->get('/scribe/history-entries?filter[scope]=notes:1', api())->json('data'))->toBe([]);
});

it('checks If-Match and answers 409 stale with the actor, seq and version', function () {
    $first = $this->postJson('/scribe/command-runs', runBody('note.rename', ['title' => 'Alpha 2'], ['note' => '1']), api(['If-Match' => '1', 'X-Test-User' => 'bob']));
    $first->assertStatus(201);

    $this->postJson('/scribe/command-runs', runBody('note.rename', ['title' => 'Alpha 3'], ['note' => '1']), api(['If-Match' => 'W/"1"']))
        ->assertStatus(409)
        ->assertJsonPath('errors.0.code', 'stale')
        ->assertJsonPath('errors.0.meta', ['actor' => ['id' => 'bob'], 'seq' => (int) $first->headers->get('X-Command-Seq'), 'version' => 2]);
    expect(Note::query()->find(1)->title)->toBe('Alpha 2');
});

it('applies a retry with the same client id only once', function () {
    $headers = api(['X-Command-Client-Id' => '00000000-0000-4000-8000-000000000001']);
    $first = $this->postJson('/scribe/command-runs', runBody('note.create', ['title' => 'Once']), $headers);
    $retry = $this->postJson('/scribe/command-runs', runBody('note.create', ['title' => 'Once']), $headers);

    $retry->assertStatus(200)->assertJsonPath('data.id', $first->json('data.id'));
    expect($retry->headers->get('X-Command-Seq'))->toBe($first->headers->get('X-Command-Seq'));
    expect(Note::query()->where('title', 'Once')->count())->toBe(1);
});

it('rolls back the writes of a command that fails', function () {
    Scribe::commands([new class extends Command
    {
        public string $id = 'note.rename_and_fail';

        public string $title = 'Rename note 1, then fail';

        public function scope(array $context): ?string
        {
            return 'notes:1';
        }

        public function handle(Invocation $run): mixed
        {
            $note = Note::query()->findOrFail(1);
            $before = $note->getAttributes();
            $note->update(['title' => 'X']);
            Scribe::record($note, $before, $note->getAttributes());
            throw new RuntimeException('The command failed after the write.');
        }
    }]);

    $this->postJson('/scribe/command-runs', runBody('note.rename_and_fail'), api())
        ->assertStatus(500)->assertJsonPath('errors.0.code', 'command-failed');
    expect(Note::query()->find(1)->title)->toBe('Alpha');
    expect($this->get('/scribe/history-entries?filter[scope]=notes:1', api())->json('data'))->toBe([]);
});

it('runs a long command as a job that the client polls', function () {
    $start = $this->postJson('/scribe/command-runs', runBody('note.export'), api());
    $start->assertStatus(202)->assertJsonPath('data.attributes.status', 'queued');
    $id = $start->json('data.id');

    $this->get("/scribe/command-runs/{$id}", api())->assertJsonPath('data.attributes.status', 'running')->assertJsonPath('data.attributes.progress', 0.5);
    $this->get("/scribe/command-runs/{$id}", api())->assertJsonPath('data.attributes.status', 'done')->assertJsonPath('data.attributes.result', ['count' => 3]);
});

it('gives a run to its user, and answers 404 to each other user', function () {
    $id = $this->postJson('/scribe/command-runs', runBody('note.create', ['title' => 'Delta']), api())->json('data.id');

    $this->get("/scribe/command-runs/{$id}", api())->assertStatus(200)->assertJsonPath('data.attributes.result', ['id' => '4']);
    $this->get("/scribe/command-runs/{$id}", api(['X-Test-User' => 'bob']))
        ->assertStatus(404)
        ->assertExactJson(['errors' => [['status' => '404', 'code' => 'not-found', 'title' => "Run {$id} does not exist"]]]);
});

it('answers 404 for a run that does not exist', function () {
    $this->get('/scribe/command-runs/nope', api())->assertStatus(404)->assertJsonPath('errors.0.code', 'not-found');
});

it('gives step options in pages', function () {
    $first = $this->get('/scribe/commands/note.open/options?filter[step]=note&page[size]=2', api());
    expect(collect($first->json('data'))->pluck('attributes.label')->all())->toBe(['Alpha', 'Beta']);
    $next = $first->json('links.next');
    parse_str(parse_url($next, PHP_URL_QUERY), $query);

    $second = $this->get('/scribe/commands/note.open/options?filter[step]=note&page[size]=2&page[cursor]='.$query['page']['cursor'], api());
    expect(collect($second->json('data'))->pluck('attributes.label')->all())->toBe(['Gamma']);
    expect($second->json('links.next'))->toBeNull();
});

it('gives the options that match the typed text, with previews', function () {
    $option = $this->get('/scribe/commands/note.open/options?filter[step]=note&filter[q]=beta', api())->json('data.0');

    expect($option['attributes'])->toBe(['label' => 'Beta', 'value' => '2', 'kind' => 'Note', 'preview' => ['body' => 'two']]);
});

it('answers 404 for a run id that is not a UUID, with no query (a uuid column on Postgres refuses it)', function () {
    $queries = 0;
    Illuminate\Support\Facades\DB::listen(function ($query) use (&$queries) {
        $queries += str_contains($query->sql, 'scribe_runs') ? 1 : 0;
    });

    $this->get('/scribe/command-runs/nope', api())->assertStatus(404)->assertJsonPath('errors.0.code', 'not-found');
    expect($queries)->toBe(0);
});

it('refuses options of a command that does not exist', function () {
    $this->get('/scribe/commands/nope.nope/options?filter[step]=x', api())->assertStatus(404);
});

it('resets the store and the log', function () {
    $this->postJson('/scribe/command-runs', runBody('note.create', ['title' => 'Delta']), api());
    ConformanceApp::reset();

    expect(Note::query()->pluck('title')->all())->toBe(['Alpha', 'Beta', 'Gamma']);
});
