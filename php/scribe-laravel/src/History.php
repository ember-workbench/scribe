<?php

declare(strict_types=1);

namespace Scribe\Laravel;

use Closure;
use Illuminate\Support\Collection;
use Illuminate\Support\Facades\DB;
use Scribe\Laravel\Models\CommandRun;
use Scribe\Laravel\Models\LoggedChange;
use Scribe\Laravel\Models\LoggedCommand;

/** History entries, undo and redo (ADR 0010). One entry is one group of logged commands. */
final class History
{
    public function __construct(private readonly Scribe $scribe, private readonly Journal $journal) {}

    /**
     * One page of the entries of a scope, newest first. With a reader, the page has only the log
     * rows that its user may read (ADR 0019). With no reader, it has all of them: the caller makes
     * its own check.
     *
     * @return array{0: list<array<string, mixed>>, 1: bool} The entries, and true when a next page exists.
     */
    public function page(string $scope, int $offset, int $size, ?HistoryReader $reader = null): array
    {
        $all = $reader === null || $reader->all($scope);
        if (! $all && $reader->actor === null) {
            return [[], false];
        }
        $rows = LoggedCommand::query()
            ->where('scope', $scope)
            ->when(! $all, fn ($query) => $query->where('actor', $reader->actor))
            ->groupBy('entry')
            ->selectRaw('entry, max(seq) as last')
            ->orderByDesc('last')
            ->offset($offset)
            ->limit($size + 1)
            ->pluck('entry');
        $entries = $rows->take($size)->map(fn (string $entry) => $this->readableResource($entry, $reader))->filter()->values()->all();

        return [$entries, $rows->count() > $size];
    }

    /**
     * The entry with the log rows that the reader may read, or null. The check of each row comes
     * after the query of the entries: a group can have rows in more than one scope, and another
     * user can add a row at any time.
     */
    private function readableResource(string $entry, ?HistoryReader $reader): ?array
    {
        $members = $this->members($entry);
        $rows = $reader?->readable($members) ?? $members;

        return $rows->isEmpty() ? null : $this->resource($rows, $rows->count() === $members->count());
    }

    /**
     * Undoes (or, with `$undo` false, redoes) all commands of an entry, and gives the entry. When
     * `$allowed` gives false for a command of the entry, the answer is 403 and nothing changes.
     *
     * @param  (Closure(LoggedCommand): bool)|null  $allowed
     */
    public function apply(string $entry, bool $undo, ?Closure $allowed = null): array
    {
        return DB::transaction(function () use ($entry, $undo, $allowed) {
            $members = $this->members($entry);
            if ($members->isEmpty()) {
                throw ScribeException::notFound("History entry {$entry}");
            }
            if ($allowed !== null && ! $members->every(fn (LoggedCommand $log) => $allowed($log))) {
                throw ScribeException::forbidden();
            }
            if ($members->first()->undone === $undo) {
                throw ScribeException::make(409, 'not-writable', $undo ? 'The entry is already undone' : 'The entry is not undone');
            }
            $changes = $members->flatMap->changes;
            $undo ? $this->undo($changes) : $this->redo($changes);
            LoggedCommand::query()->where('entry', $entry)->update(['undone' => $undo]);

            return $this->resource($this->members($entry));
        });
    }

    /**
     * True when the policy hooks of the command let the user undo or redo it. A write of a host
     * route can name a command that is not registered: it has no hook.
     */
    public function allows(mixed $user, LoggedCommand $log): bool
    {
        $command = $this->scribe->command($log->command);

        return $command === null || $this->scribe->allows($user, $command, $this->policyContext($user, $log));
    }

