"""The check of the arguments of a run against the JSON Schema of the command (ADR 0011)."""

from __future__ import annotations

from typing import Any

from jsonschema import Draft202012Validator

from .protocol import Error, error

_POINTER = "/data/attributes/arguments"


def _escape(part: Any) -> str:
    return str(part).replace("~", "~0").replace("/", "~1")


def _fields_of(problem: Any) -> list[list[str]]:
    path = [_escape(part) for part in problem.absolute_path]
    if problem.validator == "required" and isinstance(problem.instance, dict):
        # The error of `required` is on the object, so name each missing field.
        missing = [name for name in problem.validator_value if name not in problem.instance]
        return [[*path, _escape(name)] for name in missing]
    return [path]


def _argument_error(problem: Any, parts: list[str]) -> Error:
    name = "/".join(parts) or "arguments"
    return error(
        422,
        "invalid-arguments",
        "Invalid argument",
        detail=f"{name}: {problem.message}",
        source={"pointer": "/".join([_POINTER, *parts])},
    )


def check_arguments(schema: dict[str, Any], value: Any) -> list[Error]:
    """One `invalid-arguments` error for each problem, with a pointer at the field."""
    return [
        _argument_error(problem, parts)
        for problem in Draft202012Validator(schema).iter_errors(value)
        for parts in _fields_of(problem)
    ]
