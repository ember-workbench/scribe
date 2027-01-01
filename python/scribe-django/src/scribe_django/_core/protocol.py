"""The command protocol: docs/protocol.md (ADR 0009). The headers, the errors and the media type."""

from __future__ import annotations

import re
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any

MEDIA_TYPE = "application/vnd.api+json"

HEADER_COMMAND = "X-Command"
HEADER_GROUP = "X-Command-Group"
HEADER_CLIENT_ID = "X-Command-Client-Id"
HEADER_IF_MATCH = "If-Match"
HEADER_SEQ = "X-Command-Seq"

# The same rules as `@scribe-ts/protocol` (packages/protocol/src/headers.ts).
_ID = re.compile(r"^[a-z][A-Za-z0-9_.]{0,199}$")
_SCOPE = re.compile(r"^[a-z][a-z_-]{0,49}:\d{1,20}$")
_UUID = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", re.I)
_VERSION = re.compile(r'^(?:W/)?"?(\d{1,15})"?$')

Json = Any
Error = dict[str, Any]


def error(status: int, code: str, title: str, **extra: Any) -> Error:
    """A JSON:API error object."""
    return {"status": str(status), "code": code, "title": title, **extra}


class ScribeError(Exception):
    """An error that has a status and a list of JSON:API error objects."""

    def __init__(self, status: int, errors: list[Error]):
        super().__init__(errors[0]["title"] if errors else "error")
        self.status = status
        self.errors = errors


def not_found(what: str, **extra: Any) -> ScribeError:
    return ScribeError(404, [error(404, "not-found", f"{what} does not exist", **extra)])


def forbidden() -> ScribeError:
    return ScribeError(403, [error(403, "forbidden", "Not allowed")])


def invalid(title: str, **extra: Any) -> ScribeError:
    return ScribeError(422, [error(422, "invalid-arguments", title, **extra)])


class Stale(Exception):
    """A record is not at the expected version. The server answers 409 `stale`.

    `model` is the label of the model (the same label that the log keeps).
    """

    def __init__(self, model: str, object_id: str, version: int | None):
        super().__init__(f"{model} {object_id} is at version {version}")
        self.model = model
        self.object_id = object_id
        self.version = version


@dataclass
class CommandHeader:
    id: str
    scope: str | None


def _blank(value: str | None) -> bool:
    return value is None or value.strip() == ""


_COMMAND_FORM = "Expected <command.id> or <command.id>; scope=<kind>:<id>."


def _scope_of(param: str) -> str:
    match = re.match(r"^scope=(.*)$", param)
    if not match or not _SCOPE.match(match.group(1)):
        raise ValueError(_COMMAND_FORM)
    return match.group(1)


def parse_command_header(value: str | None) -> CommandHeader | None:
    """Reads `X-Command`. An empty or absent header gives None. Malformed: ValueError."""
    if value is None or _blank(value):
        return None
    id_part, *params = [part.strip() for part in value.split(";")]
    if not _ID.match(id_part) or len(params) > 1:
        raise ValueError(_COMMAND_FORM)
    return CommandHeader(id_part, _scope_of(params[0]) if params else None)


def _malformed_version(value: str) -> bool:
    text = value.removeprefix("W/")
    quoted = len(text) > 1 and text.startswith('"') and text.endswith('"')
    # A quote on one side only is malformed. A weak tag must have quotes.
    return text.startswith('"') != text.endswith('"') or (value.startswith("W/") and not quoted)


def parse_if_match(value: str | None) -> int | None:
    """Reads `If-Match`. `*` and no header give None: no version check."""
    if value is None or _blank(value) or value.strip() == "*":
        return None
    value = value.strip()
    match = _VERSION.match(value)
    if not match or _malformed_version(value):
        raise ValueError('Expected a version: 2, "2" or W/"2".')
    return int(match.group(1))


def parse_uuid(value: str | None) -> str | None:
    if value is None or _blank(value):
        return None
    if not _UUID.match(value.strip()):
        raise ValueError("Expected a UUID.")
    return value.strip().lower()


@dataclass
class Headers:
    command: CommandHeader | None = None
    group: str | None = None
    client_id: str | None = None
    if_match: int | None = None
    errors: list[Error] = field(default_factory=list)


def read_headers(get: Callable[[str], str | None]) -> Headers:
    """Reads the four request headers. `get` takes a lower-case name.

    The result has every error, so the response can list them all.
    """
    result = Headers()
    readers: list[tuple[str, str, Callable[[str | None], Any]]] = [
        ("command", HEADER_COMMAND, parse_command_header),
        ("group", HEADER_GROUP, parse_uuid),
        ("client_id", HEADER_CLIENT_ID, parse_uuid),
        ("if_match", HEADER_IF_MATCH, parse_if_match),
    ]
    for attribute, header, parse in readers:
        try:
            setattr(result, attribute, parse(get(header.lower())))
        except ValueError as caught:
            result.errors.append(
                error(
                    400, "bad-header", "Bad header", detail=str(caught), source={"header": header}
                )
            )
    return result
