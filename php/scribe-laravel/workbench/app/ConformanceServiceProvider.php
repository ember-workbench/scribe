<?php

declare(strict_types=1);

namespace Workbench\App;

use Illuminate\Contracts\Http\Kernel;
use Illuminate\Database\Eloquent\Relations\Relation;
use Illuminate\Support\Facades\Gate;
use Illuminate\Support\Facades\Route;
use Illuminate\Support\ServiceProvider;
use Scribe\Laravel\Facades\Scribe;
use Scribe\Laravel\Search\SearchIndex;
use Scribe\Laravel\Tokens;
use Workbench\App\Commands\CreateNote;
use Workbench\App\Commands\DeleteNote;
use Workbench\App\Commands\ExportNotes;
use Workbench\App\Commands\NavHome;
use Workbench\App\Commands\NoAnswer;
use Workbench\App\Commands\OpenNote;
use Workbench\App\Commands\PurgeNotes;
use Workbench\App\Commands\RenameNote;

/** The conformance app of docs/protocol.md. Only the workbench loads it. */
final class ConformanceServiceProvider extends ServiceProvider
{
    public function register(): void
    {
        config(['queue.default' => 'database', 'queue.failed.driver' => 'null']);
    }

    public function boot(): void
    {
        $this->loadMigrationsFrom(__DIR__.'/../database/migrations');
        Relation::morphMap(['note' => Note::class]);
        Gate::define('admin-purge', fn ($user) => $user?->getAuthIdentifier() === 'ada');
        Gate::define('note-delete', fn ($user, $command, array $context) => $user->getAuthIdentifier() === 'bob' && ($context['note'] ?? null) === '1' ? null : true);
        Gate::define('policy-none', fn ($user) => null);

        Scribe::commands([NavHome::class, CreateNote::class, RenameNote::class, DeleteNote::class, OpenNote::class, ExportNotes::class, PurgeNotes::class, NoAnswer::class]);
        // For Bob, the answer for the scope `text:1` is a text.
        Scribe::readsAllHistory(fn ($user, string $scope) => match (true) {
            $user?->getAuthIdentifier() === 'ada', $scope === 'team:1' => true,
            $scope === 'text:1' => 'yes',
            default => false,
        });
        Scribe::tokens(new Tokens(
            keys: [
                'typesense' => 'conformance-typesense-key',
                'meilisearch' => ['key' => 'conformance-meili-key', 'uid' => '00000000-0000-4000-8000-000000000001'],
                'algolia' => 'conformance-algolia-key',
            ],
            indexes: ['books'],
            filter: fn ($user) => ['owner' => $user->getAuthIdentifier()],
            // The closure policy hook of ADR 0012: Bob gets no token for Algolia (`false`) and for Meilisearch (nothing).
            allowed: fn ($user, string $provider) => match ([$user->getAuthIdentifier(), $provider]) {
                ['bob', 'algolia'] => false,
                ['bob', 'meilisearch'] => null,
                default => true,
            },
        ));

        // The books index of docs/protocol.md. Its table is only on Postgres (ConformanceApp::loadBooks).
        $schema = ConformanceApp::books()['schema'];
        Scribe::searchIndex('books', new SearchIndex(
            table: 'books', searchable: $schema['searchable'], facets: $schema['facets'], sortable: $schema['sortable'],
            strategy: 'hybrid', vector: $schema['vector'],
            // For Bob, the hook gives nothing.
            allowed: fn ($user) => $user->getAuthIdentifier() === 'bob' ? null : true,
        ));

        $this->app->make(Kernel::class)->pushMiddleware(TestRoutes::class);
        Route::post('scribe/test/reset', function () {
            ConformanceApp::reset();

            return response()->noContent();
        })->middleware('api');
    }
}
