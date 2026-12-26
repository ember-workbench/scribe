<?php

declare(strict_types=1);

namespace Scribe\Laravel\Search;

use Scribe\Laravel\ScribeException;

/** Collects the bindings of one statement. `p($value)` gives a new named placeholder. */
final class Params
{
    /** @var array<string, mixed> */
    public array $values = [];

    public function p(mixed $value): string
    {
        if (is_string($value) && str_contains($value, "\0")) {
            throw ScribeException::make(422, 'invalid-arguments', 'Postgres takes no value with a null character');
        }
        $name = 'p'.(count($this->values) + 1);
        // PDO sends false as an empty string, and Postgres refuses that as a boolean.
        $this->values[$name] = is_bool($value) ? ($value ? 'true' : 'false') : $value;

        return ":{$name}";
    }
}
