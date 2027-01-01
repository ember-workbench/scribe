"""The indexers of the core, on recorded answers of each engine. No test calls the network."""

import json
from pathlib import Path

import pytest

from scribe_django._core.indexers import (
    AlgoliaEngine,
    ElasticsearchEngine,
    Indexer,
    MeilisearchEngine,
    PineconeEngine,
    TypesenseEngine,
)

FIXTURES = Path(__file__).resolve().parents[1] / "fixtures/indexers"


def fixture(name):
    return (FIXTURES / name).read_text()


class Transport:
    """A fake `send`: it keeps each request and gives the next recorded answer."""

    def __init__(self, *answers):
        self.answers = list(answers)
        self.requests = []

    def __call__(self, method, url, headers, body):
        self.requests.append(
            {
                "method": method,
                "url": url,
                "headers": headers,
                "body": body.decode() if body else None,
            }
        )
        return self.answers.pop(0)


class MemoryEngine:
    name = "memory"

    def __init__(self):
        self.calls = []

    def upsert(self, docs):
        self.calls.append(("upsert", docs))

    def delete(self, ids):
        self.calls.append(("delete", ids))


class ListSource:
    def __init__(self, records):
        self.records = records

    def count(self):
        return len(self.records)

    def batches(self, size):
        for i in range(0, len(self.records), size):
            yield self.records[i : i + size]


DOCS = [{"id": "1", "title": "Dune"}, {"id": "2", "title": "Emma"}]


def test_an_indexer_maps_records_and_sends_batches():
    engine = MemoryEngine()
    indexer = Indexer(engine, map=lambda n: {"id": str(n), "n": n}, batch_size=2)
    indexer.upsert([1, 2, 3])
    indexer.delete(["1", "2", "3"])
    assert engine.calls == [
        ("upsert", [{"id": "1", "n": 1}, {"id": "2", "n": 2}]),
        ("upsert", [{"id": "3", "n": 3}]),
        ("delete", ["1", "2"]),
        ("delete", ["3"]),
    ]


def test_reindex_is_a_job_that_yields_its_progress():
    engine = MemoryEngine()
    indexer = Indexer(engine, map=lambda n: {"id": str(n)}, batch_size=2)
    job = indexer.reindex(ListSource([1, 2, 3]))
    progress = []
    with pytest.raises(StopIteration) as done:
        while True:
            progress.append(next(job))
    assert progress == [2 / 3, 1]
    assert done.value.value == {"count": 3}


def test_typesense_imports_jsonl_with_upsert_and_checks_each_line():
    send = Transport((200, fixture("typesense-import.jsonl")))
    engine = TypesenseEngine(url="http://ts:8108/", api_key="k", collection="books", send=send)
    engine.upsert(DOCS)
    [request] = send.requests
    assert request["method"] == "POST"
    assert request["url"] == "http://ts:8108/collections/books/documents/import?action=upsert"
    assert request["headers"]["X-TYPESENSE-API-KEY"] == "k"
    assert [json.loads(line) for line in request["body"].split("\n")] == DOCS
    failing = TypesenseEngine(
        url="http://ts:8108",
        api_key="k",
        collection="books",
        send=Transport((200, fixture("typesense-import-error.jsonl"))),
    )
    with pytest.raises(RuntimeError, match="1 documents failed: Bad JSON"):
        failing.upsert(DOCS)


def test_typesense_deletes_by_an_id_filter_and_refuses_a_bad_id():
    send = Transport((200, '{"num_deleted": 2}'))
    engine = TypesenseEngine(url="http://ts:8108", api_key="k", collection="books", send=send)
    engine.delete(["1", "2"])
    assert send.requests[0]["method"] == "DELETE"
    assert send.requests[0]["url"].endswith("/documents?filter_by=id%3A+%5B1%2C+2%5D&batch_size=2")
    with pytest.raises(ValueError):
        engine.delete(["a b"])


def test_meilisearch_adds_documents_and_waits_for_the_task():
    send = Transport(
        (202, fixture("meilisearch-task-enqueued.json")),
        (200, fixture("meilisearch-task-processing.json")),
        (200, fixture("meilisearch-task-succeeded.json")),
    )
    engine = MeilisearchEngine(
        url="http://ms:7700", api_key="k", index="books", send=send, poll_seconds=0
    )
    engine.upsert(DOCS)
    first, poll, _ = send.requests
    assert first["url"] == "http://ms:7700/indexes/books/documents?primaryKey=id"
    assert first["headers"]["Authorization"] == "Bearer k"
    assert json.loads(first["body"]) == DOCS
    assert poll["url"] == "http://ms:7700/tasks/147"


