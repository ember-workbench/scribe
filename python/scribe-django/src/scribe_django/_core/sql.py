"""The SQL parts of the Postgres search that need no index: quoting, parameters, filters and
the parts of a headline (ADR 0071). `search.py` uses them.
"""

from __future__ import annotations

from typing import Any

from .protocol import invalid

Filter = dict[str, Any]

# Markers for ts_headline. They cannot be in a document: they are control characters.
START = "\u0002"
STOP = "\u0003"


def ident(name: str) -> str:
    """Quotes an identifier. The names come from the index config, not from the client."""
    return '"' + name.replace('"', '""') + '"'


def table_sql(name: str) -> str:
    return ".".join(ident(part) for part in name.split("."))


class Params:
    """Collects the parameters of one statement. `p(value)` gives its named placeholder."""

    def __init__(self) -> None:
        self.values: dict[str, Any] = {}

    def p(self, value: Any) -> str:
        name = f"p{len(self.values) + 1}"
        self.values[name] = value
        return f"%({name})s"


def filter_sql(filter: Filter, fields: set[str], params: Params) -> str:
    """The SQL of a filter. Each value is a parameter. Each field must be a field of the index."""
    for key, joiner, empty in (("and", " AND ", "true"), ("or", " OR ", "false")):
        if key in filter:
            return f"({joiner.join(filter_sql(f, fields, params) for f in filter[key]) or empty})"
    if "not" in filter:
        return f"(NOT {filter_sql(filter['not'], fields, params)})"
    return _leaf_sql(filter, fields, params)


def _leaf_sql(filter: Filter, fields: set[str], params: Params) -> str:
    if filter.get("field") not in fields:
        raise invalid("Invalid query", detail=f"The index has no field {filter.get('field')}")
    column = f"t.{ident(filter['field'])}"
    # A filter with no value compares with null, as in the other servers.
    value = filter.get("value")
    op = filter["op"]
    if op == "in":
        return f"{column} = ANY({params.p(value)})"
    if op == "nin":
        return f"NOT ({column} = ANY({params.p(value)}))"
    if op == "neq":
        return f"{column} IS DISTINCT FROM {params.p(value)}"
    sign = {"eq": "=", "lt": "<", "lte": "<=", "gt": ">", "gte": ">="}[op]
    return f"{column} {sign} {params.p(value)}"


def highlight_parts(text: str) -> list[dict[str, Any]]:
    """Splits the text of ts_headline into parts at the markers."""
    result = []
    for n, piece in enumerate(text.split(START)):
        if n == 0:
            if piece:
                result.append({"text": piece, "match": False})
            continue
        matched, _, rest = piece.partition(STOP)
        if matched:
            result.append({"text": matched, "match": True})
        if rest:
            result.append({"text": rest, "match": False})
    return result


def vector_literal(vector: list[float]) -> str:
    return "[" + ",".join(str(v) for v in vector) + "]"
