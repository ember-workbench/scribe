"""Indexers (plan decision 9, ADR 0020, ADR 0072): a document mapper, upsert and delete in
batches, and a reindex job. Each engine calls its REST API over HTTP. The request shapes are the
ones of the Node indexers (packages/server/src/indexers.ts).

- Typesense documents: https://typesense.org/docs/latest/api/documents.html
- Meilisearch add or replace documents:
  https://www.meilisearch.com/docs/reference/api/documents/add-or-replace-documents
- Meilisearch delete documents by batch:
  https://www.meilisearch.com/docs/reference/api/documents/delete-documents-by-batch
- Meilisearch get task: https://www.meilisearch.com/docs/reference/api/async-task-management/get-task
- Algolia batch: https://www.algolia.com/doc/rest-api/search/batch/
- Algolia get task: https://www.algolia.com/doc/rest-api/search/get-task/
- Algolia delete a record: https://www.algolia.com/doc/rest-api/search/delete-object/
- Elasticsearch bulk: https://www.elastic.co/docs/api/doc/elasticsearch/operation/operation-bulk
- OpenSearch bulk: https://docs.opensearch.org/latest/api-reference/document-apis/bulk/
- Pinecone upsert: https://docs.pinecone.io/reference/api/latest/data-plane/upsert
- Pinecone delete: https://docs.pinecone.io/reference/api/latest/data-plane/delete

Postgres needs no indexer: `search.tsvector_column_sql` gives a stored column that Postgres
keeps up to date.
"""

from __future__ import annotations

import json
import re
import time
import urllib.error
import urllib.request
from collections.abc import Callable, Generator, Iterable
from typing import Any, Protocol
from urllib.parse import quote, urlencode

Document = dict[str, Any]
# send(method, url, headers, body) -> (status, text). Tests give a fake with recorded answers.
Send = Callable[[str, str, dict[str, str], bytes | None], tuple[int, str]]


def http_send(
    method: str, url: str, headers: dict[str, str], body: bytes | None
) -> tuple[int, str]:
    """The default `send`: the standard library HTTP client."""
    request = urllib.request.Request(url, data=body, headers=headers, method=method)
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            return response.status, response.read().decode()
    except urllib.error.HTTPError as caught:
        return caught.code, caught.read().decode()


class Engine(Protocol):
    name: str

    def upsert(self, docs: list[Document]) -> None: ...

    def delete(self, ids: list[str]) -> None: ...


class Source(Protocol):
    """Where a reindex reads the records of the host."""

    def count(self) -> int: ...

    def batches(self, size: int) -> Iterable[list[Any]]: ...


def _chunks(items: list[Any], size: int) -> Generator[list[Any]]:
    for i in range(0, len(items), size):
        yield items[i : i + size]


class Indexer:
    """The indexer of one model. `map(record)` makes the document of a record: leave out each
    field that a user may not find. `batch_size` is the number of documents in one request.
    """

    def __init__(
        self,
        engine: Engine,
        map: Callable[[Any], Document],
        batch_size: int = 100,
        source: Callable[[], Source] | None = None,
    ):
        self.engine = engine
        self.map = map
        self.batch_size = batch_size
        # The default source of a reindex, for the reindex command of a stack.
        self.source = source

    def upsert(self, records: list[Any]) -> None:
        self.send([self.map(record) for record in records])

    def send(self, docs: list[Document]) -> None:
        """Sends documents that `map` already made, in batches."""
        for batch in _chunks(docs, self.batch_size):
            self.engine.upsert(batch)

    def delete(self, ids: list[str]) -> None:
        for batch in _chunks([str(i) for i in ids], self.batch_size):
            self.engine.delete(batch)

    def reindex(self, source: Source | None = None) -> Generator[float, None, dict[str, int]]:
        """Sends all records of the source again. It yields the progress from 0 to 1, so it is
        also the job of a command: `return (yield from indexer.reindex())` (ADR 0013).
        """
        if source is None:
            if self.source is None:
                raise ValueError("The indexer has no source.")
            source = self.source()
        total = source.count()
        count = 0
        for batch in source.batches(self.batch_size):
            self.engine.upsert([self.map(record) for record in batch])
            count += len(batch)
            yield 1.0 if total == 0 else min(1.0, count / total)
        return {"count": count}


def reindex(indexer: Indexer, source: Source | None = None) -> dict[str, int]:
    """Runs a reindex to the end, outside a job. It gives `{"count": n}`."""
    job = indexer.reindex(source)
    while True:
        try:
            next(job)
        except StopIteration as done:
            return done.value


