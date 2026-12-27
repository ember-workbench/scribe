<?php

declare(strict_types=1);

namespace Scribe\Laravel\Http\Controllers;

use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Scribe\Laravel\History;
use Scribe\Laravel\Http\JsonApi;
use Scribe\Laravel\Models\LoggedCommand;
use Scribe\Laravel\Scribe;
use Scribe\Laravel\ScribeException;

/** `GET /history-entries`, `POST /undos` and `POST /redos` (ADR 0010). */
final class HistoryController
{
    public function __construct(private readonly History $history, private readonly Scribe $scribe) {}

    public function index(Request $request): JsonResponse
    {
        $query = JsonApi::query($request);
        $scope = $query['filter']['scope'] ?? null;
        if (! is_string($scope) || $scope === '') {
            throw ScribeException::make(422, 'invalid-arguments', 'filter[scope] is required', ['source' => ['parameter' => 'filter[scope]']]);
        }
        $start = JsonApi::cursor($query);
        $size = JsonApi::pageSize($query);
        $reader = $this->scribe->historyReader($this->scribe->user($request));
        [$entries, $more] = $this->history->page($scope, $start, $size, $reader);

        return JsonApi::response(200, ['data' => $entries, 'links' => ['next' => $more ? JsonApi::next($request, $query, $start + $size) : null]]);
    }

    public function undo(Request $request): JsonResponse
    {
        return $this->change($request, true);
    }

    public function redo(Request $request): JsonResponse
    {
        return $this->change($request, false);
    }

    private function change(Request $request, bool $undo): JsonResponse
    {
        $user = $this->scribe->user($request);
        $reader = $this->scribe->historyReader($user);
        // The answer has each log row of the entry, so the user must be able to read all of them.
        $allowed = fn (LoggedCommand $log): bool => $reader->reads($log->actor, $log->scope) && $this->history->allows($user, $log);

        return JsonApi::response(201, ['data' => $this->history->apply($this->entry($request), $undo, $allowed)]);
    }

    private function entry(Request $request): string
    {
        $entry = JsonApi::body($request)->data->attributes->entry ?? null;

        return is_scalar($entry) ? (string) $entry : '';
    }
}