    /**
     * For a run of another user, the hooks get the context of that run. For an own run, they get
     * an empty context, as in the catalog: the run already had this check, and the record can be
     * gone now, for example after a delete. A write of a host route has no context.
     *
     * @return array<string, string>
     */
    private function policyContext(mixed $user, LoggedCommand $log): array
    {
        if ($log->client_id === null || $log->actor === $this->scribe->actorId($user)) {
            return [];
        }
        $run = CommandRun::query()
            ->where('actor', $log->actor)
            ->where('client_id', $log->client_id)
            ->where('command', $log->command)
            ->first();

        return $run === null ? [] : CommandRun::strings(json_decode($run->context));
    }

    /** @param  Collection<int, LoggedChange>  $changes */
    private function undo(Collection $changes): void
    {
        if (! $this->atLogged($changes)) {
            throw $this->stale($changes);
        }
        foreach ($changes->reverse() as $change) {
            $reverter = $this->scribe->reverter($change->model);
            $id = $change->object_id;
            match ($change->op) {
                'create' => $reverter->remove($id),
                'delete' => $reverter->put($id, $change->fields('before'), (int) $change->version_before + 1),
                default => $reverter->put($id, $change->fields('before'), (int) $reverter->version($id) + 1),
            };
        }
        foreach ($this->latest($changes) as $change) {
            $change->update(['undo_version' => $this->scribe->reverter($change->model)->version($change->object_id)]);
        }
    }

    /** @param  Collection<int, LoggedChange>  $changes */
    private function redo(Collection $changes): void
    {
        foreach ($this->latest($changes) as $change) {
            if ($this->scribe->reverter($change->model)->version($change->object_id) !== $change->undo_version) {
                throw $this->stale($changes);
            }
        }
        foreach ($changes as $change) {
            $reverter = $this->scribe->reverter($change->model);
            $id = $change->object_id;
            $version = (int) $reverter->version($id) + 1;
            match ($change->op) {
                'delete' => $reverter->remove($id),
                default => $reverter->put($id, $change->fields('after'), $version),
            };
        }
    }

    /** @return Collection<int, LoggedCommand> */
    private function members(string $entry): Collection
    {
        return LoggedCommand::query()->with('changes')->where('entry', $entry)->orderBy('id')->get();
    }

    /**
     * The entry of some log rows. `$whole` is false when the user may not read each of its rows.
     *
     * @param  Collection<int, LoggedCommand>  $members
     */
    private function resource(Collection $members, bool $whole = true): array
    {
        $last = $members->last();
        $changes = $members->flatMap->changes;

        return [
            'type' => 'history-entries',
            'id' => $last->entry,
            'attributes' => [
                'seq' => $last->seq,
                'command' => $last->command,
                'scope' => $last->scope,
                'group' => $last->group,
                'actor' => $last->actor === null ? null : ['id' => $last->actor],
                'createdAt' => $last->created_at?->toIso8601ZuluString(),
                'undone' => $last->undone,
                'undoable' => $whole && ! $last->undone && $this->atLogged($changes),
                'changes' => $changes->map->toProtocol()->values()->all(),
            ],
        ];
    }

    /** True when each record is still at the version that the log wrote. */
    private function atLogged(Collection $changes): bool
    {
        return $this->moved($changes) === null;
    }

    /** The first record that is not at its logged version, or null. */
    private function moved(Collection $changes): ?LoggedChange
    {
        return $this->latest($changes)->first(function (LoggedChange $change) {
            $version = $this->scribe->reverter($change->model)->version($change->object_id);

            return $change->op === 'delete' ? $version !== null : $version !== $change->version_after;
        });
    }

    /**
     * The last change of each record.
     *
     * @return Collection<string, LoggedChange>
     */
    private function latest(Collection $changes): Collection
    {
        return $changes->keyBy(fn (LoggedChange $change) => "{$change->model}:{$change->object_id}");
    }

    private function stale(Collection $changes): StaleException
    {
        $moved = $this->moved($changes) ?? $this->latest($changes)->first();
        $version = $this->scribe->reverter($moved->model)->version($moved->object_id);

        return StaleException::of($this->journal->lastWrite($moved->model, $moved->object_id), $version, 'A record changed after this entry');
    }
}