def _check(engine: str, answer: tuple[int, str]) -> str:
    status, text = answer
    if status >= 300:
        raise RuntimeError(f"{engine}: HTTP {status} {text}")
    return text


def _json(value: Any) -> bytes:
    return json.dumps(value, separators=(",", ":")).encode()


# Typesense: "To delete multiple documents by ID, you can use filter_by=id: [id1, id2, id3]".
TYPESENSE_ID = re.compile(r"^[A-Za-z0-9_-]+$")


class _Engine:
    def __init__(self, name: str, send: Send | None):
        self.name = name
        self.send = send or http_send

    def call(self, method: str, url: str, headers: dict[str, str], body: bytes | None) -> str:
        return _check(self.name, self.send(method, url, headers, body))


class TypesenseEngine(_Engine):
    """Typesense: an `import` of JSONL with `action=upsert`, and a delete by an id filter.
    `api_key` is an admin key: keep it on the server.
    """

    def __init__(self, *, url: str, api_key: str, collection: str, send: Send | None = None):
        super().__init__("typesense", send)
        self.base = f"{url.rstrip('/')}/collections/{quote(collection, safe='')}/documents"
        self.headers = {"X-TYPESENSE-API-KEY": api_key}

    def upsert(self, docs: list[Document]) -> None:
        body = "\n".join(json.dumps(doc) for doc in docs).encode()
        headers = {**self.headers, "content-type": "text/plain"}
        text = self.call("POST", f"{self.base}/import?action=upsert", headers, body)
        # The import answers 200 even when a line fails, so each line is checked.
        lines = [json.loads(t) for t in text.splitlines() if t.strip()]
        errors = [line for line in lines if not line.get("success")]
        if errors:
            first = errors[0].get("error", "")
            raise RuntimeError(f"typesense: {len(errors)} documents failed: {first}")

    def delete(self, ids: list[str]) -> None:
        bad = next((i for i in ids if not TYPESENSE_ID.match(i)), None)
        if bad is not None:
            raise ValueError(f"typesense: the id {json.dumps(bad)} cannot go in a filter")
        query = urlencode({"filter_by": f"id: [{', '.join(ids)}]", "batch_size": len(ids)})
        self.call("DELETE", f"{self.base}?{query}", self.headers, None)


class MeilisearchEngine(_Engine):
    """Meilisearch: add or replace documents, and delete by batch. With `wait` (the default),
    each request waits until its task is done, and raises when the task failed.
    """

    # skillsaw-exempt CQ-PARAM: Public API. A change of the parameters breaks the callers.
    def __init__(
        self,
        *,
        url: str,
        api_key: str,
        index: str,
        primary_key: str = "id",
        wait: bool = True,
        poll_seconds: float = 0.1,
        send: Send | None = None,
    ):
        super().__init__("meilisearch", send)
        self.root = url.rstrip("/")
        self.base = f"{self.root}/indexes/{quote(index, safe='')}/documents"
        self.headers = {"Authorization": f"Bearer {api_key}", "content-type": "application/json"}
        self.primary_key = primary_key
        self.wait = wait
        self.poll_seconds = poll_seconds

    def _post(self, url: str, body: Any) -> None:
        task = json.loads(self.call("POST", url, self.headers, _json(body)))
        if not self.wait:
            return
        uid = task["taskUid"]
        while True:
            state = json.loads(self.call("GET", f"{self.root}/tasks/{uid}", self.headers, None))
            if state["status"] == "succeeded":
                return
            if state["status"] in ("failed", "canceled"):
                message = (state.get("error") or {}).get("message", "")
                raise RuntimeError(f"meilisearch: task {uid} {state['status']}: {message}")
            time.sleep(self.poll_seconds)

    def upsert(self, docs: list[Document]) -> None:
        self._post(f"{self.base}?{urlencode({'primaryKey': self.primary_key})}", docs)

    def delete(self, ids: list[str]) -> None:
        self._post(f"{self.base}/delete-batch", ids)


