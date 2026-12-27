<?php

declare(strict_types=1);

namespace Workbench\App\Commands;

use Scribe\Laravel\Facades\Scribe;
use Scribe\Laravel\Invocation;
use Workbench\App\Note;

final class DeleteNote extends NoteCommand
{
    public string $id = 'note.delete';

    public string $title = 'Delete the note';

    public array $needs = ['note'];

    public bool $undoable = true;

    /** For Bob and the note 1, the Gate gives nothing. The type of `allowed()` is a boolean. */
    public ?string $ability = 'note-delete';

    public function allowed(mixed $user, array $context): bool
    {
        return ! ($user?->getAuthIdentifier() === 'bob' && ($context['note'] ?? null) === '3');
    }

    public function handle(Invocation $run): mixed
    {
        $note = Note::query()->findOrFail($run->context['note']);
        Scribe::ifMatch($note);
        $before = $note->getAttributes();
        $note->delete();
        Scribe::record($note, $before, null);

        return null;
    }
}
