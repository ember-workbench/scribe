<?php

declare(strict_types=1);

use Scribe\Laravel\ScribeServiceProvider;

it('has a version', function () {
    expect(ScribeServiceProvider::VERSION)->toBe('2.0.0');
});
