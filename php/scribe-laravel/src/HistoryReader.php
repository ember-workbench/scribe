<?php

declare(strict_types=1);

namespace Scribe\Laravel;

use Closure;
use Illuminate\Support\Collection;
use Scribe\Laravel\Models\LoggedCommand;

/**
 * What one user may read of the log, for one request (ADR 0019). It asks the hook of
 * `Scribe::readsAllHistory()` one time for each scope. Only `true` permits the rows of other
 * users. A request with no user has no own rows.
 */
final class HistoryReader
{
    /** The id of the user in the log, or null when the request has no user. */
    public readonly ?string $actor;

    /** @var array<string, bool> The answer of the hook for each scope. */
    private array $answers = [];

    /** @param  (Closure(mixed, string): bool)|null  $hook */
    public function __construct(private readonly mixed $user, ?string $actor, private readonly ?Closure $hook)
    {
        $this->actor = $user === null || $actor === '' ? null : $actor;
    }

    /** True when the user may read the log rows of all users in the scope. */
    public function all(string $scope): bool
    {
        return $this->answers[$scope] ??= $this->hook !== null && ($this->hook)($this->user, $scope) === true;
    }

    /** True for an own log row, and for one in a scope that the app permits. */
    public function reads(?string $actor, string $scope): bool
    {
        return ($this->actor !== null && $actor === $this->actor) || $this->all($scope);
    }

    /**
     * The log rows of a history entry that the user may read.
     *
     * @param  Collection<int, LoggedCommand>  $members
     * @return Collection<int, LoggedCommand>
     */
    public function readable(Collection $members): Collection
    {
        return $members->filter(fn (LoggedCommand $log) => $this->reads($log->actor, $log->scope))->values();
    }
}