class AlgoliaEngine(_Engine):
    """Algolia: a batch of `addObject` (it replaces the record with the same `objectID`). The
    batch page does not document the body of `deleteObject`, so a delete sends one request for
    each id. `api_key` needs the ACL addObject and deleteObject: keep it on the server.
    """

    # skillsaw-exempt CQ-PARAM: Public API. A change of the parameters breaks the callers.
    def __init__(
        self,
        *,
        app_id: str,
        api_key: str,
        index: str,
        wait: bool = True,
        poll_seconds: float = 0.1,
        send: Send | None = None,
    ):
        super().__init__("algolia", send)
        self.base = f"https://{app_id}.algolia.net/1/indexes/{quote(index, safe='')}"
        self.headers = {
            "x-algolia-application-id": app_id,
            "x-algolia-api-key": api_key,
            "content-type": "application/json",
        }
        self.wait = wait
        self.poll_seconds = poll_seconds

    def _settle(self, text: str) -> None:
        task = json.loads(text)["taskID"]
        while self.wait:
            state = json.loads(self.call("GET", f"{self.base}/task/{task}", self.headers, None))
            if state["status"] == "published":
                return
            time.sleep(self.poll_seconds)

    def upsert(self, docs: list[Document]) -> None:
        requests = [
            {"action": "addObject", "body": {"objectID": doc["id"], **_without_id(doc)}}
            for doc in docs
        ]
        body = _json({"requests": requests})
        self._settle(self.call("POST", f"{self.base}/batch", self.headers, body))

    def delete(self, ids: list[str]) -> None:
        for id in ids:
            url = f"{self.base}/{quote(id, safe='')}"
            self._settle(self.call("DELETE", url, self.headers, None))


def _without_id(doc: Document) -> Document:
    return {key: value for key, value in doc.items() if key != "id"}


class ElasticsearchEngine(_Engine):
    """Elasticsearch and OpenSearch: the `_bulk` API. An `index` action adds or replaces the
    document with the same `_id`. A delete of a missing document (404) is not an error.
    `headers` is for the authorization, for example `{"authorization": "ApiKey <key>"}`.
    """

    def __init__(
        self,
        *,
        url: str,
        index: str,
        headers: dict[str, str] | None = None,
        refresh: str | None = None,
        send: Send | None = None,
    ):
        super().__init__("elasticsearch", send)
        query = f"?{urlencode({'refresh': refresh})}" if refresh else ""
        self.url = f"{url.rstrip('/')}/{quote(index, safe='')}/_bulk{query}"
        self.headers = {**(headers or {}), "content-type": "application/x-ndjson"}

    def _bulk(self, lines: list[Any]) -> None:
        # The last line must end with a newline.
        body = "".join(json.dumps(line) + "\n" for line in lines).encode()
        answer = json.loads(self.call("POST", self.url, self.headers, body))
        if not answer.get("errors"):
            return
        for item in answer.get("items", []):
            for action, result in item.items():
                if result.get("error") and not (action == "delete" and result["status"] == 404):
                    reason = result["error"].get("reason", "a bulk action failed")
                    raise RuntimeError(f"elasticsearch: {reason}")

    def upsert(self, docs: list[Document]) -> None:
        self._bulk([line for doc in docs for line in ({"index": {"_id": doc["id"]}}, doc)])

    def delete(self, ids: list[str]) -> None:
        self._bulk([{"delete": {"_id": id}} for id in ids])


PINECONE_VERSION = "2026-07"


def _metadata(doc: Document) -> Document:
    """Pinecone metadata: a string, a number, a boolean, or a list of strings."""
    return {
        key: value
        for key, value in doc.items()
        if key != "id"
        and not key.startswith("$")
        and (
            isinstance(value, str | int | float | bool)
            or (isinstance(value, list) and all(isinstance(v, str) for v in value))
        )
    }


class PineconeEngine(_Engine):
    """Pinecone: the host `embed(text)` makes the vector of each document (ADR 0004). One
    request takes 1000 vectors at most: keep the batch size of the indexer below it.
    """

    # skillsaw-exempt CQ-PARAM: Public API. A change of the parameters breaks the callers.
    def __init__(
        self,
        *,
        host: str,
        api_key: str,
        embed: Callable[[str], list[float]],
        text: Callable[[Document], str],
        namespace: str | None = None,
        send: Send | None = None,
    ):
        super().__init__("pinecone", send)
        self.host = host.rstrip("/")
        self.headers = {
            "Api-Key": api_key,
            "X-Pinecone-Api-Version": PINECONE_VERSION,
            "content-type": "application/json",
        }
        self.embed = embed
        self.text = text
        self.namespace = {"namespace": namespace} if namespace else {}

    def upsert(self, docs: list[Document]) -> None:
        vectors = [
            {"id": doc["id"], "values": self.embed(self.text(doc)), "metadata": _metadata(doc)}
            for doc in docs
        ]
        body = _json({**self.namespace, "vectors": vectors})
        self.call("POST", f"{self.host}/vectors/upsert", self.headers, body)

    def delete(self, ids: list[str]) -> None:
        body = _json({**self.namespace, "ids": ids})
        self.call("POST", f"{self.host}/vectors/delete", self.headers, body)
