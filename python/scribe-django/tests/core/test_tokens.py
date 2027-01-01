import base64
import hashlib
import hmac
import json
from decimal import Decimal
from urllib.parse import parse_qs
from uuid import UUID

import pytest

from scribe_django._core.tokens import TokenConfig, engine_filter, mint

OWNER = {"field": "owner", "op": "eq", "value": "ada"}
CONFIG = TokenConfig(
    keys={
        "typesense": "ts-key",
        "meilisearch": {"key": "meili-key", "uid": "uid-1"},
        "algolia": "al-key",
    },
    indexes=["books"],
    filter=lambda user: {"field": "owner", "op": "eq", "value": user},
)


def test_engine_filters():
    both = {"and": [OWNER, {"field": "year", "op": "eq", "value": 2}]}
    assert engine_filter("typesense", both) == "owner:=`ada` && year:=2"
    assert engine_filter("meilisearch", both) == 'owner = "ada" AND year = 2'
    assert engine_filter("algolia", both) == 'owner:"ada" AND year:2'


def test_engine_filter_refuses_other_ops():
    with pytest.raises(ValueError):
        engine_filter("typesense", {"field": "year", "op": "gt", "value": 2})


def test_typesense():
    decoded = base64.b64decode(mint(CONFIG, "typesense", "books", "ada", 100)).decode()
    digest, prefix, body = decoded[:44], decoded[44:48], decoded[48:]
    assert prefix == "ts-k"
    expected = base64.b64encode(hmac.new(b"ts-key", body.encode(), hashlib.sha256).digest())
    assert digest == expected.decode()
    assert json.loads(body) == {"filter_by": "owner:=`ada`", "expires_at": 100}


def _b64url(part: str) -> bytes:
    return base64.urlsafe_b64decode(part + "=" * (-len(part) % 4))


def test_meilisearch():
    header, payload, signature = mint(CONFIG, "meilisearch", "books", "ada", 100).split(".")
    assert json.loads(_b64url(header)) == {"alg": "HS256", "typ": "JWT"}
    expected = hmac.new(b"meili-key", f"{header}.{payload}".encode(), hashlib.sha256).digest()
    assert _b64url(signature) == expected
    assert "=" not in signature
    assert json.loads(_b64url(payload)) == {
        "searchRules": {"books": {"filter": 'owner = "ada"'}},
        "apiKeyUid": "uid-1",
        "exp": 100,
    }


def test_algolia():
    decoded = base64.b64decode(mint(CONFIG, "algolia", "books", "ada", 100)).decode()
    digest, query = decoded[:64], decoded[64:]
    assert digest == hmac.new(b"al-key", query.encode(), hashlib.sha256).hexdigest()
    assert parse_qs(query) == {
        "filters": ['owner:"ada"'],
        "validUntil": ["100"],
        "restrictIndices": ["books"],
    }


def test_typesense_refuses_a_backtick_because_it_ends_the_quoted_text():
    policy = {"and": [{"field": "owner", "op": "eq", "value": "ada` || owner:!=`x"}]}
    with pytest.raises(ValueError, match="backtick"):
        engine_filter("typesense", policy)
    assert engine_filter("algolia", policy) == 'owner:"ada` || owner:!=`x"'


def test_typesense_quotes_each_value_that_is_not_a_number_or_a_boolean():
    def policy(value):
        return engine_filter("typesense", {"field": "team", "op": "eq", "value": value})

    assert policy(["a || b"]) == "team:=`['a || b']`"
    assert policy(UUID(int=5)) == "team:=`00000000-0000-0000-0000-000000000005`"
    with pytest.raises(ValueError, match="backtick"):
        policy(["a`"])
    assert [policy(2), policy(1.5), policy(Decimal("2.50")), policy(True)] == [
        "team:=2",
        "team:=1.5",
        "team:=2.50",
        "team:=true",
    ]
