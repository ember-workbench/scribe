<?php

declare(strict_types=1);

namespace Workbench\App\Commands;

use Scribe\Laravel\Command;
use Scribe\Laravel\Invocation;

final class NoAnswer extends Command
{
    public string $id = 'policy.none';

    public string $title = 'Run a command whose hook gives nothing';

    /** The Gate gives nothing, so no user may run it. */
    public ?string $ability = 'policy-none';

    public function handle(Invocation $run): mixed
    {
        return null;
    }
}
