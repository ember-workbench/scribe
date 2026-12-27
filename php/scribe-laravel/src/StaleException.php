<?php

declare(strict_types=1);

namespace Scribe\Laravel;

use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Scribe\Laravel\Http\JsonApi;
use Scribe\Laravel\Models\LoggedCommand;

/** A record is not at the expected version. Scribe answers 409 `stale` (ADR 0009). */
final class StaleException extends ScribeException
{
    /** The last logged write of the record. It is not in `$errors`: `render()` checks the user first. */
    private ?LoggedCommand $last = null;

    /** The error of a record that is at `$version` now. `$last` is its last logged write. */
    public static function of(?LoggedCommand $last, ?int $version, string $title = 'The record changed'): self
    {
        $stale = self::make(409, 'stale', $title, ['meta' => ['actor' => null, 'seq' => null, 'version' => $version]]);
        $stale->last = $last;

        return $stale;
    }

    /** The answer. It names the last writer only when the user may read that log row (ADR 0019). */
    public function render(?Request $request = null): JsonResponse
    {
        $scribe = app(Scribe::class);
        if ($this->last === null || $request === null || ! $scribe->historyReader($scribe->user($request))->reads($this->last->actor, $this->last->scope)) {
            return parent::render();
        }
        $error = $this->errors[0];
        $error['meta']['actor'] = $this->last->actor === null ? null : ['id' => $this->last->actor];
        $error['meta']['seq'] = $this->last->seq;

        return JsonApi::response($this->status, ['errors' => [$error]]);
    }
}
