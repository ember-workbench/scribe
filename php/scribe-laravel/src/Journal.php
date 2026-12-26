<?php

declare(strict_types=1);

namespace Scribe\Laravel;

use Closure;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;
use Scribe\Laravel\Http\CommandHeaders;
use Scribe\Laravel\Models\LoggedChange;
use Scribe\Laravel\Models\LoggedCommand;
use Throwable;

/**
 * The open command and the command log (ADR 0010). The run route and the write wrapper both
 * use `run()`: it opens a command, runs the write in one transaction, and appends the log row.
 */
final class Journal
{
    /** @var list<array<string, mixed>>|null The changes of the open command, or null. */
    private ?array $changes = null;

    private ?int $ifMatch = null;

    public function isOpen(): bool
    {
        return $this->changes !== null;
    }

    /** The version of `If-Match` of the open command, or null for no check. */
    public function ifMatch(): ?int
    {
        return $this->ifMatch;
    }

    /**
     * Runs `$write` in one transaction. `$keep` gets the result and the log row (or null when
     * nothing was recorded). It runs in the transaction, and false rolls back all of it.
     *
     * @template T
     *
     * @param  Closure(): T  $write
     * @param  (Closure(T, LoggedCommand|null): bool)|null  $keep
     * @return array{0: T, 1: LoggedCommand|null}
     */
    public function run(string $command, ?string $scope, ?string $actor, CommandHeaders $headers, Closure $write, ?Closure $keep = null): array
    {
        DB::beginTransaction();
        $this->changes = [];
        $this->ifMatch = $headers->ifMatch;
        try {
            $result = $write();
            $changes = $this->changes;
            $this->close();
            $log = $changes === [] ? null : $this->append($command, $scope ?? '', $actor, $headers, $changes);
            if ($keep !== null && ! $keep($result, $log)) {
                DB::rollBack();

                return [$result, null];
            }
            DB::commit();

            return [$result, $log];
        } catch (Throwable $caught) {
            $this->close();
            DB::rollBack();
            throw $caught;
        }
    }

    /**
     * Records one write of the open command. `$before` is null for a create, and `$after` is
     * null for a delete. The `version` field of each side gives the versions. With no open
     * command (a job, a console task), it does nothing.
     */
    public function record(Model $model, ?array $before, ?array $after): void
    {
        if ($this->changes === null) {
            return;
        }
        $op = $before === null ? 'create' : ($after === null ? 'delete' : 'update');
        $versionBefore = isset($before['version']) ? (int) $before['version'] : null;
        $versionAfter = isset($after['version']) ? (int) $after['version'] : null;
        if ($op === 'update') {
            // An update keeps only the changed fields.
            $changed = array_keys(array_filter($after, fn ($value, $key) => $key !== 'version' && (! array_key_exists($key, $before) || $before[$key] !== $value), ARRAY_FILTER_USE_BOTH));
            $before = array_intersect_key($before, array_flip($changed));
            $after = array_intersect_key($after, array_flip($changed));
        }
        $this->changes[] = [
            'model' => $model->getMorphClass(),
            'object_id' => (string) $model->getKey(),
            'op' => $op,
            'before' => $before === null ? null : json_encode((object) $before, JSON_UNESCAPED_UNICODE),
            'after' => $after === null ? null : json_encode((object) $after, JSON_UNESCAPED_UNICODE),
            'version_before' => $versionBefore,
            'version_after' => $versionAfter,
        ];
    }

    /** The last logged write of a record, for a 409 `stale` answer. */
    public function lastWrite(string $model, string $id): ?LoggedCommand
    {
        return LoggedChange::query()->with('command')->where('model', $model)->where('object_id', $id)->latest('id')->first()?->command;
    }

    private function close(): void
    {
        $this->changes = null;
        $this->ifMatch = null;
    }

    /** @param  list<array<string, mixed>>  $changes */
    private function append(string $command, string $scope, ?string $actor, CommandHeaders $headers, array $changes): LoggedCommand
    {
        // The seq is gapless in its scope. The unique index refuses a second writer with the same seq.
        $seq = (int) LoggedCommand::query()->where('scope', $scope)->max('seq') + 1;
        $log = LoggedCommand::query()->create([
            'scope' => $scope,
            'seq' => $seq,
            'command' => $command,
            'actor' => $actor,
            'group' => $headers->group,
            'entry' => $headers->group ?? (string) Str::uuid(),
            'client_id' => $headers->clientId,
        ]);
        $log->changes()->createMany($changes);

        return $log;
    }
}
