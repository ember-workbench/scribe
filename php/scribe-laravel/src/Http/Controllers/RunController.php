<?php

declare(strict_types=1);

namespace Scribe\Laravel\Http\Controllers;

use Illuminate\Contracts\Queue\ShouldQueue;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Str;
use Scribe\Laravel\Http\CommandHeaders;
use Scribe\Laravel\Http\JsonApi;
use LogicException;
use Scribe\Laravel\Invocation;
use Scribe\Laravel\Jobs\TracksRun;
use Scribe\Laravel\Journal;
use Scribe\Laravel\Models\CommandRun;
use Scribe\Laravel\Schema;
use Scribe\Laravel\Scribe;
use Scribe\Laravel\ScribeException;
use stdClass;
use Throwable;

/** `POST /command-runs` and `GET /command-runs/{id}` (ADR 0009, ADR 0013). */
final class RunController
{
    public function __construct(private readonly Scribe $scribe, private readonly Journal $journal) {}

    public function store(Request $request): JsonResponse
    {
        $attributes = JsonApi::body($request)->data->attributes ?? null;
        $attributes = is_object($attributes) ? $attributes : new stdClass;
        $id = is_string($attributes->command ?? null) ? $attributes->command : '';
        $command = $this->scribe->command($id) ?? throw ScribeException::notFound("Command {$id}");
        $contextObject = is_object($attributes->context ?? null) ? $attributes->context : new stdClass;
        $context = CommandRun::strings($contextObject);
        $arguments = $attributes->arguments ?? new stdClass;
        $user = $this->scribe->user($request);

        // The order of the checks is the order of docs/protocol.md.
        if (! $this->scribe->allows($user, $command, $context)) {
            throw ScribeException::forbidden();
        }
        $missing = array_filter($command->needs, fn ($key) => ($context[$key] ?? '') === '');
        if ($missing !== []) {
            throw ScribeException::make(422, 'invalid-arguments', 'Missing context', [
                'detail' => 'The command needs '.implode(', ', $missing).'.',
                'source' => ['pointer' => '/data/attributes/context'],
            ]);
        }
        $problems = Schema::check($command->arguments(), $arguments);
        if ($problems !== []) {
            throw new ScribeException(422, array_map(fn ($problem) => JsonApi::error(422, 'invalid-arguments', 'Invalid argument', [
                'detail' => ltrim($problem['pointer'] ?: '/arguments', '/').' '.$problem['detail'],
                'source' => ['pointer' => '/data/attributes/arguments'.$problem['pointer']],
            ]), $problems));
        }
        $headers = CommandHeaders::fromRequest($request);
        $actor = $this->scribe->actorId($user);

        if ($headers->clientId !== null) {
            $first = CommandRun::query()->where('actor', $actor)->where('client_id', $headers->clientId)->first();
            if ($first !== null) {
                return JsonApi::response(200, ['data' => $first->toJsonApi()], $first->seq);
            }
        }

        $run = new CommandRun([
            'command' => $command->id,
            'arguments' => json_encode($arguments, JSON_UNESCAPED_UNICODE),
            'context' => json_encode($contextObject, JSON_UNESCAPED_UNICODE),
            'status' => 'done',
            'actor' => $actor,
            'client_id' => $headers->clientId,
        ]);
        $invocation = new Invocation(json_decode(json_encode($arguments), true) ?? [], $context, $user, $headers->ifMatch);
        try {
            $this->journal->run(
                $command->id,
                $headers->scope ?? $command->scope($context),
                $actor,
                $headers,
                function () use ($command, $invocation, $run) {
                    $outcome = $command->handle($invocation);
                    if ($outcome instanceof ShouldQueue) {
                        if (! property_exists($outcome, 'scribeRun')) {
                            throw new LogicException('A queued job of a command must use '.TracksRun::class.'.');
                        }
                        $run->fill(['status' => 'queued'])->save();
                        $outcome->scribeRun = $run->id;
                        dispatch($outcome);

                        return;
                    }
                    $run->result = json_encode($outcome, JSON_UNESCAPED_UNICODE);
                },
                fn ($_, $log) => $run->fill(['seq' => $log?->seq])->save(),
            );
        } catch (ScribeException $caught) {
            throw $caught;
        } catch (Throwable $caught) {
            report($caught);
            $detail = config('app.debug') ? ['detail' => $caught->getMessage()] : [];
            throw ScribeException::make(500, 'command-failed', 'The command failed', $detail);
        }

        return JsonApi::response($run->status === 'queued' ? 202 : 201, ['data' => $run->toJsonApi()], $run->seq);
    }

    /** A run of another user is the same as a run that does not exist. */
    public function show(Request $request, string $id): JsonResponse
    {
        $actor = $this->scribe->actorId($this->scribe->user($request));
        // The id column is a uuid on Postgres, and Postgres refuses another string with an error.
        $run = Str::isUuid($id) ? CommandRun::query()->where('actor', $actor)->find($id) : null;
        if ($run === null) {
            throw ScribeException::notFound("Run {$id}");
        }

        return JsonApi::response(200, ['data' => $run->toJsonApi()]);
    }
}
