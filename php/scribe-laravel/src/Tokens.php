<?php

declare(strict_types=1);

// Scoped search keys (ADR 0002, docs/protocol.md). The fake server of @scribe-ts/test-support
// (`fake-command-server/tokens.ts`) is the reference.
//
// - Typesense: https://typesense.org/docs/latest/api/api-keys.html#generate-scoped-search-key
// - Meilisearch: https://www.meilisearch.com/docs/learn/security/generate_tenant_token_scratch
// - Algolia: https://www.algolia.com/doc/libraries/sdk/methods/search/generate-secured-api-key

namespace Scribe\Laravel;

use BackedEnum;
use Closure;
use InvalidArgumentException;
use Stringable;

/** The token minting of `POST /search-tokens`: the keys, the indexes and the policy hooks. */
final class Tokens
{
    public const PROVIDERS = ['typesense', 'meilisearch', 'algolia'];

    private const JSON = JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR;

    /**
     * @param  array{typesense?: string, meilisearch?: array{key: string, uid: string}, algolia?: string}  $keys  The search key of each provider.
     * @param  list<string>  $indexes  The indexes that a token can be for.
     * @param  Closure(mixed): array<string, string|int|float|bool>  $filter  The policy filter of a user: field => value, joined with and.
     * @param  (Closure(mixed, string, string): bool)|null  $allowed  The policy hook of a user, a provider and an index.
     * @param  int  $ttl  The life of a token, in seconds.
     */
    public function __construct(
        public readonly array $keys,
        public readonly array $indexes,
        public readonly Closure $filter,
        public readonly ?Closure $allowed = null,
        public readonly int $ttl = 3600,
    ) {}

    public function configured(string $provider): bool
    {
        return in_array($provider, self::PROVIDERS, true) && isset($this->keys[$provider]);
    }

    /** Mints a scoped key for one user and one index. The caller checks the provider, index and policy. */
    public function mint(string $provider, string $index, mixed $user, int $expiresAt): string
    {
        $filter = self::engineFilter($provider, ($this->filter)($user));
        if ($provider === 'typesense') {
            $key = $this->keys['typesense'];
            $json = json_encode(['filter_by' => $filter, 'expires_at' => $expiresAt], self::JSON);
            $digest = base64_encode(hash_hmac('sha256', $json, $key, true));

            return base64_encode($digest.substr($key, 0, 4).$json);
        }
        if ($provider === 'meilisearch') {
            ['key' => $key, 'uid' => $uid] = $this->keys['meilisearch'];
            $header = self::base64Url(json_encode(['alg' => 'HS256', 'typ' => 'JWT'], self::JSON));
            $payload = self::base64Url(json_encode(['searchRules' => [$index => ['filter' => $filter]], 'apiKeyUid' => $uid, 'exp' => $expiresAt], self::JSON));

            return "{$header}.{$payload}.".self::base64Url(hash_hmac('sha256', "{$header}.{$payload}", $key, true));
        }
        $query = http_build_query(['filters' => $filter, 'validUntil' => (string) $expiresAt, 'restrictIndices' => $index]);

        return base64_encode(hash_hmac('sha256', $query, $this->keys['algolia']).$query);
    }

    /**
     * The policy filter in the filter syntax of each engine.
     *
     * @param  array<string, string|int|float|bool>  $terms
     */
    public static function engineFilter(string $provider, array $terms): string
    {
        $parts = [];
        foreach ($terms as $field => $value) {
            $parts[] = match ($provider) {
                'typesense' => "{$field}:=".self::typesenseValue($value),
                'meilisearch' => "{$field} = ".json_encode($value, self::JSON),
                default => "{$field}:".json_encode($value, self::JSON),
            };
        }

        return implode(match ($provider) {
            'typesense' => ' && ',
            default => ' AND ',
        }, $parts);
    }

    /** Typesense quotes a text with backticks. Each value but a number and a boolean is a text. */
    private static function typesenseValue(mixed $value): string
    {
        $value = $value instanceof BackedEnum ? $value->value : $value;
        $text = is_string($value) || $value instanceof Stringable ? (string) $value : json_encode($value, self::JSON);
        if (is_int($value) || is_float($value) || is_bool($value)) {
            return $text;
        }
        if (str_contains($text, '`')) {
            throw new InvalidArgumentException('A policy filter for Typesense cannot have a backtick.');
        }

        return "`{$text}`";
    }

    private static function base64Url(string $bytes): string
    {
        return rtrim(strtr(base64_encode($bytes), '+/', '-_'), '=');
    }
}
