<?php

declare(strict_types=1);

use Illuminate\Foundation\Testing\RefreshDatabase;
use Scribe\Laravel\Tests\TestCase;

uses(TestCase::class, RefreshDatabase::class)->in(__DIR__);

/** The headers of a JSON:API request. */
function api(array $headers = []): array
{
    return ['Accept' => 'application/vnd.api+json', 'Content-Type' => 'application/vnd.api+json', ...$headers];
}

/** The body of a run. */
function runBody(string $command, array $arguments = [], ?array $context = null): array
{
    $attributes = ['command' => $command, 'arguments' => (object) $arguments];
    if ($context !== null) {
        $attributes['context'] = $context;
    }

    return ['data' => ['type' => 'command-runs', 'attributes' => $attributes]];
}

/** The history of a scope, as a user reads it. */
function history(string $user = 'ada', string $scope = 'notes:1'): array
{
    return test()->get("/scribe/history-entries?filter[scope]={$scope}", api(['X-Test-User' => $user]))->json('data');
}

/** Undoes or redoes an entry as a user. */
function undo(string $entry, string $route = 'undos', string $user = 'ada')
{
    return test()->postJson("/scribe/{$route}", ['data' => ['type' => $route, 'attributes' => ['entry' => $entry]]], api(['X-Test-User' => $user]));
}
