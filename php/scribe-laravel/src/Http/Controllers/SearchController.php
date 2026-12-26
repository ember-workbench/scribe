<?php

declare(strict_types=1);

namespace Scribe\Laravel\Http\Controllers;

use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Scribe\Laravel\Http\JsonApi;
use Scribe\Laravel\Scribe;
use Scribe\Laravel\ScribeException;
use Scribe\Laravel\Search\PostgresSearch;
use Scribe\Laravel\Search\SearchIndex;

/** `POST /search-results`: one result for each search of the body, in order (docs/protocol.md). */
final class SearchController
{
    private const OPS = ['eq', 'neq', 'in', 'nin', 'lt', 'lte', 'gt', 'gte'];

    public function __construct(private readonly Scribe $scribe) {}

    public function store(Request $request): JsonResponse
    {
        // Not `$request->input()`: the global middleware of Laravel changes `q: ""` to null.
        $items = json_decode($request->getContent(), true)['data'] ?? null;
        if (! is_array($items) || $items === [] || ! array_is_list($items)) {
            throw self::invalid('/data', 'data is a list of searches');
        }
        $user = $this->scribe->user($request);
        // Check each search before the first SQL statement runs.
        $searches = [];
        foreach ($items as $n => $item) {
            $name = $item['attributes']['index'] ?? null;
            $index = is_string($name) ? $this->scribe->searchIndex($name) : null;
            if ($index === null) {
                throw ScribeException::make(404, 'not-found', 'Index '.(is_scalar($name) ? $name : '').' does not exist', ['source' => ['pointer' => "/data/{$n}/attributes/index"]]);
            }
            if (! $index->allows($user, $name)) {
                throw ScribeException::forbidden();
            }
            $query = self::check($index, $item['attributes']['query'] ?? null, "/data/{$n}/attributes/query");
            $query['filter'] = $index->scope($user, $query['filter'] ?? null);
            $searches[] = new PostgresSearch($index, $query);
        }
        $data = [];
        foreach ($searches as $n => $search) {
            $data[] = ['type' => 'search-results', 'id' => (string) $n, 'attributes' => $search->run()];
        }

        return JsonApi::response(200, ['data' => $data]);
    }

    /** Checks a query against the fields of the index (the `checkQuery` of the Node server). */
    private static function check(SearchIndex $index, mixed $query, string $pointer): array
    {
        if (! is_array($query) || ($query !== [] && array_is_list($query))) {
            throw self::invalid($pointer, 'query is an object');
        }
        if (! is_string($query['q'] ?? null)) {
            throw self::invalid("{$pointer}/q", 'q is a string');
        }
        $names = function (mixed $names, array $allowed, string $at) {
            if ($names === null || $names === false) {
                return;
            }
            if (! is_array($names) || ! array_is_list($names)) {
                throw self::invalid($at, 'a list of field names');
            }
            foreach ($names as $i => $name) {
                if (! in_array($name, $allowed, true)) {
                    throw self::invalid("{$at}/{$i}", 'the index has no field '.(is_scalar($name) ? $name : ''));
                }
            }
        };
        $names($query['facets'] ?? null, $index->facets, "{$pointer}/facets");
        $names($query['fields'] ?? null, $index->searchable, "{$pointer}/fields");
        $names($query['highlight'] ?? null, $index->searchable, "{$pointer}/highlight");
        $sort = $query['sort'] ?? [];
        if (! is_array($sort) || ! array_is_list($sort)) {
            throw self::invalid("{$pointer}/sort", 'a list of sort fields');
        }
        foreach ($sort as $i => $s) {
            if (! in_array($s['field'] ?? null, ['id', ...$index->sortable], true) || ! in_array($s['direction'] ?? null, ['asc', 'desc'], true)) {
                throw self::invalid("{$pointer}/sort/{$i}", 'the index cannot sort by '.(is_scalar($s['field'] ?? null) ? $s['field'] : ''));
            }
        }
        foreach (['page' => PHP_INT_MAX, 'perPage' => 250] as $name => $max) {
            $n = $query[$name] ?? 1;
            if (! is_int($n) || $n < 1 || $n > $max) {
                throw self::invalid("{$pointer}/{$name}", "{$name} is a positive integer");
            }
        }
        $vector = $query['semantic']['vector'] ?? null;
        if ($vector !== null && (! is_array($vector) || $vector === [] || array_filter($vector, fn ($v) => ! is_int($v) && ! is_float($v)) !== [])) {
            throw self::invalid("{$pointer}/semantic/vector", 'the vector is a list of numbers');
        }
        $ratio = $query['semantic']['ratio'] ?? 0.5;
        if (! is_int($ratio) && ! is_float($ratio) || $ratio < 0 || $ratio > 1) {
            throw self::invalid("{$pointer}/semantic/ratio", 'the ratio is a number from 0 to 1');
        }
        if (isset($query['filter'])) {
            self::checkFilter($query['filter'], $index->fields(), "{$pointer}/filter");
        }

        return $query;
    }

    private static function checkFilter(mixed $filter, array $fields, string $pointer): void
    {
        if (! is_array($filter)) {
            throw self::invalid($pointer, 'a filter');
        }
        foreach (['and', 'or'] as $key) {
            if (array_key_exists($key, $filter)) {
                if (! is_array($filter[$key]) || ! array_is_list($filter[$key])) {
                    throw self::invalid("{$pointer}/{$key}", 'a list of filters');
                }
                foreach ($filter[$key] as $i => $f) {
                    self::checkFilter($f, $fields, "{$pointer}/{$key}/{$i}");
                }

                return;
            }
        }
        if (array_key_exists('not', $filter)) {
            self::checkFilter($filter['not'], $fields, "{$pointer}/not");

            return;
        }
        if (! in_array($filter['field'] ?? null, $fields, true)) {
            throw self::invalid("{$pointer}/field", 'the index has no field '.(is_scalar($filter['field'] ?? null) ? $filter['field'] : ''));
        }
        $op = $filter['op'] ?? null;
        if (! in_array($op, self::OPS, true)) {
            throw self::invalid("{$pointer}/op", 'no operator '.(is_scalar($op) ? $op : ''));
        }
        $value = $filter['value'] ?? null;
        $list = in_array($op, ['in', 'nin'], true);
        if ($list !== (is_array($value) && array_is_list($value)) || ($list ? array_filter($value, fn ($v) => ! self::isValue($v)) !== [] : ! self::isValue($value) && $value !== null)) {
            throw self::invalid("{$pointer}/value", $list ? 'a list of values' : 'one value');
        }
    }

    /** Postgres takes no object, no nested list and no null character as a value. */
    private static function isValue(mixed $value): bool
    {
        return is_string($value) ? ! str_contains($value, "\0") : is_scalar($value);
    }

    private static function invalid(string $pointer, string $detail): ScribeException
    {
        return ScribeException::make(422, 'invalid-arguments', 'Invalid query', ['detail' => $detail, 'source' => ['pointer' => $pointer]]);
    }
}
