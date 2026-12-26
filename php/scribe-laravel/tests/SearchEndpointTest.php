<?php

declare(strict_types=1);

// The checks of `POST /search-results` that come before the SQL. They run on SQLite.

use Illuminate\Support\Facades\Gate;
use Scribe\Laravel\Facades\Scribe;
use Scribe\Laravel\Search\SearchIndex;

/** @param  list<array{0: string, 1: array}>  $searches */
function search(array $searches, string $user = 'ada')
{
    $data = array_map(fn (array $s) => ['type' => 'searches', 'attributes' => ['index' => $s[0], 'query' => $s[1]]], $searches);

    return test()->postJson('/scribe/search-results', ['data' => $data], api(['X-Test-User' => $user]));
}

it('refuses an index that does not exist, and points at it', function () {
    search([['books', ['q' => 'Dune']], ['no-such-index', ['q' => 'Dune']]])
        ->assertStatus(404)
        ->assertHeader('Content-Type', 'application/vnd.api+json')
        ->assertJsonPath('errors.0.code', 'not-found')
        ->assertJsonPath('errors.0.source.pointer', '/data/1/attributes/index');
});

it('refuses a field that the index does not have', function (array $query, string $pointer) {
    search([['books', ['q' => '', ...$query]]])
        ->assertStatus(422)
        ->assertJsonPath('errors.0.code', 'invalid-arguments')
        ->assertJsonPath('errors.0.source.pointer', "/data/0/attributes/query/{$pointer}");
})->with([
    'a filter' => [['filter' => ['field' => 'colour', 'op' => 'eq', 'value' => 'red']], 'filter/field'],
    'a nested filter' => [['filter' => ['and' => [['not' => ['field' => 'colour', 'op' => 'eq', 'value' => 'red']]]]], 'filter/and/0/not/field'],
    'a sort' => [['sort' => [['field' => 'colour', 'direction' => 'asc']]], 'sort/0'],
    'a sort on a facet' => [['sort' => [['field' => 'genre', 'direction' => 'asc']]], 'sort/0'],
    'a facet' => [['facets' => ['colour']], 'facets/0'],
    'a highlight' => [['highlight' => ['genre']], 'highlight/0'],
    'a field' => [['fields' => ['year']], 'fields/0'],
]);

it('refuses a bad query, operator or page', function (array $query, string $pointer) {
    search([['books', $query]])
        ->assertStatus(422)
        ->assertJsonPath('errors.0.code', 'invalid-arguments')
        ->assertJsonPath('errors.0.source.pointer', "/data/0/attributes/query{$pointer}");
})->with([
    'no q' => [['filter' => null], '/q'],
    'an operator' => [['q' => '', 'filter' => ['field' => 'genre', 'op' => 'like', 'value' => 'x']], '/filter/op'],
    'in without a list' => [['q' => '', 'filter' => ['field' => 'genre', 'op' => 'in', 'value' => 'x']], '/filter/value'],
    'eq with a list' => [['q' => '', 'filter' => ['field' => 'genre', 'op' => 'eq', 'value' => ['x']]], '/filter/value'],
    'eq with an object' => [['q' => '', 'filter' => ['field' => 'genre', 'op' => 'eq', 'value' => ['a' => 1]]], '/filter/value'],
    'in with a nested list' => [['q' => '', 'filter' => ['field' => 'genre', 'op' => 'in', 'value' => [['x']]]], '/filter/value'],
    'a value with a null character' => [['q' => '', 'filter' => ['field' => 'genre', 'op' => 'eq', 'value' => "x\0"]], '/filter/value'],
    'a list with a null character' => [['q' => '', 'filter' => ['field' => 'genre', 'op' => 'in', 'value' => ['x', "x\0"]]], '/filter/value'],
    'an and that is no list' => [['q' => '', 'filter' => ['and' => 'x', 'field' => 'genre', 'op' => 'eq', 'value' => 'x']], '/filter/and'],
    'an or that is no list' => [['q' => '', 'filter' => ['or' => ['field' => 'genre']]], '/filter/or'],
    'page 0' => [['q' => '', 'page' => 0], '/page'],
    'perPage 251' => [['q' => '', 'perPage' => 251], '/perPage'],
]);

it('refuses a body with no searches', function () {
    test()->postJson('/scribe/search-results', ['data' => []], api())
        ->assertStatus(422)
        ->assertJsonPath('errors.0.source.pointer', '/data');
});

it('answers 422 unsupported for a query that the strategy cannot run', function () {
    Scribe::searchIndex('titles', new SearchIndex(table: 'books', searchable: ['title']));

    search([['titles', ['q' => '', 'semantic' => ['vector' => [1, 0]]]]])
        ->assertStatus(422)
        ->assertJsonPath('errors.0.code', 'unsupported');
});

it('refuses a user that the closure policy of an index refuses', function () {
    Scribe::searchIndex('private', new SearchIndex(table: 'books', searchable: ['title'], allowed: fn ($user) => $user->getAuthIdentifier() === 'ada'));

    search([['private', ['q' => 'x']]], 'bob')->assertStatus(403)->assertJsonPath('errors.0.code', 'forbidden');
});

it('refuses a user that the Gate ability of an index refuses', function () {
    Gate::define('search-staff', fn ($user, string $index) => $index === 'staff' && $user->getAuthIdentifier() === 'ada');
    Scribe::searchIndex('staff', new SearchIndex(table: 'books', searchable: ['title'], ability: 'search-staff'));

    search([['staff', ['q' => 'x']]], 'bob')->assertStatus(403)->assertJsonPath('errors.0.code', 'forbidden');
});

it('joins the policy filter of a user to the query filter with and', function () {
    $index = new SearchIndex(table: 'books', searchable: ['title'], facets: ['owner'], filter: fn ($user) => ['field' => 'owner', 'op' => 'eq', 'value' => $user]);
    $mine = ['field' => 'owner', 'op' => 'eq', 'value' => 'ada'];

    expect($index->scope('ada', null))->toBe($mine);
    expect($index->scope('ada', ['field' => 'title', 'op' => 'eq', 'value' => 'x']))->toBe(['and' => [$mine, ['field' => 'title', 'op' => 'eq', 'value' => 'x']]]);
    expect((new SearchIndex(table: 'books', searchable: ['title']))->scope('ada', null))->toBeNull();
});
