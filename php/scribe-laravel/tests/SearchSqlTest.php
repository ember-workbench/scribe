<?php

declare(strict_types=1);

// The SQL builder of the search endpoint. These tests need no Postgres: they check the SQL text
// and the bindings.

use Scribe\Laravel\ScribeException;
use Scribe\Laravel\Search\PostgresSearch;
use Scribe\Laravel\Search\SearchIndex;

function booksIndex(string $strategy = 'hybrid'): SearchIndex
{
    return new SearchIndex(
        table: 'books',
        searchable: ['title', 'author'],
        facets: ['genre', 'author'],
        sortable: ['year', 'pages'],
        strategy: $strategy,
        vector: $strategy === 'fts' ? null : 'embedding',
    );
}

function sqlError(Closure $build): ScribeException
{
    try {
        $build();
    } catch (ScribeException $caught) {
        return $caught;
    }
    throw new RuntimeException('The builder did not throw.');
}

it('turns a filter tree into SQL with one binding for each value', function () {
    [$sql, $bindings] = (new PostgresSearch(booksIndex(), ['q' => '', 'filter' => ['and' => [
        ['field' => 'genre', 'op' => 'in', 'value' => ['fantasy', 'mystery']],
        ['or' => [['field' => 'year', 'op' => 'gte', 'value' => 1900], ['field' => 'pages', 'op' => 'lt', 'value' => 300]]],
        ['not' => ['field' => 'author', 'op' => 'eq', 'value' => 'Charles Dickens']],
    ]]]))->hits();

    expect($sql)->toContain('WHERE (t."genre" IN (:p1, :p2) AND (t."year" >= :p3 OR t."pages" < :p4) AND (NOT t."author" = :p5))');
    expect($bindings)->toMatchArray(['p1' => 'fantasy', 'p2' => 'mystery', 'p3' => 1900, 'p4' => 300, 'p5' => 'Charles Dickens']);
});

it('gives SQL for each operator, and for empty lists', function () {
    $where = fn (array $filter) => (new PostgresSearch(booksIndex(), ['q' => '', 'filter' => $filter]))->hits()[0];

    expect($where(['field' => 'genre', 'op' => 'neq', 'value' => 'x']))->toContain('t."genre" IS DISTINCT FROM :p1');
    expect($where(['field' => 'genre', 'op' => 'nin', 'value' => ['x']]))->toContain('NOT (t."genre" IN (:p1))');
    expect($where(['field' => 'year', 'op' => 'lte', 'value' => 1]))->toContain('t."year" <= :p1');
    expect($where(['field' => 'year', 'op' => 'gt', 'value' => 1]))->toContain('t."year" > :p1');
    expect($where(['field' => 'genre', 'op' => 'in', 'value' => []]))->toContain('WHERE false');
    expect($where(['field' => 'genre', 'op' => 'nin', 'value' => []]))->toContain('WHERE true');
    expect($where(['and' => []]))->toContain('WHERE (true)');
    expect($where(['or' => []]))->toContain('WHERE (false)');
});

it('matches nothing for an empty or, and each document for an empty and, also in a group', function (array $filter, string $sql) {
    expect((new PostgresSearch(booksIndex(), ['q' => '', 'filter' => $filter]))->hits()[0])->toContain("WHERE {$sql}");
})->with([
    'a not of an empty or' => [['not' => ['or' => []]], '(NOT (false))'],
    'a not of an empty and' => [['not' => ['and' => []]], '(NOT (true))'],
    'a not of an empty in' => [['not' => ['field' => 'genre', 'op' => 'in', 'value' => []]], '(NOT false)'],
    'an or of two empty ors' => [['or' => [['or' => []], ['or' => []]]], '((false) OR (false))'],
    'an and with an empty or' => [['and' => [['field' => 'genre', 'op' => 'eq', 'value' => 'x'], ['or' => []]]], '(t."genre" = :p1 AND (false))'],
]);

it('binds a boolean as a Postgres boolean literal', function () {
    [, $bindings] = (new PostgresSearch(booksIndex(), ['q' => '', 'filter' => ['field' => 'genre', 'op' => 'eq', 'value' => false]]))->hits();

    expect($bindings['p1'])->toBe('false');
});

it('refuses a value with a null character, also in the policy filter of an index', function () {
    $error = sqlError(fn () => (new PostgresSearch(booksIndex(), ['q' => '', 'filter' => ['field' => 'genre', 'op' => 'eq', 'value' => "x\0"]]))->hits());

    expect($error->status)->toBe(422);
    expect($error->errors[0]['code'])->toBe('invalid-arguments');
});

