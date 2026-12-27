"""Scoped search keys (ADR 0002). The formats are in docs/protocol.md.

- Typesense: https://typesense.org/docs/latest/api/api-keys.html#generate-scoped-search-key
- Meilisearch: https://www.meilisearch.com/docs/learn/security/generate_tenant_token_scratch
- Algolia: https://www.algolia.com/doc/libraries/sdk/methods/search/generate-secured-api-key

The reference is the fake server of `@scribe-ts/test-support` (fake-command-server/tokens.ts).
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
from collections.abc import Callable
from dataclasses import dataclass
from decimal import Decimal
from typing import Any
from urllib.parse import urlencode

from .hooks import check_hook, settled

PROVIDERS = ("typesense", "meilisearch", "algolia")

Filter = dict[str, Any]


@dataclass
class TokenConfig:
    """The token minting of a host.

    `keys`: the search key of each provider. Meilisearch takes `{"key": …, "uid": …}`.
    `filter(user)`: the policy filter of the user, only `eq` terms joined with `and`.
    `allowed(user, provider, index)`: the policy hook. An empty answer, such as False, gives 403.
    `ttl`: the life of a token in seconds.
    """

    keys: dict[str, Any]
    indexes: list[str]
    filter: Callable[[Any], Filter]
    allowed: Callable[[Any, str, str], bool] | None = None
    ttl: int = 3600

    def __post_init__(self) -> None:
        for name in ("allowed", "filter"):
            check_hook("TokenConfig", name, getattr(self, name))


def _terms(filter: Filter) -> list[tuple[str, Any]]:
    if "and" in filter:
        return [term for part in filter["and"] for term in _terms(part)]
    if "field" in filter and filter.get("op") == "eq":
        return [(filter["field"], filter["value"])]
    raise ValueError("A policy filter has only eq terms, joined with and.")


def _json(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def _scalar(value: Any) -> str:
    # The same text as JavaScript `String(value)` for a number or a boolean.
    return _json(value) if isinstance(value, bool) else str(value)


def _typesense_value(value: Any) -> str:
    """Typesense quotes a text with backticks. Each value but a number or a boolean is a text."""
    if isinstance(value, bool | int | float | Decimal):
        return _scalar(value)
    text = f"{value}"
    if "`" in text:
        raise ValueError("A policy filter for Typesense cannot have a backtick.")
    return f"`{text}`"


def engine_filter(provider: str, filter: Filter) -> str:
    """The policy filter in the filter syntax of each engine."""
    terms = _terms(filter)
    if provider == "typesense":
        return " && ".join(f"{name}:={_typesense_value(value)}" for name, value in terms)
    if provider == "meilisearch":
        return " AND ".join(f"{name} = {_json(value)}" for name, value in terms)
    return " AND ".join(f"{name}:{_json(value)}" for name, value in terms)


def _hmac(key: str, message: str) -> bytes:
    return hmac.new(key.encode(), message.encode(), hashlib.sha256).digest()


def _b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).decode().rstrip("=")


def mint(config: TokenConfig, provider: str, index: str, user: Any, expires_at: int) -> str:
    """Mints a scoped key for one user and one index. `expires_at` is in epoch seconds.

    The caller checks the provider, the index and the policy first.
    """
    policy = settled(config.filter(user), "The hook `filter` of the tokens")
    filter = engine_filter(provider, policy)
    if provider == "typesense":
        key = config.keys["typesense"]
        body = _json({"filter_by": filter, "expires_at": expires_at})
        digest = base64.b64encode(_hmac(key, body)).decode()
        return base64.b64encode(f"{digest}{key[:4]}{body}".encode()).decode()
    if provider == "meilisearch":
        key, uid = config.keys["meilisearch"]["key"], config.keys["meilisearch"]["uid"]
        header = _b64url(_json({"alg": "HS256", "typ": "JWT"}).encode())
        claims = {"searchRules": {index: {"filter": filter}}, "apiKeyUid": uid, "exp": expires_at}
        payload = _b64url(_json(claims).encode())
        return f"{header}.{payload}.{_b64url(_hmac(key, f'{header}.{payload}'))}"
    key = config.keys["algolia"]
    query = urlencode(
        {"filters": filter, "validUntil": str(expires_at), "restrictIndices": index}
    )
    return base64.b64encode(f"{_hmac(key, query).hex()}{query}".encode()).decode()