def test_meilisearch_throws_the_error_of_a_failed_task_and_deletes_by_batch():
    failing = MeilisearchEngine(
        url="http://ms:7700",
        api_key="k",
        index="books",
        send=Transport(
            (202, fixture("meilisearch-task-enqueued.json")),
            (200, fixture("meilisearch-task-failed.json")),
        ),
    )
    with pytest.raises(RuntimeError, match="primary key inference failed"):
        failing.upsert(DOCS)
    send = Transport((202, fixture("meilisearch-task-enqueued.json")))
    MeilisearchEngine(
        url="http://ms:7700", api_key="k", index="books", send=send, wait=False
    ).delete(["1", "2"])
    assert send.requests[0]["url"] == "http://ms:7700/indexes/books/documents/delete-batch"
    assert json.loads(send.requests[0]["body"]) == ["1", "2"]


def test_algolia_adds_objects_in_a_batch_and_deletes_each_object():
    send = Transport(
        (200, fixture("algolia-batch.json")),
        (200, fixture("algolia-task-published.json")),
        (200, fixture("algolia-delete.json")),
        (200, fixture("algolia-task-published.json")),
    )
    engine = AlgoliaEngine(app_id="APP", api_key="k", index="books", send=send)
    engine.upsert(DOCS)
    engine.delete(["1"])
    batch, task, delete, _ = send.requests
    assert batch["url"] == "https://APP.algolia.net/1/indexes/books/batch"
    assert batch["headers"]["x-algolia-api-key"] == "k"
    assert json.loads(batch["body"])["requests"][0] == {
        "action": "addObject",
        "body": {"objectID": "1", "title": "Dune"},
    }
    assert task["url"] == "https://APP.algolia.net/1/indexes/books/task/1514562690001"
    assert (delete["method"], delete["url"]) == (
        "DELETE",
        "https://APP.algolia.net/1/indexes/books/1",
    )


def test_elasticsearch_sends_bulk_actions_and_reads_their_errors():
    send = Transport((200, fixture("elastic-bulk.json")))
    engine = ElasticsearchEngine(url="http://es:9200", index="books", send=send, refresh="wait_for")
    engine.upsert(DOCS)
    [request] = send.requests
    assert request["url"] == "http://es:9200/books/_bulk?refresh=wait_for"
    assert request["headers"]["content-type"] == "application/x-ndjson"
    assert request["body"].endswith("\n")
    lines = [json.loads(line) for line in request["body"].splitlines()]
    assert lines[:2] == [{"index": {"_id": "1"}}, DOCS[0]]
    failing = ElasticsearchEngine(
        url="http://es:9200",
        index="books",
        send=Transport((200, fixture("elastic-bulk-error.json"))),
    )
    with pytest.raises(RuntimeError, match="failed to parse field"):
        failing.upsert(DOCS)
    missing = {
        "errors": True,
        "items": [{"delete": {"_id": "9", "status": 404, "error": {"reason": "not found"}}}],
    }
    ElasticsearchEngine(
        url="http://es:9200", index="books", send=Transport((200, json.dumps(missing)))
    ).delete(["9"])


def test_pinecone_embeds_each_document_and_keeps_plain_metadata():
    send = Transport((200, fixture("pinecone-upsert.json")), (200, "{}"))
    engine = PineconeEngine(
        host="https://books.svc.pinecone.io",
        api_key="k",
        namespace="ns",
        embed=lambda text: [float(len(text))],
        text=lambda doc: doc["title"],
        send=send,
    )
    engine.upsert([{"id": "1", "title": "Dune", "tags": ["a"], "meta": {"x": 1}, "n": None}])
    engine.delete(["1"])
    upsert, delete = send.requests
    assert upsert["url"] == "https://books.svc.pinecone.io/vectors/upsert"
    assert upsert["headers"]["Api-Key"] == "k"
    assert json.loads(upsert["body"]) == {
        "namespace": "ns",
        "vectors": [{"id": "1", "values": [4.0], "metadata": {"title": "Dune", "tags": ["a"]}}],
    }
    assert json.loads(delete["body"]) == {"namespace": "ns", "ids": ["1"]}


def test_a_failed_request_raises_with_the_status():
    engine = TypesenseEngine(
        url="http://ts:8108", api_key="k", collection="books", send=Transport((401, "Forbidden"))
    )
    with pytest.raises(RuntimeError, match="HTTP 401"):
        engine.upsert(DOCS)
