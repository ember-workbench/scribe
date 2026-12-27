<?php

declare(strict_types=1);

namespace Scribe\Laravel\Facades;

use Illuminate\Support\Facades\Facade;

/**
 * @method static void commands(array $commands)
 * @method static \Scribe\Laravel\Command|null command(string $id)
 * @method static void authorize(\Closure $hook)
 * @method static void readsAllHistory(\Closure $hook)
 * @method static void resolveUserUsing(\Closure $resolver)
 * @method static \Scribe\Laravel\Reverter reverter(string $model, ?\Scribe\Laravel\Reverter $reverter = null)
 * @method static void record(\Illuminate\Database\Eloquent\Model $model, ?array $before, ?array $after)
 * @method static void ifMatch(\Illuminate\Database\Eloquent\Model $model)
 * @method static void tokens(\Scribe\Laravel\Tokens $tokens)
 * @method static \Scribe\Laravel\Search\SearchIndex|null searchIndex(string $name, ?\Scribe\Laravel\Search\SearchIndex $index = null)
 * @method static void indexer(string $name, \Scribe\Laravel\Indexing\Indexer $indexer)
 *
 * @see \Scribe\Laravel\Scribe
 */
final class Scribe extends Facade
{
    protected static function getFacadeAccessor(): string
    {
        return \Scribe\Laravel\Scribe::class;
    }
}