it('refuses a filter on a field that the index does not have', function () {
    $error = sqlError(fn () => (new PostgresSearch(booksIndex(), ['q' => '', 'filter' => ['field' => 'colour', 'op' => 'eq', 'value' => 'red']]))->hits());

    expect($error->status)->toBe(422);
    expect($error->errors[0]['code'])->toBe('invalid-arguments');
});

it('sorts by the sort fields, then by id', function () {
    [$sql] = (new PostgresSearch(booksIndex(), ['q' => '', 'sort' => [['field' => 'pages', 'direction' => 'desc'], ['field' => 'year', 'direction' => 'asc']]]))->hits();

    expect($sql)->toContain('ORDER BY t."pages" DESC, t."year" ASC, t.id');
});

it('orders by the score for words, and by id for an empty query', function () {
    expect((new PostgresSearch(booksIndex('fts'), ['q' => 'dune']))->hits()[0])->toMatch('/ORDER BY \(ts_rank_cd\(.*\) DESC, t\.id/s');
    expect((new PostgresSearch(booksIndex('fts'), ['q' => '']))->hits()[0])->toContain('ORDER BY t.id');
});

it('gives the page with LIMIT and OFFSET', function () {
    [$sql, $bindings] = (new PostgresSearch(booksIndex(), ['q' => '', 'page' => 3, 'perPage' => 5]))->hits();

    expect($sql)->toMatch('/LIMIT :(p\d+) OFFSET :(p\d+)$/');
    preg_match('/LIMIT :(p\d+) OFFSET :(p\d+)$/', $sql, $names);
    expect([$bindings[$names[1]], $bindings[$names[2]]])->toBe([5, 10]);
});

it('uses the defaults page 1 and 20 hits', function () {
    [$sql, $bindings] = (new PostgresSearch(booksIndex(), ['q' => '']))->hits();
    preg_match('/LIMIT :(p\d+) OFFSET :(p\d+)$/', $sql, $names);

    expect([$bindings[$names[1]], $bindings[$names[2]]])->toBe([20, 0]);
});

it('matches each word, the last one as a prefix, with a typo match for long words', function () {
    [$sql, $bindings] = (new PostgresSearch(booksIndex('fts'), ['q' => 'The Hobbit']))->hits();

    expect($bindings)->toContain('the', 'hobbit:*', 'hobbit');
    expect($sql)->toContain('word_similarity(');
    expect($sql)->toContain('>= 0.6');
    expect((new PostgresSearch(booksIndex('fts'), ['q' => 'The Hobbit', 'typo' => false]))->hits()[0])->not->toContain('>= 0.6');
});

it('counts the matched set and groups each facet', function () {
    $search = new PostgresSearch(booksIndex('fts'), ['q' => 'dune', 'filter' => ['field' => 'year', 'op' => 'lt', 'value' => 1900]]);

    expect($search->count()[0])->toStartWith('SELECT count(*) AS n FROM "books" t WHERE t."year" < :p1 AND');
    expect($search->facet('genre')[0])->toContain('GROUP BY 1 ORDER BY 2 DESC, 1');
});

it('mixes the keyword list and the vector list with reciprocal rank fusion', function () {
    [$sql, $bindings] = (new PostgresSearch(booksIndex('hybrid'), ['q' => 'dune', 'semantic' => ['vector' => [0.5, 0.5], 'ratio' => 0.25]]))->hits();

    expect($sql)->toContain('WITH kw AS');
    expect($sql)->toContain('count(*) OVER () AS total');
    expect($bindings)->toContain('[0.5,0.5]', 0.75, 0.25);
});

it('refuses a query that the strategy cannot run', function () {
    $vector = ['q' => '', 'semantic' => ['vector' => [1, 0]]];

    expect(sqlError(fn () => new PostgresSearch(booksIndex('fts'), $vector))->errors[0]['code'])->toBe('unsupported');
    expect(sqlError(fn () => new PostgresSearch(booksIndex('vector'), ['q' => 'dune']))->errors[0]['code'])->toBe('unsupported');
    expect(sqlError(fn () => new PostgresSearch(booksIndex('vector'), [...$vector, 'q' => 'dune']))->status)->toBe(422);
});

it('leaves the vector out of the document', function () {
    expect((new PostgresSearch(booksIndex(), ['q' => '']))->hits()[0])->toContain("to_jsonb(t) - 'embedding' AS doc");
});

it('refuses an index config with a name that is not a plain identifier', function () {
    expect(fn () => new SearchIndex(table: 'books; drop', searchable: ['title']))->toThrow(InvalidArgumentException::class);
    expect(fn () => new SearchIndex(table: 'books', searchable: ['title'], language: "english'"))->toThrow(InvalidArgumentException::class);
    expect(fn () => new SearchIndex(table: 'books', searchable: ['title'], strategy: 'bm25-paradedb'))->toThrow(InvalidArgumentException::class);
});
