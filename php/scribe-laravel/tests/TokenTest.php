<?php

declare(strict_types=1);

// The same checks as the token cases of @scribe-ts/conformance (`search-endpoint.ts`).

use Illuminate\Support\Str;
use Scribe\Laravel\Facades\Scribe;
use Scribe\Laravel\Tokens;

/** A policy value that is an enum with a text. */
enum Team: string
{
    case North = 'north side';
    case Quoted = 'a`b';
}

/** A policy value that is an enum with a number. */
enum Level: int
{
    case Two = 2;
}

/** The policy filter of a Typesense key with one term. */
function policyText(mixed $value): string
{
    return Tokens::engineFilter('typesense', ['team' => $value]);
}

function mint(string $provider, string $index = 'books', string $user = 'ada')
{
    return test()->postJson('/scribe/search-tokens', ['data' => ['type' => 'search-tokens', 'attributes' => ['provider' => $provider, 'index' => $index]]], api(['X-Test-User' => $user]));
}

function minted(string $provider, string $user = 'ada'): string
{
    $response = mint($provider, 'books', $user)->assertStatus(201)->assertJsonPath('data.type', 'search-tokens')->assertJsonPath('data.id', "{$provider}:books:{$user}");
    expect(strtotime($response->json('data.attributes.expiresAt')))->toBeGreaterThan(time());

    return $response->json('data.attributes.token');
}

it('mints a Typesense scoped key with the policy filter', function () {
    $decoded = base64_decode(minted('typesense'));
    $json = substr($decoded, 48);

    expect(substr($decoded, 44, 4))->toBe('conf');
    expect(substr($decoded, 0, 44))->toBe(base64_encode(hash_hmac('sha256', $json, 'conformance-typesense-key', true)));
    expect(json_decode($json, true)['filter_by'])->toBe('owner:=`ada`');
    expect(json_decode($json, true)['expires_at'])->toBeGreaterThan(time());
});

it('mints a Meilisearch tenant token with the policy filter', function () {
    [$header, $payload, $signature] = explode('.', minted('meilisearch'));
    $decode = fn (string $part) => json_decode(base64_decode(strtr($part, '-_', '+/')), true);

    expect($decode($header)['alg'])->toBe('HS256');
    expect($signature)->toBe(rtrim(strtr(base64_encode(hash_hmac('sha256', "{$header}.{$payload}", 'conformance-meili-key', true)), '+/', '-_'), '='));
    expect($decode($payload))->toMatchArray(['apiKeyUid' => '00000000-0000-4000-8000-000000000001', 'searchRules' => ['books' => ['filter' => 'owner = "ada"']]]);
});

it('mints an Algolia secured key with the policy filter', function () {
    $decoded = base64_decode(minted('algolia'));
    $query = substr($decoded, 64);
    parse_str($query, $params);

    expect(substr($decoded, 0, 64))->toBe(hash_hmac('sha256', $query, 'conformance-algolia-key'));
    expect($params)->toMatchArray(['filters' => 'owner:"ada"', 'restrictIndices' => 'books']);
    expect((int) $params['validUntil'])->toBeGreaterThan(time());
});

it('puts the filter of each user in the token of that user', function () {
    $json = json_decode(substr(base64_decode(minted('typesense', 'bob')), 48), true);

    expect($json['filter_by'])->toBe('owner:=`bob`');
});

it('refuses a token that the closure policy refuses', function () {
    mint('algolia', 'books', 'bob')->assertStatus(403)->assertJsonPath('errors.0.code', 'forbidden');
});

it('refuses a provider or an index that the host did not configure', function () {
    mint('pinecone')->assertStatus(404)->assertJsonPath('errors.0.code', 'not-found');
    mint('typesense', 'no-such-index')->assertStatus(404)->assertJsonPath('errors.0.code', 'not-found');
});

it('writes the policy filter in the syntax of each engine', function () {
    $terms = ['owner' => 'ada', 'level' => 2, 'open' => true];

    expect(Tokens::engineFilter('typesense', $terms))->toBe('owner:=`ada` && level:=2 && open:=true');
    expect(Tokens::engineFilter('meilisearch', $terms))->toBe('owner = "ada" AND level = 2 AND open = true');
    expect(Tokens::engineFilter('algolia', $terms))->toBe('owner:"ada" AND level:2 AND open:true');
});

// As in the other servers, only a number and a boolean are not a text.
it('writes each policy value for Typesense as the other servers do', function (mixed $value, string $text) {
    expect(policyText($value))->toBe("team:={$text}");
})->with([
    'a text' => ['ada', '`ada`'],
    'a text with digits' => ['2', '`2`'],
    'a number' => [2, '2'],
    'a decimal number' => [1.5, '1.5'],
    'true' => [true, 'true'],
    'false' => [false, 'false'],
    'null' => [null, '`null`'],
    'a list' => [['a', 'b'], '`["a","b"]`'],
    'a map' => [['a' => 'b'], '`{"a":"b"}`'],
    'an object with a text' => [Str::of('a b'), '`a b`'],
    'an enum with a text' => [Team::North, '`north side`'],
    'an enum with a number' => [Level::Two, '2'],
]);

it('refuses a policy value that has no safe text for Typesense', function (mixed $value) {
    expect(fn () => policyText($value))->toThrow(InvalidArgumentException::class, 'A policy filter for Typesense');
})->with([
    'a text' => ['a`b'],
    'a list' => [['a`b']],
    'an object with a text' => [Str::of('a`b')],
    'an enum with a text' => [Team::Quoted],
]);

it('refuses a policy value that is no JSON value', function () {
    expect(fn () => policyText(NAN))->toThrow(JsonException::class);
});

it('keeps the policy text of the other engines', function () {
    expect(Tokens::engineFilter('meilisearch', ['team' => 'a`b']))->toBe('team = "a`b"');
    expect(Tokens::engineFilter('algolia', ['team' => 'a`b']))->toBe('team:"a`b"');
});

it('gives no token when the policy filter refuses the value', function () {
    $response = mint('typesense', 'books', 'a`b')->assertStatus(500);

    expect($response->json('data'))->toBeNull();
    mint('meilisearch', 'books', 'a`b')->assertStatus(201);
});

it('answers 404 when the host has no tokens, or no key for the provider', function () {
    $keys = ['typesense' => 'key', 'algolia' => null, 'solr' => 'key'];
    Scribe::tokens(new Tokens(keys: $keys, indexes: ['books'], filter: fn ($user) => []));

    mint('algolia')->assertStatus(404)->assertJsonPath('errors.0.code', 'not-found');
    mint('solr')->assertStatus(404)->assertJsonPath('errors.0.code', 'not-found');
});
