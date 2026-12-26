<?php

declare(strict_types=1);

namespace Scribe\Laravel\Models;

use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Model;

/** One run of a command. A queued run changes its status and progress (ADR 0013). */
final class CommandRun extends Model
{
    use HasUuids;

    protected $table = 'scribe_runs';

    protected $guarded = [];

    protected $casts = ['progress' => 'float', 'seq' => 'integer'];

    /**
     * The context of a run as the policy hooks get it: each value is a string.
     *
     * @return array<string, string>
     */
    public static function strings(object $context): array
    {
        return array_map(fn ($value) => is_scalar($value) ? (string) $value : '', (array) $context);
    }

    /** The run as a `command-runs` resource. */
    public function toJsonApi(): array
    {
        return [
            'type' => 'command-runs',
            'id' => $this->id,
            'attributes' => [
                'command' => $this->command,
                'arguments' => json_decode($this->arguments),
                'context' => json_decode($this->context),
                'status' => $this->status,
                'progress' => $this->progress,
                'result' => $this->result === null ? null : json_decode($this->result),
                'seq' => $this->seq,
                'error' => $this->error === null ? null : json_decode($this->error),
            ],
        ];
    }
}
