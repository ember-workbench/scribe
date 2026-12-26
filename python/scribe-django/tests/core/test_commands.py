"""The `Command` base class and the registry of commands (ADR 0018)."""

from collections.abc import Generator

import pytest

from scribe_django._core.commands import Command, Registry, RunContext
from scribe_django._core.protocol import ScribeError
from scribe_django.permissions import permissions


class RenameNote(Command):
    id = "note.rename"
    title = "Rename the note"
    needs = ["note"]
    arguments = {"type": "object", "properties": {"title": {"type": "string"}}}
    undoable = True
    scope = "notes:1"

    def run(self, ctx: RunContext) -> str:
        return f"{ctx.context['note']}: {ctx.args['title']}"


class ExportNotes(Command):
    id = "note.export"
    title = "Export the notes"

    def run(self, ctx: RunContext) -> Generator[float, None, dict[str, int]]:
        yield 0.5
        return {"count": 3}


class NoteCommand(Command):
    """A parent class with the settings that its subclasses share."""

    needs = ["note"]
    section = "notes"


class ArchiveNote(NoteCommand):
    id = "note.archive"
    title = "Archive the note"

    def run(self, ctx: RunContext) -> None:
        return None


class User:
    def __init__(self, pk: str, perms: set[str]) -> None:
        self.pk = pk
        self.perms = perms

    def has_perms(self, perms: tuple[str, ...]) -> bool:
        return set(perms) <= self.perms


def ctx(**context: str) -> RunContext:
    return RunContext(args={"title": "New"}, context=context, user=None, actor="ada")


def test_a_command_reads_its_catalog_entry_from_class_attributes():
    assert RenameNote().resource() == {
        "type": "commands",
        "id": "note.rename",
        "attributes": {
            "title": "Rename the note",
            "needs": ["note"],
            "arguments": {"type": "object", "properties": {"title": {"type": "string"}}},
            "undoable": True,
        },
    }
    assert RenameNote().run(ctx(note="1")) == "1: New"
    assert RenameNote().scope_for(ctx()) == "notes:1"


def test_a_subclass_inherits_the_attributes_of_its_parent():
    archive = ArchiveNote()
    assert archive.needs == ["note"]
    assert archive.resource()["attributes"]["section"] == "notes"


def test_a_generator_run_is_a_job():
    assert ExportNotes().is_job
    assert not RenameNote().is_job


def test_the_policy_hook_is_a_method_or_a_permissions_hook():
    class Purge(Command):
        id = "admin.purge"
        title = "Delete all notes"
        allowed = permissions("notes.delete_note")

        def run(self, ctx: RunContext) -> None:
            return None

    class Mine(Command):
        id = "mine"
        title = "Mine"

        def allowed(self, user: User | None, context: dict[str, str]) -> bool:
            return user is not None and user.pk == context.get("owner")

        def run(self, ctx: RunContext) -> None:
            return None

    assert Purge().allows(User("ada", {"notes.delete_note"}), {})
    assert not Purge().allows(User("bob", set()), {})
    assert not Purge().allows(None, {})
    assert Mine().allows(User("ada", set()), {"owner": "ada"})
    assert not Mine().allows(User("bob", set()), {"owner": "ada"})
    assert RenameNote().allows(None, {})


def test_the_registry_makes_a_new_instance_for_each_call():
    registry = Registry()
    registry.register(RenameNote)
    first = registry.get("note.rename")
    assert isinstance(first, RenameNote)
    assert registry.get("note.rename") is not first
    assert [type(command) for command in registry] == [RenameNote]
    assert "note.rename" in registry
    assert registry.commands == {"note.rename": RenameNote}


def test_register_is_a_class_decorator():
    registry = Registry()

    @registry.register
    class Hello(Command):
        id = "hello"
        title = "Say hello"

        def run(self, ctx: RunContext) -> str:
            return "hello"

    assert Hello.id == "hello"
    assert registry.get("hello").run(ctx()) == "hello"


def test_the_registry_refuses_an_unknown_id():
    with pytest.raises(ScribeError):
        Registry().get("nope")


def test_the_registry_refuses_a_bad_id():
    class Bad(ArchiveNote):
        id = "note-archive"

    with pytest.raises(TypeError, match=r'Bad has a bad id "note-archive"'):
        Registry().register(Bad)


def test_the_registry_refuses_a_second_class_with_the_same_id():
    class Again(ArchiveNote):
        pass

    registry = Registry()
    registry.register(ArchiveNote)
    with pytest.raises(TypeError, match=r'Again and ArchiveNote have the same id "note.archive"'):
        registry.register(Again)


def test_the_registry_refuses_a_class_with_no_title_or_no_run():
    class Untitled(ArchiveNote):
        id = "untitled"
        title = ""

    class NoRun(Command):
        id = "no.run"
        title = "No run"

    with pytest.raises(TypeError, match=r'"untitled" has no title'):
        Registry().register(Untitled)
    with pytest.raises(TypeError, match=r'"no.run" has no run'):
        Registry().register(NoRun)
