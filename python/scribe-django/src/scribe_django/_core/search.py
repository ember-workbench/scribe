"""Postgres search for `POST /search-results` (ADR 0003, ADR 0020, ADR 0071).

The SQL is a copy of the reference SQL of the Node server (packages/server/src/search/postgres.ts).
Each stack gives `execute(sql, params)`: it runs one statement with named `%(name)s` parameters
(psycopg) and gives the rows as dicts.

- Full text search: https://www.postgresql.org/docs/current/textsearch-controls.html
- ts_headline: https://www.postgresql.org/docs/current/textsearch-controls.html#TEXTSEARCH-HEADLINE
- pg_trgm word_similarity: https://www.postgresql.org/docs/current/pgtrgm.html
- pgvector distance operators: https://github.com/pgvector/pgvector#querying
- Reciprocal rank fusion: https://plg.uwaterloo.ca/~gvcormac/cormacksigir09-rrf.pdf
"""

from __future__ import annotations

import json
import re
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any

from .protocol import ScribeError, error, invalid

Filter = dict[str, Any]
Execute = Callable[[str, dict[str, Any]], list[dict[str, Any]]]

# The features of each strategy. `bm25-paradedb` and `bm25-lakebase` are not in this port.
FEATURES = {
    "fts": {"text", "facets", "highlight", "typo", "sort", "filters"},
    "vector": {"vector", "facets", "sort", "filters"},
    "hybrid": {
        "text",
        "facets",
        "highlight",
        "typo",
        "sort",
        "filters",
        "vector",
        "hybrid",
    },
}
OPS = ("eq", "neq", "in", "nin", "lt", "lte", "gt", "gte")
# pg_trgm `word_similarity` from this value is a typo match. It is the pg_trgm default.
TYPO_SIMILARITY = 0.6
# The RRF constant k of Cormack et al., and the depth of each ranked list that RRF mixes.
RRF_K = 60
RRF_DEPTH = 200
# Markers for ts_headline. They cannot be in a document: they are control characters.
START = "\u0002"
STOP = "\u0003"
WEIGHTS = "ABCD"
PLAIN = re.compile(r"^[a-z_][a-z0-9_]*$")


@dataclass
class SearchIndex:
    """One index of the search endpoint: a Postgres table (or view) with a text column `id`.

    `allowed(user)` is the policy hook: False gives 403. `filter(user)` gives a filter that the
    server joins to the query filter with `and`.
    """

    table: str
    strategy: str
    searchable: list[str]
    facets: list[str] = field(default_factory=list)
    sortable: list[str] = field(default_factory=list)
    vector: str | None = None
    language: str = "simple"
    tsvector: str | None = None
    allowed: Callable[[Any], bool] | None = None
    filter: Callable[[Any], Filter | None] | None = None
    name: str | None = None

    def __post_init__(self) -> None:
        if self.strategy not in FEATURES:
            raise ValueError(f"The strategy {self.strategy} is not one of {sorted(FEATURES)}.")

    @property
    def fields(self) -> set[str]:
        return {"id", *self.searchable, *self.facets, *self.sortable}


def ident(name: str) -> str:
    """Quotes an identifier. The names come from the index config, not from the client."""
    return '"' + name.replace('"', '""') + '"'


def table_sql(name: str) -> str:
    return ".".join(ident(part) for part in name.split("."))


def tsvector_column_sql(
    table: str, fields: list[str], column: str = "search", language: str = "simple"
) -> str:
    """The Postgres indexer: a stored tsvector column of the searchable fields, and a GIN index.

    Postgres updates a generated column on each write, so no trigger is necessary.
    """
    names = [*table.split("."), *fields, column, language]
    if not all(PLAIN.match(name) for name in names):
        raise ValueError("tsvector_column_sql: each name must be a plain lower-case identifier.")
    expression = " || ".join(
        f"setweight(to_tsvector('{language}'::regconfig, coalesce({ident(f)}::text, '')), "
        f"'{WEIGHTS[min(i, 3)]}')"
        for i, f in enumerate(fields)
    )
    bare = table.split(".")[-1]
    return "\n".join(
        [
            f"ALTER TABLE {table_sql(table)} ADD COLUMN IF NOT EXISTS {ident(column)} tsvector",
            f"  GENERATED ALWAYS AS ({expression}) STORED;",
            f"CREATE INDEX IF NOT EXISTS {ident(f'{bare}_{column}_idx')} "
            f"ON {table_sql(table)} USING gin ({ident(column)});",
        ]
    )


