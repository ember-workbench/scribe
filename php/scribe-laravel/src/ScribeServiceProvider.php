<?php

declare(strict_types=1);

namespace Scribe\Laravel;

use Illuminate\Routing\Router;
use Illuminate\Support\Facades\Route;
use Illuminate\Support\ServiceProvider;
use Scribe\Laravel\Console\ReindexCommand;
use Scribe\Laravel\Http\Controllers\CommandController;
use Scribe\Laravel\Http\Controllers\HistoryController;
use Scribe\Laravel\Http\Controllers\RunController;
use Scribe\Laravel\Http\Controllers\SearchController;
use Scribe\Laravel\Http\Controllers\TokenController;
use Scribe\Laravel\Http\Middleware\WriteCommand;

/**
 * Loads Scribe into a Laravel app: the routes of docs/protocol.md below `scribe.path` (default
 * `scribe`), with the middleware of `scribe.middleware` (default `['api']`), the log tables, and
 * the middleware alias `scribe.command` for the host's own write routes.
 */
final class ScribeServiceProvider extends ServiceProvider
{
    public const VERSION = '2.0.0';

    public function register(): void
    {
        $this->app->singleton(Journal::class);
        $this->app->singleton(Scribe::class);
    }

    public function boot(Router $router): void
    {
        $this->loadMigrationsFrom(__DIR__.'/../database/migrations');
        $router->aliasMiddleware('scribe.command', WriteCommand::class);
        if ($this->app->runningInConsole()) {
            $this->commands([ReindexCommand::class]);
        }

        Route::prefix(config('scribe.path', 'scribe'))
            ->middleware(config('scribe.middleware', ['api']))
            ->name('scribe.')
            ->group(function () {
                Route::get('commands', [CommandController::class, 'index'])->name('commands.index');
                Route::get('commands/{id}/options', [CommandController::class, 'options'])->name('commands.options');
                Route::post('command-runs', [RunController::class, 'store'])->name('command-runs.store');
                Route::get('command-runs/{id}', [RunController::class, 'show'])->name('command-runs.show');
                Route::get('history-entries', [HistoryController::class, 'index'])->name('history-entries.index');
                Route::post('undos', [HistoryController::class, 'undo'])->name('undos.store');
                Route::post('redos', [HistoryController::class, 'redo'])->name('redos.store');
                Route::post('search-results', [SearchController::class, 'store'])->name('search-results.store');
                Route::post('search-tokens', [TokenController::class, 'store'])->name('search-tokens.store');
            });
    }
}
