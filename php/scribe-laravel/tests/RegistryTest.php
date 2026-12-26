<?php

declare(strict_types=1);

use Scribe\Laravel\Command;
use Scribe\Laravel\Facades\Scribe;
use Scribe\Laravel\Invocation;

// The command registry (ADR 0018): `Scribe::commands()` refuses a command that the server
// cannot serve.

class RegistryHello extends Command
{
    public string $id = 'hello';

    public string $title = 'Say hello';

    public function handle(Invocation $run): mixed
    {
        return 'hello';
    }
}

class RegistryAgain extends RegistryHello {}

class RegistryBadId extends RegistryHello
{
    public string $id = 'note-rename';
}

class RegistryNoId extends Command
{
    public string $title = 'No id';

    public function handle(Invocation $run): mixed
    {
        return null;
    }
}

class RegistryUntitled extends RegistryHello
{
    public string $id = 'untitled';

    public string $title = '';
}

it('registers a command class by name and gives a new instance for each call', function () {
    Scribe::commands([RegistryHello::class]);

    expect(Scribe::command('hello'))->toBeInstanceOf(RegistryHello::class);
    expect(Scribe::command('hello'))->not->toBe(Scribe::command('hello'));
});

it('refuses an id that the protocol does not allow', function () {
    expect(fn () => Scribe::commands([RegistryBadId::class]))
        ->toThrow(InvalidArgumentException::class, 'Scribe: RegistryBadId has a bad id "note-rename".');
    expect(fn () => Scribe::commands([RegistryNoId::class]))
        ->toThrow(InvalidArgumentException::class, 'Scribe: RegistryNoId has a bad id "".');
});

it('refuses a second class with the same id', function () {
    Scribe::commands([RegistryHello::class]);

    expect(fn () => Scribe::commands([RegistryAgain::class]))
        ->toThrow(InvalidArgumentException::class, 'Scribe: RegistryAgain and RegistryHello have the same id "hello".');
});

it('refuses a class with no title', function () {
    expect(fn () => Scribe::commands([RegistryUntitled::class]))
        ->toThrow(InvalidArgumentException::class, 'Scribe: "untitled" has no title.');
});