def words(q: str) -> list[str]:
    """The words of a query: letters and digits, in lower case."""
    return re.findall(r"[^\W_]+", q.lower())


def prefixed(terms: list[str]) -> str:
    """The words as one tsquery: all words, the last one as a prefix."""
    return " & ".join(f"{t}:*" if i == len(terms) - 1 else t for i, t in enumerate(terms))


class Params:
    """Collects the parameters of one statement. `p(value)` gives its named placeholder."""

    def __init__(self) -> None:
        self.values: dict[str, Any] = {}

    def p(self, value: Any) -> str:
        name = f"p{len(self.values) + 1}"
        self.values[name] = value
        return f"%({name})s"


def _bad(title: str, pointer: str) -> ScribeError:
    return invalid("Invalid query", detail=title, source={"pointer": pointer})


def _unsupported(what: str) -> ScribeError:
    title = f"The index does not support {what}"
    return ScribeError(422, [error(422, "unsupported", title)])


def _integer(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def _check_names(query: dict[str, Any], key: str, allowed: list[str], pointer: str) -> None:
    given = query.get(key)
    if given is None or given is False:
        return
    if not isinstance(given, list):
        raise _bad("a list of field names", f"{pointer}/{key}")
    for i, name in enumerate(given):
        if name not in allowed:
            raise _bad(f"the index has no field {name}", f"{pointer}/{key}/{i}")


def _check_sort(index: SearchIndex, query: dict[str, Any], pointer: str) -> None:
    sort = query.get("sort")
    if sort is not None and not isinstance(sort, list):
        raise _bad("a list of sort fields", f"{pointer}/sort")
    for i, item in enumerate(sort or []):
        item = item if isinstance(item, dict) else {}
        if item.get("field") not in ["id", *index.sortable] or item.get("direction") not in (
            "asc",
            "desc",
        ):
            raise _bad(f"the index cannot sort by {item.get('field')}", f"{pointer}/sort/{i}")


def _check_paging(query: dict[str, Any], pointer: str) -> None:
    for key in ("page", "perPage"):
        n = query.get(key)
        if n is not None and (not _integer(n) or n < 1 or (key == "perPage" and n > 250)):
            raise _bad(f"{key} is a positive integer", f"{pointer}/{key}")


def _check_semantic(query: dict[str, Any], pointer: str) -> None:
    semantic = query.get("semantic")
    if semantic is None:
        return
    vector = semantic.get("vector") if isinstance(semantic, dict) else None
    if vector is not None and not (isinstance(vector, list) and all(_number(v) for v in vector)):
        raise _bad("semantic.vector is a list of numbers", f"{pointer}/semantic/vector")


def check_query(index: SearchIndex, value: Any, pointer: str) -> dict[str, Any]:
    """Checks a query of the search endpoint against the fields of the index."""
    if not isinstance(value, dict):
        raise _bad("query is an object", pointer)
    query = dict(value)
    if not isinstance(query.get("q"), str):
        raise _bad("q is a string", f"{pointer}/q")
    _check_names(query, "facets", index.facets, pointer)
    _check_names(query, "fields", index.searchable, pointer)
    _check_names(query, "highlight", index.searchable, pointer)
    _check_sort(index, query, pointer)
    _check_paging(query, pointer)
    if query.get("filter") is not None:
        _check_filter(query["filter"], index.fields, f"{pointer}/filter")
    _check_semantic(query, pointer)
    return query


def _number(value: Any) -> bool:
    return isinstance(value, int | float) and not isinstance(value, bool)


def _check_filter(filter: Any, known: set[str], pointer: str) -> None:
    if not isinstance(filter, dict):
        raise _bad("a filter", pointer)
    for key in ("and", "or"):
        if isinstance(filter.get(key), list):
            for i, part in enumerate(filter[key]):
                _check_filter(part, known, f"{pointer}/{key}/{i}")
            return
    if "not" in filter:
        _check_filter(filter["not"], known, f"{pointer}/not")
        return
    if filter.get("field") not in known:
        raise _bad(f"the index has no field {filter.get('field')}", f"{pointer}/field")
    if filter.get("op") not in OPS:
        raise _bad(f"no operator {filter.get('op')}", f"{pointer}/op")
    if (filter["op"] in ("in", "nin")) != isinstance(filter.get("value"), list):
        raise _bad("in and nin take a list, other operators a value", f"{pointer}/value")


def filter_sql(filter: Filter, fields: set[str], params: Params) -> str:
    """The SQL of a filter. Each value is a parameter. Each field must be a field of the index."""
    for key, joiner, empty in (("and", " AND ", "true"), ("or", " OR ", "false")):
        if key in filter:
            return f"({joiner.join(filter_sql(f, fields, params) for f in filter[key]) or empty})"
    if "not" in filter:
        return f"(NOT {filter_sql(filter['not'], fields, params)})"
    if filter.get("field") not in fields:
        raise invalid("Invalid query", detail=f"The index has no field {filter.get('field')}")
    column = f"t.{ident(filter['field'])}"
    value = filter["value"]
    op = filter["op"]
    if op == "in":
        return f"{column} = ANY({params.p(value)})"
    if op == "nin":
        return f"NOT ({column} = ANY({params.p(value)}))"
    if op == "neq":
        return f"{column} IS DISTINCT FROM {params.p(value)}"
    sign = {"eq": "=", "lt": "<", "lte": "<=", "gt": ">", "gte": ">="}[op]
    return f"{column} {sign} {params.p(value)}"


@dataclass
class Keyword:
    """The SQL parts of a keyword query on one statement. The callables add their parameters
    only when a statement uses them.
    """

    match: str
    score: Callable[[], str]
    tsquery: Callable[[], str]
    config: Callable[[], str]


def fts(
    index: SearchIndex, fields: list[str], terms: list[str], typo: bool, params: Params
) -> Keyword:
    """Each word must match the weighted tsvector of the searchable fields (the last word as a
    prefix). With typos on, a word of four or more letters also matches by `word_similarity`.
    """
    config = f"{params.p(index.language)}::regconfig"
    stored = index.tsvector and fields == index.searchable
    vector = (
        f"t.{ident(index.tsvector)}"
        if stored and index.tsvector
        else " || ".join(
            f"setweight(to_tsvector({config}, coalesce(t.{ident(f)}::text, '')), "
            f"'{WEIGHTS[min(i, 3)]}')"
            for i, f in enumerate(fields)
        )
    )
    text = "concat_ws(' ', " + ", ".join(f"t.{ident(f)}::text" for f in fields) + ")"
    parts = []
    for i, term in enumerate(terms):
        last = i == len(terms) - 1
        exact = f"({vector}) @@ to_tsquery({config}, {params.p(f'{term}:*' if last else term)})"
        if not typo or len(term) <= 3:
            parts.append(f"({exact})")
        else:
            similar = f"word_similarity({params.p(term)}, {text}) >= {TYPO_SIMILARITY}"
            parts.append(f"({exact} OR {similar})")

    def tsquery() -> str:
        return f"to_tsquery({config}, {params.p(prefixed(terms))})"

    def score() -> str:
        # ts_rank_cd ranks the exact words. word_similarity orders the typo matches after them.
        similarity = f"word_similarity({params.p(' '.join(terms))}, {text})"
        return f"(ts_rank_cd({vector}, {tsquery()}) + 0.01 * {similarity})"

    return Keyword(" AND ".join(parts), score, tsquery, lambda: config)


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


def _vector_literal(vector: list[float]) -> str:
    return "[" + ",".join(str(v) for v in vector) + "]"


def _where(conditions: list[str]) -> str:
    return f"WHERE {' AND '.join(conditions)}" if conditions else ""


def _check_features(index: SearchIndex, terms: list[str], vector: Any) -> None:
    supported = FEATURES[index.strategy]
    if terms and "text" not in supported:
        raise _unsupported("text")
    if vector and "vector" not in supported:
        raise _unsupported("vector")
    if vector and not index.vector:
        raise _unsupported("vector (the index has no vector column)")


class _Statements:
    """The SQL statements of one checked query: the hits, the total and the facets."""

    def __init__(self, index: SearchIndex, query: dict[str, Any], execute: Execute):
        self.index = index
        self.query = query
        self.execute = execute
        self.semantic = query.get("semantic") or {}
        self.vector = self.semantic.get("vector")
        self.terms = words(query["q"])
        _check_features(index, self.terms, self.vector)
        self.fields = [
            f for f in (query.get("fields") or index.searchable) if f in index.searchable
        ]
        self.typo = query.get("typo", True) is not False
        self.page = query.get("page") or 1
        self.per_page = query.get("perPage") or 20
        self.sort = query.get("sort") or []
        self.source = f"{table_sql(index.table)} t"
        self.vector_column = f"t.{ident(index.vector)}" if index.vector else ""
        if query.get("highlight") is False:
            self.highlight: list[str] = []
        else:
            self.highlight = query.get("highlight") or self.fields

    def parts(self, params: Params) -> tuple[list[str], Keyword | None]:
        query = self.query
        conditions = (
            [filter_sql(query["filter"], self.index.fields, params)] if query.get("filter") else []
        )
        keyword = (
            fts(self.index, self.fields, self.terms, self.typo, params) if self.terms else None
        )
        return conditions, keyword

    def doc(self) -> str:
        # The document leaves out the vector and the stored tsvector: they are large.
        hidden = [name for name in (self.index.vector, self.index.tsvector) if name]
        doc = "(to_jsonb(t)" + "".join(f" - '{n.replace(chr(39), chr(39) * 2)}'" for n in hidden)
        return doc + ")::text"

    def headlines(self, keyword: Keyword | None, params: Params) -> str:
        if not keyword:
            return ""
        options = f"StartSel={START}, StopSel={STOP}, HighlightAll=true"
        return "".join(
            f", ts_headline({keyword.config()}, coalesce(t.{ident(f)}::text, ''), "
            f"{keyword.tsquery()}, {params.p(options)}) AS {ident(f'_h_{f}')}"
            for f in self.highlight
        )

    def order(self, score: str) -> str:
        if self.sort:
            columns = [
                f"t.{ident(s['field'])} {'DESC' if s['direction'] == 'desc' else 'ASC'}"
                for s in self.sort
            ]
            return ", ".join([*columns, "t.id"])
        return f"{score} DESC, t.id" if score else "t.id"

    def paging(self, params: Params) -> str:
        return f"LIMIT {params.p(self.per_page)} OFFSET {params.p((self.page - 1) * self.per_page)}"

    def hybrid_sql(
        self, params: Params, conditions: list[str], keyword: Keyword, extra: str
    ) -> str:
        # Hybrid: reciprocal rank fusion of the keyword list and the vector list (ADR 0003).
        ratio = self.semantic.get("ratio", 0.5)
        distance = f"{self.vector_column} <=> {params.p(_vector_literal(self.vector))}::vector"
        also = f"AND {' AND '.join(conditions)}" if conditions else ""
        source = self.source
        return f"""WITH kw AS (
            SELECT t.id, row_number() OVER (ORDER BY {keyword.score()} DESC, t.id) AS r
              FROM {source} WHERE {keyword.match} {also}
              ORDER BY r LIMIT {RRF_DEPTH}
          ), vec AS (
            SELECT t.id, row_number() OVER (ORDER BY {distance}, t.id) AS r
              FROM {source} {_where(conditions)}
              ORDER BY r LIMIT {RRF_DEPTH}
          ), fused AS (
            SELECT id, sum(w / ({RRF_K} + r)) AS score FROM (
              SELECT id, r, {params.p(1 - ratio)}::float8 AS w FROM kw
              UNION ALL SELECT id, r, {params.p(ratio)}::float8 AS w FROM vec
            ) u GROUP BY id
          )
          SELECT {self.doc()} AS doc, f.score AS score, count(*) OVER () AS total {extra}
            FROM fused f JOIN {source} ON t.id = f.id
           ORDER BY {self.order("") if self.sort else "f.score DESC, t.id"}
           {self.paging(params)}"""

    def plain_sql(
        self, params: Params, conditions: list[str], keyword: Keyword | None, extra: str
    ) -> str:
        score = ""
        every = list(conditions)
        if keyword:
            every.append(keyword.match)
            score = keyword.score()
        elif self.vector:
            vector = f"{params.p(_vector_literal(self.vector))}::vector"
            score = f"(1 - ({self.vector_column} <=> {vector}))"
        return f"""SELECT {self.doc()} AS doc, {score or "NULL::float8"} AS score {extra}
             FROM {self.source} {_where(every)}
            ORDER BY {self.order(score)}
            {self.paging(params)}"""

    def hits(self) -> tuple[list[dict[str, Any]], Keyword | None]:
        params = Params()
        conditions, keyword = self.parts(params)
        extra = self.headlines(keyword, params)
        if self.vector and keyword:
            sql = self.hybrid_sql(params, conditions, keyword, extra)
        else:
            sql = self.plain_sql(params, conditions, keyword, extra)
        return self.execute(sql, params.values), keyword

    def total(self, rows: list[dict[str, Any]], keyword: Keyword | None) -> int:
        if self.vector and keyword:
            if rows:
                return int(rows[0]["total"])
            if self.page == 1:
                return 0
            # A page after the last one of a hybrid query: count the fused list on page 1.
            first = {
                **self.query,
                "page": 1,
                "perPage": 1,
                "facets": [],
                "highlight": False,
            }
            return search(self.index, first, self.execute)["total"]
        count_params = Params()
        counted, counted_keyword = self.parts(count_params)
        if counted_keyword and not self.vector:
            counted.append(counted_keyword.match)
        count = f"SELECT count(*) AS n FROM {self.source} {_where(counted)}"
        answer = self.execute(count, count_params.values)
        return int(answer[0]["n"]) if answer else 0

    def facet(self, facet: str) -> list[dict[str, Any]]:
        facet_params = Params()
        conds, facet_keyword = self.parts(facet_params)
        # A hybrid query ranks the whole filtered set, so its facets count the whole set.
        if facet_keyword and not self.vector:
            conds.append(facet_keyword.match)
        answer = self.execute(
            f"SELECT t.{ident(facet)}::text AS value, count(*) AS count FROM {self.source} "
            f"{_where(conds)} GROUP BY 1 ORDER BY 2 DESC, 1",
            facet_params.values,
        )
        return [
            {"value": str(row["value"]), "count": int(row["count"])}
            for row in answer
            if row["value"] is not None
        ]

    def build_hits(
        self, rows: list[dict[str, Any]], keyword: Keyword | None
    ) -> list[dict[str, Any]]:
        hits = []
        for row in rows:
            document = json.loads(row["doc"])
            document["id"] = str(document["id"])
            highlights = (
                {f: highlight_parts(str(row.get(f"_h_{f}") or "")) for f in self.highlight}
                if keyword
                else {}
            )
            score = row.get("score")
            hits.append(
                {
                    "id": document["id"],
                    "document": document,
                    "score": None if score is None else float(score),
                    "highlights": highlights,
                }
            )
        return hits


def search(index: SearchIndex, query: dict[str, Any], execute: Execute) -> dict[str, Any]:
    """Runs one checked query. The result has the attributes of a `search-results` resource."""
    started = time.monotonic()
    statements = _Statements(index, query, execute)
    rows, keyword = statements.hits()
    total = statements.total(rows, keyword)
    facets = {facet: statements.facet(facet) for facet in query.get("facets") or []}
    return {
        "hits": statements.build_hits(rows, keyword),
        "total": total,
        "totalExact": True,
        "page": statements.page,
        "perPage": statements.per_page,
        "facets": facets,
        "tookMs": round((time.monotonic() - started) * 1000),
    }
