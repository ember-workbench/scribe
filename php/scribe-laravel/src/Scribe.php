<?php

declare(strict_types=1);

namespace Scribe\Laravel;

use Closure;
use Illuminate\Contracts\Container\Container;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\Relation;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Gate;
use InvalidArgumentException;
use Scribe\Laravel\Indexing\Indexer;
use Scribe\Laravel\Search\SearchIndex;

/**
 * The registry of a Scribe host: the commands, the policy hooks, the reverters and the token
 * minting. The facade `Scribe\Laravel\Facades\Scribe` gives the same object.
 */
final class Scribe
{
    /** @var array<string, class-string<Command>|Command> */
    private array $commands = [];

    /** @var list<Closure(mixed, Command, array): bool> */
    private array $policies = [];

    /** @var array<string, Reverter> */
    private array $reverters = [];

    private ?Closure $user = null;

    private ?Closure $readsAllHistory = null;

    private ?Tokens $tokens = null;

    /** @var array<string, SearchIndex> */
    private array $searchIndexes = [];

    /** @var array<string, Indexer> */
    private array $indexers = [];

    public function __construct(private readonly Container $container, private readonly Journal $journal) {}

    /**
     * Adds the commands (ADR 0018). It refuses an id that the protocol does not allow, a second
     * command with the same id and a command with no title.
     *
     * @param  list<class-string<Command>|Command>  $commands
     */
    public function commands(array $commands): void
    {
        foreach ($commands as $command) {
            $instance = is_string($command) ? $this->container->make($command) : $command;
            $id = $instance->id ?? '';
            if (preg_match('/^[a-z][A-Za-z0-9_.]{0,199}$/', $id) !== 1) {
                throw new InvalidArgumentException(sprintf('Scribe: %s has a bad id "%s".', class_basename($instance), $id));
            }
            if (isset($this->commands[$id])) {
                $other = $this->commands[$id];
                throw new InvalidArgumentException(sprintf(
                    'Scribe: %s and %s have the same id "%s".',
                    class_basename($instance),
                    class_basename($other),
                    $id,
                ));
            }
            if (($instance->title ?? '') === '') {
                throw new InvalidArgumentException(sprintf('Scribe: "%s" has no title.', $id));
            }
            $this->commands[$id] = $command;
        }
    }

    public function command(string $id): ?Command
    {
        $command = $this->commands[$id] ?? null;

        return is_string($command) ? $this->container->make($command) : $command;
    }

    /** @return list<Command> */
    public function all(): array
    {
        return array_map(fn (string $id) => $this->command($id), array_keys($this->commands));
    }

    /** Adds a policy hook for all commands: `fn ($user, Command $command, array $context): bool`. */
    public function authorize(Closure $hook): void
    {
        $this->policies[] = $hook;
    }

    /** True when the Gate ability, each policy hook and `allowed()` of the command allow the user. */
    public function allows(mixed $user, Command $command, array $context): bool
    {
        if ($command->ability !== null && ! Gate::forUser($user)->allows($command->ability, [$command, $context])) {
            return false;
        }
        foreach ($this->policies as $hook) {
            if (! $hook($user, $command, $context)) {
                return false;
            }
        }

        return $command->allowed($user, $context);
    }

    /**
     * Sets the policy hook of the history (ADR 0019): `fn ($user, string $scope): bool`. It gives
     * true when the user may read the log rows of all users in the scope. With another answer, or
     * with no hook, a user reads only the own log rows, and can undo and redo only the own entries.
     */
    public function readsAllHistory(Closure $hook): void
    {
        $this->readsAllHistory = $hook;
    }

    /** What a user may read of the log, for one request. */
    public function historyReader(mixed $user): HistoryReader
    {
        return new HistoryReader($user, $this->actorId($user), $this->readsAllHistory);
    }

    /** Sets how Scribe gets the user of a request. The default is `$request->user()`. */
    public function resolveUserUsing(Closure $resolver): void
    {
        $this->user = $resolver;
    }

    public function user(Request $request): mixed
    {
        return $this->user !== null ? ($this->user)($request) : $request->user();
    }

    /** The id of a user in the log and in token ids. */
    public function actorId(mixed $user): ?string
    {
        if ($user === null) {
            return null;
        }

        return (string) (method_exists($user, 'getAuthIdentifier') ? $user->getAuthIdentifier() : $user);
    }

    /** Registers the reverter of a model. A model with no reverter gets an `EloquentReverter`. */
    public function reverter(string $model, ?Reverter $reverter = null): Reverter
    {
        if ($reverter !== null) {
            return $this->reverters[$model] = $reverter;
        }
        if (isset($this->reverters[$model])) {
            return $this->reverters[$model];
        }
        $class = Relation::getMorphedModel($model) ?? $model;
        if (! is_subclass_of($class, Model::class)) {
            throw new InvalidArgumentException("Scribe has no reverter for the model {$model}.");
        }

        return $this->reverters[$model] = new EloquentReverter($class);
    }

    /** Records one write of the open command (ADR 0010). See `Journal::record()`. */
    public function record(Model $model, ?array $before, ?array $after): void
    {
        $this->journal->record($model, $before, $after);
    }

    /** Checks the version of a record against `If-Match` of the open command. Else 409 `stale`. */
    public function ifMatch(Model $model): void
    {
        $expected = $this->journal->ifMatch();
        $version = $model->getAttribute('version');
        if ($expected !== null && (int) $version !== $expected) {
            throw StaleException::of($this->journal->lastWrite($model->getMorphClass(), (string) $model->getKey()), $version === null ? null : (int) $version);
        }
    }

    /** Sets the token minting of `POST /search-tokens` (ADR 0002). */
    public function tokens(Tokens $tokens): void
    {
        $this->tokens = $tokens;
    }

    public function tokenConfig(): ?Tokens
    {
        return $this->tokens;
    }

    /** Adds (or replaces) an index of `POST /search-results` (ADR 0003). */
    public function searchIndex(string $name, ?SearchIndex $index = null): ?SearchIndex
    {
        if ($index !== null) {
            $this->searchIndexes[$name] = $index;
        }

        return $this->searchIndexes[$name] ?? null;
    }

    /** Adds an indexer, and its model hooks. `scribe:reindex` knows it by its name. */
    public function indexer(string $name, Indexer $indexer): void
    {
        $this->indexers[$name] = $indexer;
        $indexer->observe();
    }

    /** @return array<string, Indexer> */
    public function indexers(): array
    {
        return $this->indexers;
    }
}
