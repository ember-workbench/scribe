<?php

declare(strict_types=1);

use Illuminate\Auth\GenericUser;
use Scribe\Laravel\Command;
use Scribe\Laravel\Facades\Scribe;
use Scribe\Laravel\Invocation;
use Scribe\Laravel\Models\LoggedCommand;
use Scribe\Laravel\Reverter;
use Scribe\Laravel\Tests\FailingJob;
use Workbench\App\Note;

it('hides and refuses a command that a closure policy hook refuses', function () {
    Scribe::authorize(fn ($user, Command $command, array $context) => $command->id !== 'note.create' || $user->getAuthIdentifier() !== 'bob');

    $ids = collect($this->get('/scribe/commands', api(['X-Test-User' => 'bob']))->json('data'))->pluck('id');
    expect($ids)->not->toContain('note.create');
    $this->postJson('/scribe/command-runs', runBody('note.create', ['title' => 'X']), api(['X-Test-User' => 'bob']))->assertStatus(403);
    $this->postJson('/scribe/command-runs', runBody('note.create', ['title' => 'X']), api())->assertStatus(201);
});

it('gives the context of the run to allowed()', function () {
    Scribe::commands([new class extends Command
    {
        public string $id = 'note.only_one';

        public string $title = 'Only note 1';

        public array $needs = ['note'];

        public function allowed(mixed $user, array $context): bool
        {
            return ($context['note'] ?? '1') === '1';
        }

        public function handle(Invocation $run): mixed
        {
            return 'ok';
        }
    }]);

    $this->postJson('/scribe/command-runs', runBody('note.only_one', [], ['note' => '1']), api())->assertStatus(201)->assertJsonPath('data.attributes.result', 'ok');
    $this->postJson('/scribe/command-runs', runBody('note.only_one', [], ['note' => '2']), api())->assertStatus(403);
});

it('gives the context of the run of another user to the hooks of an undo, and an empty one for an own run', function () {
    $seen = new ArrayObject;
    Scribe::readsAllHistory(fn () => true);
    Scribe::authorize(function ($user, Command $command, array $context) use ($seen) {
        $id = $user->getAuthIdentifier();
        $seen[] = [$id, $context];

        // A user can only rename the own note: 1 is the note of Ada, 2 is the note of Bob.
        return $command->id !== 'note.rename' || in_array($context['note'] ?? null, [null, ['ada' => '1', 'bob' => '2'][$id]], true);
    });
    $this->postJson('/scribe/command-runs', runBody('note.rename', ['title' => 'A2'], ['note' => '1']), api(['X-Command-Client-Id' => '00000000-0000-4000-8000-000000000001']))->assertStatus(201);
    $entry = $this->get('/scribe/history-entries?filter[scope]=notes:1', api())->json('data.0.id');
    $body = ['data' => ['type' => 'undos', 'attributes' => ['entry' => $entry]]];
    $seen->exchangeArray([]);

    $this->postJson('/scribe/undos', $body, api(['X-Test-User' => 'bob']))->assertStatus(403);
    $this->postJson('/scribe/undos', $body, api())->assertStatus(201);
    expect($seen->getArrayCopy())->toBe([['bob', ['note' => '1']], ['ada', []]]);
});

it('has no hook for an undo of a command that is not registered', function () {
    $this->postJson('/scribe/command-runs', runBody('note.create', ['title' => 'Delta']), api());
    LoggedCommand::query()->update(['command' => 'note.local']);
    $entry = $this->get('/scribe/history-entries?filter[scope]=notes:1', api())->json('data.0.id');

    $this->postJson('/scribe/undos', ['data' => ['type' => 'undos', 'attributes' => ['entry' => $entry]]], api())->assertStatus(201);
});

it('gives a run with no user to a request with no user', function () {
    Scribe::resolveUserUsing(fn () => null);
    $id = $this->postJson('/scribe/command-runs', runBody('nav.home'), api())->json('data.id');

    $this->get("/scribe/command-runs/{$id}", api())->assertStatus(200);
    Scribe::resolveUserUsing(fn () => new GenericUser(['id' => 'carol']));
    $this->get("/scribe/command-runs/{$id}", api())->assertStatus(404);
});

it('takes the user from a custom resolver', function () {
    Scribe::resolveUserUsing(fn () => new GenericUser(['id' => 'carol']));

    $this->postJson('/scribe/command-runs', runBody('note.create', ['title' => 'Delta']), api());
    expect($this->get('/scribe/history-entries?filter[scope]=notes:1', api())->json('data.0.attributes.actor'))->toBe(['id' => 'carol']);
});

it('undoes through a reverter that the host registers', function () {
    $calls = new ArrayObject;
    Scribe::reverter('note', new class($calls) implements Reverter
    {
        public function __construct(private ArrayObject $calls) {}

        public function version(string $id): ?int
        {
            return Note::query()->find($id)?->version;
        }

        public function put(string $id, array $fields, int $version): void
        {
            $this->calls[] = "put {$id} v{$version}";
            Note::query()->find($id)->forceFill([...$fields, 'version' => $version])->save();
        }

        public function remove(string $id): void
        {
            $this->calls[] = "remove {$id}";
        }
    });
    $this->postJson('/scribe/command-runs', runBody('note.rename', ['title' => 'A2'], ['note' => '1']), api());
    $entry = $this->get('/scribe/history-entries?filter[scope]=notes:1', api())->json('data.0.id');

    $this->postJson('/scribe/undos', ['data' => ['type' => 'undos', 'attributes' => ['entry' => $entry]]], api())->assertStatus(201);
    expect($calls->getArrayCopy())->toBe(['put 1 v3']);
    expect(Note::query()->find(1)->title)->toBe('Alpha');
});

it('records nothing when no command is open', function () {
    $note = Note::query()->find(1);
    $before = $note->getAttributes();
    $note->update(['title' => 'Console']);
    Scribe::record($note, $before, $note->getAttributes());

    expect(LoggedCommand::query()->count())->toBe(0);
    expect($note->version)->toBe(2);
});

it('marks a queued run as failed when its job fails', function () {
    $job = new FailingJob;
    Scribe::commands([new class($job) extends Command
    {
        public string $id = 'note.broken';

        public string $title = 'A broken job';

        public function __construct(private object $job) {}

        public function handle(Invocation $run): mixed
        {
            return $this->job;
        }
    }]);
    $id = $this->postJson('/scribe/command-runs', runBody('note.broken'), api())->assertStatus(202)->json('data.id');

    $this->get("/scribe/command-runs/{$id}", api())->assertJsonPath('data.attributes.status', 'failed')->assertJsonPath('data.attributes.error.code', 'command-failed');
});
